use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, watch};
use tokio::time::{interval, timeout};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;
use zt_core::BarAggregator;
use zt_protocol::{AggressorSide, DataStatus, Environment, EventHeader, Provider, TradeEvent};

static RUSTLS_PROVIDER_INIT: Once = Once::new();

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(20);
const SCALE_1E8: f64 = 100_000_000.0;
const MAX_PENDING_DEPTH_DELTAS: usize = 2_000;
const MAX_BYBIT_DEDUP_IDS: usize = 4_096;

/// Stream frames and lifecycle updates emitted over a Tauri IPC channel.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MarketStreamFrame {
    #[serde(rename_all = "camelCase")]
    Raw {
        venue: String,
        symbol: String,
        payload: String,
    },
    #[serde(rename_all = "camelCase")]
    Trade {
        venue: String,
        symbol: String,
        price: f64,
        qty: f64,
        is_buyer_maker: bool,
        ts_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    Book {
        venue: String,
        symbol: String,
        bids: Vec<[f64; 2]>,
        asks: Vec<[f64; 2]>,
        ts_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    Bar {
        venue: String,
        symbol: String,
        interval: String,
        time: u64,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        volume: f64,
        closed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Status {
        venue: String,
        symbol: String,
        state: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Liquidation {
        venue: String,
        symbol: String,
        side: String,
        price: f64,
        qty: f64,
        notional_usd: f64,
        ts_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    Derivatives {
        venue: String,
        symbol: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        mark_price: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        index_price: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        funding_rate: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        next_funding_ms: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        open_interest: Option<f64>,
        ts_ms: u64,
    },
}

pub fn parse_interval_ns(interval: &str) -> Result<u64, String> {
    let secs = match interval.trim() {
        "1s" => 1_u64,
        "1m" => 60,
        "3m" => 180,
        "5m" => 300,
        "15m" => 900,
        "30m" => 1_800,
        "1h" => 3_600,
        "2h" => 7_200,
        "4h" => 14_400,
        "6h" => 21_600,
        "12h" => 43_200,
        "1d" => 86_400,
        "1w" => 604_800,
        other => return Err(format!("Unsupported bar interval '{other}'")),
    };
    Ok(secs * 1_000_000_000)
}

pub fn encode_raw_frame(venue: &str, symbol: &str, payload: String) -> MarketStreamFrame {
    MarketStreamFrame::Raw {
        venue: venue.to_string(),
        symbol: symbol.to_string(),
        payload,
    }
}

#[derive(Clone, Copy, Debug)]
struct PriceKey(f64);

impl PartialEq for PriceKey {
    fn eq(&self, other: &Self) -> bool {
        self.0.total_cmp(&other.0) == std::cmp::Ordering::Equal
    }
}

impl Eq for PriceKey {}

impl PartialOrd for PriceKey {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for PriceKey {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&other.0)
    }
}

#[derive(Clone, Debug)]
pub struct LocalL2Book {
    bids: BTreeMap<PriceKey, f64>,
    asks: BTreeMap<PriceKey, f64>,
    max_levels: usize,
}

impl LocalL2Book {
    pub fn new(max_levels: usize) -> Self {
        Self {
            bids: BTreeMap::new(),
            asks: BTreeMap::new(),
            max_levels: max_levels.max(1),
        }
    }

    pub fn clear(&mut self) {
        self.bids.clear();
        self.asks.clear();
    }

    pub fn apply_bid(&mut self, price: f64, qty: f64) {
        if !price.is_finite() || !qty.is_finite() || price <= 0.0 || qty < 0.0 {
            return;
        }
        let key = PriceKey(price);
        if qty == 0.0 {
            self.bids.remove(&key);
        } else {
            self.bids.insert(key, qty);
            while self.bids.len() > self.max_levels {
                self.bids.pop_first();
            }
        }
    }

    pub fn apply_ask(&mut self, price: f64, qty: f64) {
        if !price.is_finite() || !qty.is_finite() || price <= 0.0 || qty < 0.0 {
            return;
        }
        let key = PriceKey(price);
        if qty == 0.0 {
            self.asks.remove(&key);
        } else {
            self.asks.insert(key, qty);
            while self.asks.len() > self.max_levels {
                self.asks.pop_last();
            }
        }
    }

    pub fn is_crossed(&self) -> bool {
        match (self.bids.last_key_value(), self.asks.first_key_value()) {
            (Some((best_bid, _)), Some((best_ask, _))) => best_bid.0 >= best_ask.0,
            _ => false,
        }
    }

    pub fn snapshot(&self) -> (Vec<[f64; 2]>, Vec<[f64; 2]>) {
        let bids = self
            .bids
            .iter()
            .rev()
            .take(self.max_levels)
            .map(|(k, v)| [k.0, *v])
            .collect();
        let asks = self
            .asks
            .iter()
            .take(self.max_levels)
            .map(|(k, v)| [k.0, *v])
            .collect();
        (bids, asks)
    }
}

#[derive(Clone, Debug)]
struct DepthDelta {
    u_first: u64,
    u_last: u64,
    pu: Option<u64>,
    ts_ms: u64,
    bids: Vec<(f64, f64)>,
    asks: Vec<(f64, f64)>,
}

#[derive(Clone, Copy, Debug)]
struct ActiveF64Bar {
    open_time_ns: u64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

pub struct VenueStreamDecoder {
    venue: String,
    symbol: String,
    interval: String,
    interval_ns: u64,
    bar_aggregator: BarAggregator,
    active_bar: Option<ActiveF64Bar>,
    book: LocalL2Book,
    bybit_dedup_ids: HashSet<String>,
    bybit_dedup_order: VecDeque<String>,
    book_sequence: Option<u64>,
    book_ready: bool,
    needs_ws_resubscribe: bool,
    pending_deltas: Vec<DepthDelta>,
    trade_seq: u64,
}

fn json_as_f64(val: &serde_json::Value) -> Option<f64> {
    if let Some(n) = val.as_f64() {
        Some(n)
    } else if let Some(s) = val.as_str() {
        s.parse::<f64>().ok()
    } else {
        None
    }
}

fn json_as_u64(val: &serde_json::Value) -> Option<u64> {
    if let Some(u) = val.as_u64() {
        Some(u)
    } else if let Some(i) = val.as_i64() {
        u64::try_from(i).ok()
    } else if let Some(s) = val.as_str() {
        s.trim().parse::<u64>().ok()
    } else {
        None
    }
}

fn json_as_i64(val: &serde_json::Value) -> Option<i64> {
    if let Some(i) = val.as_i64() {
        Some(i)
    } else if let Some(u) = val.as_u64() {
        i64::try_from(u).ok()
    } else if let Some(s) = val.as_str() {
        s.trim().parse::<i64>().ok()
    } else {
        None
    }
}

fn parse_level_str_pairs(arr: Option<&Vec<serde_json::Value>>) -> Vec<(&str, &str)> {
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(items.len());
    for entry in items {
        if let Some(pair) = entry.as_array() {
            if pair.len() >= 2 {
                if let (Some(p), Some(q)) = (pair[0].as_str(), pair[1].as_str()) {
                    out.push((p, q));
                }
            }
        }
    }
    out
}

fn parse_level_pairs(arr: Option<&Vec<serde_json::Value>>) -> Vec<(f64, f64)> {
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(items.len());
    for entry in items {
        if let Some(pair) = entry.as_array() {
            if pair.len() >= 2 {
                if let (Some(p), Some(q)) = (json_as_f64(&pair[0]), json_as_f64(&pair[1])) {
                    out.push((p, q));
                }
            }
        } else if let Some(obj) = entry.as_object() {
            if let (Some(p_val), Some(s_val)) = (obj.get("p"), obj.get("s")) {
                if let (Some(p), Some(q)) = (json_as_f64(p_val), json_as_f64(s_val)) {
                    out.push((p, q));
                }
            }
        }
    }
    out
}

impl VenueStreamDecoder {
    pub fn new(venue: &str, symbol: &str, interval: &str) -> Result<Self, String> {
        let canonical = canonical_provider(venue)
            .ok_or_else(|| format!("Unsupported native market stream provider '{venue}'"))?;
        let interval_ns = parse_interval_ns(interval)?;
        Ok(Self {
            venue: canonical.to_string(),
            symbol: symbol.to_string(),
            interval: interval.trim().to_string(),
            interval_ns,
            bar_aggregator: BarAggregator::new(interval_ns),
            active_bar: None,
            book: LocalL2Book::new(100),
            bybit_dedup_ids: HashSet::new(),
            bybit_dedup_order: VecDeque::new(),
            book_sequence: None,
            book_ready: false,
            needs_ws_resubscribe: false,
            pending_deltas: Vec::new(),
            trade_seq: 0,
        })
    }

    pub fn needs_rest_snapshot(&self) -> bool {
        !self.book_ready && matches!(self.venue.as_str(), "binance" | "gateio")
    }

    pub fn needs_ws_resubscribe(&self) -> bool {
        self.needs_ws_resubscribe && matches!(self.venue.as_str(), "bybit" | "okx")
    }

    pub fn clear_ws_resubscribe(&mut self) {
        self.needs_ws_resubscribe = false;
    }

    fn protocol_provider(&self) -> Provider {
        match self.venue.as_str() {
            "binance" => Provider::Binance,
            "gateio" => Provider::GateIo,
            "bybit" => Provider::Bybit,
            "okx" => Provider::Okx,
            _ => Provider::Fixture,
        }
    }

    fn active_bar_to_frame(&self, bar: ActiveF64Bar, closed: bool) -> MarketStreamFrame {
        MarketStreamFrame::Bar {
            venue: self.venue.clone(),
            symbol: self.symbol.clone(),
            interval: self.interval.clone(),
            time: bar.open_time_ns / 1_000_000,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
            closed,
        }
    }

    fn emit_trade_and_bars(
        &mut self,
        price: f64,
        qty: f64,
        is_buyer_maker: bool,
        ts_ms: u64,
        frames: &mut Vec<MarketStreamFrame>,
    ) {
        if !price.is_finite() || !qty.is_finite() || price <= 0.0 || qty <= 0.0 {
            return;
        }
        frames.push(MarketStreamFrame::Trade {
            venue: self.venue.clone(),
            symbol: self.symbol.clone(),
            price,
            qty,
            is_buyer_maker,
            ts_ms,
        });

        self.trade_seq = self.trade_seq.saturating_add(1);
        let ts_ns = ts_ms.saturating_mul(1_000_000);

        let scaled_p = (price * SCALE_1E8).round();
        let scaled_q = (qty * SCALE_1E8).round();
        if scaled_p >= 1.0
            && scaled_q >= 1.0
            && scaled_p < i64::MAX as f64
            && scaled_q < i64::MAX as f64
        {
            let trade_event = TradeEvent {
                header: EventHeader::new(
                    1,
                    self.trade_seq,
                    ts_ns,
                    self.protocol_provider(),
                    Environment::Live,
                    DataStatus::Live,
                ),
                symbol_id: 1,
                timestamp_ns: ts_ns,
                price_ticks: scaled_p as i64,
                quantity: scaled_q as i64,
                aggressor_side: if is_buyer_maker {
                    AggressorSide::Sell
                } else {
                    AggressorSide::Buy
                },
            };
            let _ = self.bar_aggregator.ingest(&trade_event, false);
        }

        let bucket_start_ns = ts_ns - (ts_ns % self.interval_ns);
        match self.active_bar {
            None => {
                let next = ActiveF64Bar {
                    open_time_ns: bucket_start_ns,
                    open: price,
                    high: price,
                    low: price,
                    close: price,
                    volume: qty,
                };
                self.active_bar = Some(next);
                frames.push(self.active_bar_to_frame(next, false));
            }
            Some(active) if bucket_start_ns < active.open_time_ns => {
                // Out-of-order trade: preserve Trade frame, do not mutate bar history.
            }
            Some(mut active) if bucket_start_ns == active.open_time_ns => {
                active.high = active.high.max(price);
                active.low = active.low.min(price);
                active.close = price;
                active.volume += qty;
                self.active_bar = Some(active);
                frames.push(self.active_bar_to_frame(active, false));
            }
            Some(completed) => {
                frames.push(self.active_bar_to_frame(completed, true));
                let next = ActiveF64Bar {
                    open_time_ns: bucket_start_ns,
                    open: price,
                    high: price,
                    low: price,
                    close: price,
                    volume: qty,
                };
                self.active_bar = Some(next);
                frames.push(self.active_bar_to_frame(next, false));
            }
        }
    }

    fn apply_levels_and_emit_book(
        &mut self,
        bids: &[(f64, f64)],
        asks: &[(f64, f64)],
        ts_ms: u64,
        frames: &mut Vec<MarketStreamFrame>,
    ) {
        for &(p, q) in bids {
            self.book.apply_bid(p, q);
        }
        for &(p, q) in asks {
            self.book.apply_ask(p, q);
        }
        if self.book.is_crossed() {
            self.book.clear();
            self.book_ready = false;
            self.book_sequence = None;
            if matches!(self.venue.as_str(), "bybit" | "okx") {
                self.needs_ws_resubscribe = true;
            }
            frames.push(MarketStreamFrame::Status {
                venue: self.venue.clone(),
                symbol: self.symbol.clone(),
                state: "degraded".into(),
                detail: Some("Crossed order book; resyncing".into()),
            });
            return;
        }
        let (snap_bids, snap_asks) = self.book.snapshot();
        frames.push(MarketStreamFrame::Book {
            venue: self.venue.clone(),
            symbol: self.symbol.clone(),
            bids: snap_bids,
            asks: snap_asks,
            ts_ms,
        });
    }

    fn push_pending_delta(&mut self, delta: DepthDelta) {
        if self.pending_deltas.len() >= MAX_PENDING_DEPTH_DELTAS {
            self.pending_deltas.drain(..MAX_PENDING_DEPTH_DELTAS / 2);
        }
        self.pending_deltas.push(delta);
    }

    pub fn apply_binance_snapshot(
        &mut self,
        json: &serde_json::Value,
    ) -> Result<Vec<MarketStreamFrame>, String> {
        let last_update_id = json
            .get("lastUpdateId")
            .and_then(json_as_u64)
            .ok_or_else(|| "Binance snapshot missing lastUpdateId".to_string())?;
        let bids = parse_level_pairs(json.get("bids").and_then(serde_json::Value::as_array));
        let asks = parse_level_pairs(json.get("asks").and_then(serde_json::Value::as_array));

        self.book.clear();
        for (p, q) in bids {
            self.book.apply_bid(p, q);
        }
        for (p, q) in asks {
            self.book.apply_ask(p, q);
        }
        self.book_sequence = Some(last_update_id);

        let pending = std::mem::take(&mut self.pending_deltas);
        let mut bridged_ts = epoch_secs() * 1_000;
        let mut bridged_first = false;
        for d in pending {
            if d.u_last < last_update_id {
                continue;
            }
            let seq = self.book_sequence.unwrap_or(last_update_id);
            let ok = if !bridged_first {
                d.u_first <= last_update_id && d.u_last >= last_update_id
            } else {
                d.pu == Some(seq)
                    || (d.pu.is_none()
                        && d.u_first <= seq.saturating_add(1)
                        && d.u_last >= seq)
            };
            if !ok {
                continue;
            }
            bridged_first = true;
            for (p, q) in d.bids {
                self.book.apply_bid(p, q);
            }
            for (p, q) in d.asks {
                self.book.apply_ask(p, q);
            }
            self.book_sequence = Some(d.u_last);
            bridged_ts = d.ts_ms;
        }

        let mut frames = Vec::new();
        if self.book.is_crossed() {
            self.book.clear();
            self.book_ready = false;
            self.book_sequence = None;
            frames.push(MarketStreamFrame::Status {
                venue: self.venue.clone(),
                symbol: self.symbol.clone(),
                state: "degraded".into(),
                detail: Some("Crossed Binance snapshot; resyncing".into()),
            });
        } else {
            self.book_ready = true;
            let (snap_bids, snap_asks) = self.book.snapshot();
            frames.push(MarketStreamFrame::Book {
                venue: self.venue.clone(),
                symbol: self.symbol.clone(),
                bids: snap_bids,
                asks: snap_asks,
                ts_ms: bridged_ts,
            });
        }
        Ok(frames)
    }

    pub fn apply_gate_snapshot(
        &mut self,
        json: &serde_json::Value,
    ) -> Result<Vec<MarketStreamFrame>, String> {
        let snap_id = json
            .get("id")
            .and_then(json_as_u64)
            .ok_or_else(|| "Gate.io snapshot missing id".to_string())?;
        let bids = parse_level_pairs(json.get("bids").and_then(serde_json::Value::as_array));
        let asks = parse_level_pairs(json.get("asks").and_then(serde_json::Value::as_array));

        self.book.clear();
        for (p, q) in bids {
            self.book.apply_bid(p, q);
        }
        for (p, q) in asks {
            self.book.apply_ask(p, q);
        }
        self.book_sequence = Some(snap_id);

        let pending = std::mem::take(&mut self.pending_deltas);
        let mut bridged_ts = json
            .get("update")
            .and_then(json_as_f64)
            .map(|s| (s * 1_000.0) as u64)
            .unwrap_or_else(|| epoch_secs() * 1_000);
        let mut bridged_first = false;
        for d in pending {
            let seq = self.book_sequence.unwrap_or(snap_id);
            if d.u_last <= seq {
                continue;
            }
            let ok = if !bridged_first {
                d.u_first <= seq.saturating_add(1) && d.u_last > seq
            } else {
                d.u_first <= seq.saturating_add(1)
            };
            if !ok {
                continue;
            }
            bridged_first = true;
            for (p, q) in d.bids {
                self.book.apply_bid(p, q);
            }
            for (p, q) in d.asks {
                self.book.apply_ask(p, q);
            }
            self.book_sequence = Some(d.u_last);
            bridged_ts = d.ts_ms;
        }

        let mut frames = Vec::new();
        if self.book.is_crossed() {
            self.book.clear();
            self.book_ready = false;
            self.book_sequence = None;
            frames.push(MarketStreamFrame::Status {
                venue: self.venue.clone(),
                symbol: self.symbol.clone(),
                state: "degraded".into(),
                detail: Some("Crossed Gate.io snapshot; resyncing".into()),
            });
        } else {
            self.book_ready = true;
            let (snap_bids, snap_asks) = self.book.snapshot();
            frames.push(MarketStreamFrame::Book {
                venue: self.venue.clone(),
                symbol: self.symbol.clone(),
                bids: snap_bids,
                asks: snap_asks,
                ts_ms: bridged_ts,
            });
        }
        Ok(frames)
    }

    pub fn decode_text(&mut self, raw: &str) -> Result<Vec<MarketStreamFrame>, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed == "pong" || trimmed == "ping" {
            return Ok(Vec::new());
        }
        let val: serde_json::Value =
            serde_json::from_str(trimmed).map_err(|e| format!("Invalid venue JSON: {e}"))?;

        match self.venue.as_str() {
            "binance" => self.decode_binance(&val),
            "gateio" => self.decode_gate(&val),
            "bybit" => self.decode_bybit(&val),
            "okx" => self.decode_okx(&val),
            "hyperliquid" => self.decode_hyperliquid(&val),
            other => Err(format!("Unsupported venue '{other}'")),
        }
    }

    fn decode_binance(&mut self, root: &serde_json::Value) -> Result<Vec<MarketStreamFrame>, String> {
        let val = if root.get("stream").is_some() {
            root.get("data").unwrap_or(root)
        } else {
            root
        };

        if val.get("id").is_some() && val.get("result").is_some() {
            return Ok(Vec::new());
        }

        let mut frames = Vec::new();
        let event_type = val.get("e").and_then(serde_json::Value::as_str).unwrap_or("");
        match event_type {
            "aggTrade" => {
                if let (Some(p), Some(q), Some(ts), Some(m)) = (
                    val.get("p").and_then(json_as_f64),
                    val.get("q").and_then(json_as_f64),
                    val.get("T")
                        .or_else(|| val.get("E"))
                        .and_then(json_as_u64),
                    val.get("m").and_then(serde_json::Value::as_bool),
                ) {
                    self.emit_trade_and_bars(p, q, m, ts, &mut frames);
                }
            }
            "depthUpdate" => {
                let u_first = val.get("U").and_then(json_as_u64).unwrap_or(0);
                let u_last = val.get("u").and_then(json_as_u64).unwrap_or(0);
                let pu = val.get("pu").and_then(json_as_u64);
                let ts_ms = val
                    .get("E")
                    .or_else(|| val.get("T"))
                    .and_then(json_as_u64)
                    .unwrap_or_else(|| epoch_secs() * 1_000);
                let bids = parse_level_pairs(val.get("b").and_then(serde_json::Value::as_array));
                let asks = parse_level_pairs(val.get("a").and_then(serde_json::Value::as_array));

                if !self.book_ready {
                    self.push_pending_delta(DepthDelta {
                        u_first,
                        u_last,
                        pu,
                        ts_ms,
                        bids,
                        asks,
                    });
                } else if let Some(prev_u) = self.book_sequence {
                    if u_last <= prev_u {
                        return Ok(frames);
                    }
                    let contiguous =
                        pu == Some(prev_u) || (pu.is_none() && u_first <= prev_u.saturating_add(1));
                    if !contiguous {
                        self.book.clear();
                        self.book_ready = false;
                        self.book_sequence = None;
                        frames.push(MarketStreamFrame::Status {
                            venue: self.venue.clone(),
                            symbol: self.symbol.clone(),
                            state: "degraded".into(),
                            detail: Some("Binance L2 sequence gap; resyncing".into()),
                        });
                    } else {
                        self.book_sequence = Some(u_last);
                        self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                    }
                }
            }
            "forceOrder" => {
                if let Some(o) = val.get("o").and_then(serde_json::Value::as_object) {
                    let price = o
                        .get("ap")
                        .or_else(|| o.get("p"))
                        .and_then(json_as_f64)
                        .unwrap_or(0.0);
                    let qty = o
                        .get("z")
                        .or_else(|| o.get("l"))
                        .or_else(|| o.get("q"))
                        .and_then(json_as_f64)
                        .unwrap_or(0.0);
                    let ts_ms = o
                        .get("T")
                        .or_else(|| val.get("E"))
                        .and_then(json_as_u64)
                        .unwrap_or_else(|| epoch_secs() * 1_000);
                    let side = o
                        .get("S")
                        .and_then(serde_json::Value::as_str)
                        .map(|s| s.to_ascii_lowercase())
                        .unwrap_or_else(|| "sell".into());
                    if price > 0.0 && qty > 0.0 && price.is_finite() && qty.is_finite() {
                        frames.push(MarketStreamFrame::Liquidation {
                            venue: self.venue.clone(),
                            symbol: self.symbol.clone(),
                            side,
                            price,
                            qty,
                            notional_usd: price * qty,
                            ts_ms,
                        });
                    }
                }
            }
            "markPriceUpdate" => {
                let ts_ms = val
                    .get("E")
                    .and_then(json_as_u64)
                    .unwrap_or_else(|| epoch_secs() * 1_000);
                frames.push(MarketStreamFrame::Derivatives {
                    venue: self.venue.clone(),
                    symbol: self.symbol.clone(),
                    mark_price: val.get("p").and_then(json_as_f64),
                    index_price: val.get("i").and_then(json_as_f64),
                    funding_rate: val.get("r").and_then(json_as_f64),
                    next_funding_ms: val.get("T").and_then(json_as_u64),
                    open_interest: None,
                    ts_ms,
                });
            }
            "openInterestPoll" => {
                let ts_ms = val
                    .get("E")
                    .and_then(json_as_u64)
                    .unwrap_or_else(|| epoch_secs() * 1_000);
                if let Some(oi) = val.get("openInterest").and_then(json_as_f64) {
                    frames.push(MarketStreamFrame::Derivatives {
                        venue: self.venue.clone(),
                        symbol: self.symbol.clone(),
                        mark_price: None,
                        index_price: None,
                        funding_rate: None,
                        next_funding_ms: None,
                        open_interest: Some(oi),
                        ts_ms,
                    });
                }
            }
            _ => {}
        }
        Ok(frames)
    }

    fn decode_gate(&mut self, val: &serde_json::Value) -> Result<Vec<MarketStreamFrame>, String> {
        let event = val.get("event").and_then(serde_json::Value::as_str).unwrap_or("");
        let channel = val.get("channel").and_then(serde_json::Value::as_str).unwrap_or("");
        if event == "subscribe" || channel == "futures.pong" || event != "update" {
            return Ok(Vec::new());
        }

        let mut frames = Vec::new();
        match channel {
            "futures.trades" => {
                if let Some(items) = val.get("result").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let Some(price) = item.get("price").and_then(json_as_f64) else {
                            continue;
                        };
                        let Some(signed_size) = item.get("size").and_then(json_as_f64) else {
                            continue;
                        };
                        let ts_ms = item
                            .get("create_time_ms")
                            .and_then(json_as_u64)
                            .or_else(|| {
                                item.get("create_time")
                                    .and_then(json_as_f64)
                                    .map(|s| (s * 1_000.0) as u64)
                            })
                            .unwrap_or_else(|| epoch_secs() * 1_000);
                        let is_buyer_maker = signed_size < 0.0;
                        let qty = signed_size.abs();
                        self.emit_trade_and_bars(price, qty, is_buyer_maker, ts_ms, &mut frames);
                    }
                }
            }
            "futures.order_book_update" => {
                if let Some(res) = val.get("result").and_then(serde_json::Value::as_object) {
                    let full = res
                        .get("full")
                        .and_then(serde_json::Value::as_bool)
                        .unwrap_or(false);
                    let u_first = res.get("U").and_then(json_as_u64).unwrap_or(0);
                    let u_last = res.get("u").and_then(json_as_u64).unwrap_or(0);
                    let ts_ms = res
                        .get("t")
                        .and_then(json_as_u64)
                        .unwrap_or_else(|| epoch_secs() * 1_000);
                    let bids = parse_level_pairs(res.get("b").and_then(serde_json::Value::as_array));
                    let asks = parse_level_pairs(res.get("a").and_then(serde_json::Value::as_array));

                    if full {
                        self.book.clear();
                        self.book_ready = true;
                        self.book_sequence = Some(u_last);
                        self.pending_deltas.clear();
                        self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                    } else if !self.book_ready {
                        self.push_pending_delta(DepthDelta {
                            u_first,
                            u_last,
                            pu: None,
                            ts_ms,
                            bids,
                            asks,
                        });
                    } else if let Some(prev_u) = self.book_sequence {
                        if u_last <= prev_u {
                            return Ok(frames);
                        }
                        if u_first > prev_u.saturating_add(1) {
                            self.book.clear();
                            self.book_ready = false;
                            self.book_sequence = None;
                            frames.push(MarketStreamFrame::Status {
                                venue: self.venue.clone(),
                                symbol: self.symbol.clone(),
                                state: "degraded".into(),
                                detail: Some("Gate.io L2 sequence gap; resyncing".into()),
                            });
                        } else {
                            self.book_sequence = Some(u_last);
                            self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                        }
                    }
                }
            }
            "futures.tickers" => {
                if let Some(items) = val.get("result").and_then(serde_json::Value::as_array) {
                    let ts_ms = val
                        .get("time_ms")
                        .and_then(json_as_u64)
                        .unwrap_or_else(|| epoch_secs() * 1_000);
                    for item in items {
                        frames.push(MarketStreamFrame::Derivatives {
                            venue: self.venue.clone(),
                            symbol: self.symbol.clone(),
                            mark_price: item.get("mark_price").and_then(json_as_f64),
                            index_price: item.get("index_price").and_then(json_as_f64),
                            funding_rate: item.get("funding_rate").and_then(json_as_f64),
                            next_funding_ms: None,
                            open_interest: item.get("total_size").and_then(json_as_f64),
                            ts_ms,
                        });
                    }
                }
            }
            _ => {}
        }
        Ok(frames)
    }

    fn record_bybit_trade_id(&mut self, id: &str) -> bool {
        if self.bybit_dedup_ids.contains(id) {
            return false;
        }
        if self.bybit_dedup_order.len() >= MAX_BYBIT_DEDUP_IDS {
            if let Some(evicted) = self.bybit_dedup_order.pop_front() {
                self.bybit_dedup_ids.remove(&evicted);
            }
        }
        let owned = id.to_string();
        self.bybit_dedup_ids.insert(owned.clone());
        self.bybit_dedup_order.push_back(owned);
        true
    }

    fn decode_bybit(&mut self, val: &serde_json::Value) -> Result<Vec<MarketStreamFrame>, String> {
        let mut frames = Vec::new();
        if val.get("op").is_some() {
            if val.get("success").and_then(serde_json::Value::as_bool) == Some(false) {
                let detail = val
                    .get("ret_msg")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("Bybit operation rejected")
                    .to_string();
                frames.push(MarketStreamFrame::Status {
                    venue: self.venue.clone(),
                    symbol: self.symbol.clone(),
                    state: "degraded".into(),
                    detail: Some(detail),
                });
            }
            return Ok(frames);
        }

        let topic = val.get("topic").and_then(serde_json::Value::as_str).unwrap_or("");
        if topic.starts_with("publicTrade.") {
            if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                for item in items {
                    if let Some(trade_id) = item.get("i").and_then(serde_json::Value::as_str) {
                        if !self.record_bybit_trade_id(trade_id) {
                            continue;
                        }
                    }
                    let Some(price) = item.get("p").and_then(json_as_f64) else {
                        continue;
                    };
                    let Some(qty) = item.get("v").and_then(json_as_f64) else {
                        continue;
                    };
                    let ts_ms = item
                        .get("T")
                        .and_then(json_as_u64)
                        .or_else(|| val.get("ts").and_then(json_as_u64))
                        .unwrap_or_else(|| epoch_secs() * 1_000);
                    let is_buyer_maker = item
                        .get("S")
                        .and_then(serde_json::Value::as_str)
                        .is_some_and(|s| s.eq_ignore_ascii_case("Sell"));
                    self.emit_trade_and_bars(price, qty, is_buyer_maker, ts_ms, &mut frames);
                }
            }
        } else if topic.starts_with("orderbook.") {
            let msg_type = val.get("type").and_then(serde_json::Value::as_str).unwrap_or("");
            let ts_ms = val
                .get("ts")
                .and_then(json_as_u64)
                .unwrap_or_else(|| epoch_secs() * 1_000);
            if let Some(data) = val.get("data").and_then(serde_json::Value::as_object) {
                let u = data.get("u").and_then(json_as_u64).unwrap_or(0);
                let bids = parse_level_pairs(data.get("b").and_then(serde_json::Value::as_array));
                let asks = parse_level_pairs(data.get("a").and_then(serde_json::Value::as_array));

                if msg_type == "snapshot" || u == 1 {
                    self.book.clear();
                    self.book_ready = true;
                    self.needs_ws_resubscribe = false;
                    self.book_sequence = Some(u);
                    self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                } else if msg_type == "delta" && self.book_ready {
                    if let Some(prev_u) = self.book_sequence {
                        if u <= prev_u {
                            return Ok(frames);
                        }
                    }
                    self.book_sequence = Some(u);
                    self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                }
            }
        } else if topic.starts_with("allLiquidation.") || topic.starts_with("liquidation.") {
            let items: Vec<&serde_json::Value> = if let Some(arr) = val.get("data").and_then(serde_json::Value::as_array) {
                arr.iter().collect()
            } else if let Some(obj) = val.get("data") {
                vec![obj]
            } else {
                Vec::new()
            };
            for item in items {
                let price = item.get("p").or_else(|| item.get("price")).and_then(json_as_f64).unwrap_or(0.0);
                let qty = item.get("v").or_else(|| item.get("size")).and_then(json_as_f64).unwrap_or(0.0);
                let ts_ms = item
                    .get("T")
                    .or_else(|| item.get("updatedTime"))
                    .or_else(|| val.get("ts"))
                    .and_then(json_as_u64)
                    .unwrap_or_else(|| epoch_secs() * 1_000);
                let side = item
                    .get("S")
                    .or_else(|| item.get("side"))
                    .and_then(serde_json::Value::as_str)
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_else(|| "sell".into());
                if price > 0.0 && qty > 0.0 && price.is_finite() && qty.is_finite() {
                    frames.push(MarketStreamFrame::Liquidation {
                        venue: self.venue.clone(),
                        symbol: self.symbol.clone(),
                        side,
                        price,
                        qty,
                        notional_usd: price * qty,
                        ts_ms,
                    });
                }
            }
        } else if topic.starts_with("tickers.") {
            if let Some(data) = val.get("data").and_then(serde_json::Value::as_object) {
                let ts_ms = val
                    .get("ts")
                    .and_then(json_as_u64)
                    .unwrap_or_else(|| epoch_secs() * 1_000);
                let mark_price = data.get("markPrice").and_then(json_as_f64);
                let index_price = data.get("indexPrice").and_then(json_as_f64);
                let funding_rate = data.get("fundingRate").and_then(json_as_f64);
                let next_funding_ms = data.get("nextFundingTime").and_then(json_as_u64);
                let open_interest = data.get("openInterest").and_then(json_as_f64);
                if mark_price.is_some()
                    || index_price.is_some()
                    || funding_rate.is_some()
                    || open_interest.is_some()
                {
                    frames.push(MarketStreamFrame::Derivatives {
                        venue: self.venue.clone(),
                        symbol: self.symbol.clone(),
                        mark_price,
                        index_price,
                        funding_rate,
                        next_funding_ms,
                        open_interest,
                        ts_ms,
                    });
                }
            }
        }
        Ok(frames)
    }

    fn decode_okx(&mut self, val: &serde_json::Value) -> Result<Vec<MarketStreamFrame>, String> {
        let mut frames = Vec::new();
        if let Some(event) = val.get("event").and_then(serde_json::Value::as_str) {
            if event == "error" {
                let detail = val
                    .get("msg")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("OKX WebSocket error")
                    .to_string();
                frames.push(MarketStreamFrame::Status {
                    venue: self.venue.clone(),
                    symbol: self.symbol.clone(),
                    state: "degraded".into(),
                    detail: Some(detail),
                });
            }
            return Ok(frames);
        }

        let channel = val
            .get("arg")
            .and_then(|a| a.get("channel"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        match channel {
            "trades" => {
                if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let Some(price) = item.get("px").and_then(json_as_f64) else {
                            continue;
                        };
                        let Some(qty) = item.get("sz").and_then(json_as_f64) else {
                            continue;
                        };
                        let ts_ms = item
                            .get("ts")
                            .and_then(json_as_u64)
                            .unwrap_or_else(|| epoch_secs() * 1_000);
                        let is_buyer_maker = item
                            .get("side")
                            .and_then(serde_json::Value::as_str)
                            .is_some_and(|s| s.eq_ignore_ascii_case("sell"));
                        self.emit_trade_and_bars(price, qty, is_buyer_maker, ts_ms, &mut frames);
                    }
                }
            }
            "books" | "books5" => {
                let action = val
                    .get("action")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("snapshot");
                if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let ts_ms = item
                            .get("ts")
                            .and_then(json_as_u64)
                            .unwrap_or_else(|| epoch_secs() * 1_000);
                        let seq_id = item.get("seqId").and_then(json_as_u64);
                        let prev_seq_id = item.get("prevSeqId").and_then(json_as_i64);
                        let bids =
                            parse_level_pairs(item.get("bids").and_then(serde_json::Value::as_array));
                        let asks =
                            parse_level_pairs(item.get("asks").and_then(serde_json::Value::as_array));

                        if action == "snapshot" || channel == "books5" {
                            if action == "snapshot" {
                                if let Some(expected_crc) = item.get("checksum").and_then(json_as_i64) {
                                    let raw_bids = parse_level_str_pairs(
                                        item.get("bids").and_then(serde_json::Value::as_array),
                                    );
                                    let raw_asks = parse_level_str_pairs(
                                        item.get("asks").and_then(serde_json::Value::as_array),
                                    );
                                    let computed =
                                        zt_core::order_book::okx_book_checksum(&raw_bids, &raw_asks);
                                    if computed != expected_crc as i32 {
                                        self.book.clear();
                                        self.book_ready = false;
                                        self.book_sequence = None;
                                        self.needs_ws_resubscribe = true;
                                        frames.push(MarketStreamFrame::Status {
                                            venue: self.venue.clone(),
                                            symbol: self.symbol.clone(),
                                            state: "degraded".into(),
                                            detail: Some("OKX L2 checksum mismatch; resyncing".into()),
                                        });
                                        continue;
                                    }
                                }
                            }
                            self.book.clear();
                            self.book_ready = true;
                            self.needs_ws_resubscribe = false;
                            self.book_sequence = seq_id;
                            self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                        } else if self.book_ready {
                            if let (Some(prev), Some(expected)) = (prev_seq_id, self.book_sequence) {
                                if prev != -1 && prev as u64 != expected {
                                    self.book.clear();
                                    self.book_ready = false;
                                    self.book_sequence = None;
                                    self.needs_ws_resubscribe = true;
                                    frames.push(MarketStreamFrame::Status {
                                        venue: self.venue.clone(),
                                        symbol: self.symbol.clone(),
                                        state: "degraded".into(),
                                        detail: Some("OKX L2 sequence gap; resyncing".into()),
                                    });
                                    continue;
                                }
                            }
                            if let Some(seq) = seq_id {
                                self.book_sequence = Some(seq);
                            }
                            self.apply_levels_and_emit_book(&bids, &asks, ts_ms, &mut frames);
                        }
                    }
                }
            }
            "liquidation-orders" => {
                if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let inst = item.get("instId").and_then(serde_json::Value::as_str).unwrap_or("");
                        if !inst.is_empty() && !inst.eq_ignore_ascii_case(&self.symbol) {
                            continue;
                        }
                        if let Some(details) = item.get("details").and_then(serde_json::Value::as_array) {
                            for detail in details {
                                let price = detail.get("bkPx").and_then(json_as_f64).unwrap_or(0.0);
                                let qty = detail.get("sz").and_then(json_as_f64).unwrap_or(0.0);
                                let ts_ms = detail
                                    .get("ts")
                                    .and_then(json_as_u64)
                                    .unwrap_or_else(|| epoch_secs() * 1_000);
                                let side = detail
                                    .get("side")
                                    .and_then(serde_json::Value::as_str)
                                    .map(|s| s.to_ascii_lowercase())
                                    .unwrap_or_else(|| "sell".into());
                                if price > 0.0 && qty > 0.0 && price.is_finite() && qty.is_finite() {
                                    frames.push(MarketStreamFrame::Liquidation {
                                        venue: self.venue.clone(),
                                        symbol: self.symbol.clone(),
                                        side,
                                        price,
                                        qty,
                                        notional_usd: price * qty,
                                        ts_ms,
                                    });
                                }
                            }
                        }
                    }
                }
            }
            "open-interest" => {
                if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let ts_ms = item
                            .get("ts")
                            .and_then(json_as_u64)
                            .unwrap_or_else(|| epoch_secs() * 1_000);
                        let oi = item.get("oiCcy").or_else(|| item.get("oi")).and_then(json_as_f64);
                        if oi.is_some() {
                            frames.push(MarketStreamFrame::Derivatives {
                                venue: self.venue.clone(),
                                symbol: self.symbol.clone(),
                                mark_price: None,
                                index_price: None,
                                funding_rate: None,
                                next_funding_ms: None,
                                open_interest: oi,
                                ts_ms,
                            });
                        }
                    }
                }
            }
            "funding-rate" => {
                if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let ts_ms = item
                            .get("fundingTime")
                            .and_then(json_as_u64)
                            .unwrap_or_else(|| epoch_secs() * 1_000);
                        frames.push(MarketStreamFrame::Derivatives {
                            venue: self.venue.clone(),
                            symbol: self.symbol.clone(),
                            mark_price: None,
                            index_price: None,
                            funding_rate: item.get("fundingRate").and_then(json_as_f64),
                            next_funding_ms: item.get("nextFundingTime").and_then(json_as_u64),
                            open_interest: None,
                            ts_ms,
                        });
                    }
                }
            }
            _ => {}
        }
        Ok(frames)
    }

    fn decode_hyperliquid(&mut self, val: &serde_json::Value) -> Result<Vec<MarketStreamFrame>, String> {
        let channel = val
            .get("channel")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        let mut frames = Vec::new();
        match channel {
            "pong" | "subscriptionResponse" => {}
            "trades" => {
                if let Some(items) = val.get("data").and_then(serde_json::Value::as_array) {
                    for item in items {
                        let Some(price) = item.get("px").and_then(json_as_f64) else {
                            continue;
                        };
                        let Some(qty) = item.get("sz").and_then(json_as_f64) else {
                            continue;
                        };
                        let ts_ms = item
                            .get("time")
                            .and_then(json_as_u64)
                            .unwrap_or_else(|| epoch_secs() * 1_000);
                        // Hyperliquid side "A" = sell aggressor (buyer is maker), "B" = buy aggressor.
                        let is_buyer_maker = item
                            .get("side")
                            .and_then(serde_json::Value::as_str)
                            .is_some_and(|s| s.eq_ignore_ascii_case("A"));
                        self.emit_trade_and_bars(price, qty, is_buyer_maker, ts_ms, &mut frames);
                    }
                }
            }
            "l2Book" => {
                let data = val.get("data").unwrap_or(&serde_json::Value::Null);
                let levels = data.get("levels").and_then(serde_json::Value::as_array);
                if let Some(sides) = levels {
                    if sides.len() >= 2 {
                        self.book.clear();
                        if let Some(bids) = sides[0].as_array() {
                            for lvl in bids {
                                if let (Some(px), Some(sz)) = (
                                    lvl.get("px").and_then(json_as_f64),
                                    lvl.get("sz").and_then(json_as_f64),
                                ) {
                                    self.book.apply_bid(px, sz);
                                }
                            }
                        }
                        if let Some(asks) = sides[1].as_array() {
                            for lvl in asks {
                                if let (Some(px), Some(sz)) = (
                                    lvl.get("px").and_then(json_as_f64),
                                    lvl.get("sz").and_then(json_as_f64),
                                ) {
                                    self.book.apply_ask(px, sz);
                                }
                            }
                        }
                        if !self.book.is_crossed() {
                            self.book_ready = true;
                            let (bids, asks) = self.book.snapshot();
                            let ts_ms = data
                                .get("time")
                                .and_then(json_as_u64)
                                .unwrap_or_else(|| epoch_secs() * 1_000);
                            frames.push(MarketStreamFrame::Book {
                                venue: self.venue.clone(),
                                symbol: self.symbol.clone(),
                                bids,
                                asks,
                                ts_ms,
                            });
                        }
                    }
                }
            }
            "activeAssetCtx" => {
                if let Some(ctx) = val.get("data").and_then(|d| d.get("ctx")) {
                    let ts_ms = epoch_secs() * 1_000;
                    frames.push(MarketStreamFrame::Derivatives {
                        venue: self.venue.clone(),
                        symbol: self.symbol.clone(),
                        mark_price: ctx.get("markPx").and_then(json_as_f64),
                        index_price: ctx.get("oraclePx").and_then(json_as_f64),
                        funding_rate: ctx.get("funding").and_then(json_as_f64),
                        next_funding_ms: None,
                        open_interest: ctx.get("openInterest").and_then(json_as_f64),
                        ts_ms,
                    });
                }
            }
            _ => {}
        }
        Ok(frames)
    }
}

struct ActiveStream {
    generation: u64,
    cancel: watch::Sender<bool>,
    state: String,
}

/// Manages active desktop WebSocket market data tasks keyed by `provider:symbol`.
#[derive(Default)]
pub struct MarketStreamManager {
    streams: Arc<Mutex<HashMap<String, ActiveStream>>>,
    next_generation: AtomicU64,
}

impl Drop for MarketStreamManager {
    fn drop(&mut self) {
        self.stop_all();
    }
}

pub(crate) fn ensure_rustls_provider() {
    RUSTLS_PROVIDER_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn canonical_provider(provider: &str) -> Option<&'static str> {
    match provider.trim().to_ascii_lowercase().as_str() {
        "binance" => Some("binance"),
        "gateio" | "gate" => Some("gateio"),
        "bybit" => Some("bybit"),
        "okx" => Some("okx"),
        "hyperliquid" | "hl" => Some("hyperliquid"),
        _ => None,
    }
}

pub fn canonical_public_provider(provider: &str) -> Option<zt_adapters::PublicProvider> {
    match canonical_provider(provider)? {
        // Binance Futures USD-M is selected on desktop rather than BinanceSpot.
        "binance" => None,
        "gateio" => Some(zt_adapters::PublicProvider::GateFutures),
        "bybit" => Some(zt_adapters::PublicProvider::BybitLinear),
        "okx" => Some(zt_adapters::PublicProvider::OkxSwap),
        _ => None,
    }
}

fn split_compact_pair(raw: &str) -> (&str, &str) {
    for quote in ["USDT", "USDC", "USD"] {
        if let Some(base) = raw.strip_suffix(quote) {
            if !base.is_empty() {
                return (base, quote);
            }
        }
    }
    (raw, "")
}

/// Normalizes a user symbol string for the specified canonical venue endpoint.
pub fn normalize_provider_symbol(provider: &str, symbol: &str) -> Result<String, String> {
    let canonical = canonical_provider(provider)
        .ok_or_else(|| format!("Unsupported native market stream provider '{provider}'"))?;
    let clean: String = symbol
        .trim()
        .to_ascii_uppercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
        .collect();

    if clean.is_empty() {
        return Err("Market symbol cannot be empty".into());
    }

    let stripped_swap = clean
        .strip_suffix("-SWAP")
        .or_else(|| clean.strip_suffix("_SWAP"))
        .unwrap_or(&clean);

    let normalized = match canonical {
        "binance" | "bybit" => stripped_swap.replace(['_', '-'], ""),
        "gateio" => {
            if stripped_swap.contains('_') {
                stripped_swap.to_string()
            } else if stripped_swap.contains('-') {
                stripped_swap.replace('-', "_")
            } else {
                let (base, quote) = split_compact_pair(stripped_swap);
                if quote.is_empty() {
                    format!("{base}_USDT")
                } else {
                    format!("{base}_{quote}")
                }
            }
        }
        "okx" => {
            let hyphenated = clean.replace('_', "-");
            if let Some(stem) = hyphenated.strip_suffix("-SWAP") {
                if stem.contains('-') {
                    format!("{stem}-SWAP")
                } else {
                    let (base, quote) = split_compact_pair(stem);
                    if quote.is_empty() {
                        format!("{base}-USDT-SWAP")
                    } else {
                        format!("{base}-{quote}-SWAP")
                    }
                }
            } else if hyphenated.contains('-') {
                format!("{hyphenated}-SWAP")
            } else {
                let (base, quote) = split_compact_pair(&hyphenated);
                if quote.is_empty() {
                    format!("{base}-USDT-SWAP")
                } else {
                    format!("{base}-{quote}-SWAP")
                }
            }
        }
        "hyperliquid" => crate::hyperliquid::normalize_hyperliquid_coin(stripped_swap)?,
        _ => unreachable!(),
    };

    if normalized.is_empty() || normalized.starts_with(['_', '-']) || normalized.ends_with(['_', '-']) {
        return Err(format!("Invalid market symbol '{symbol}' for '{canonical}'"));
    }

    Ok(normalized)
}

pub fn provider_endpoint(provider: &str) -> Result<&'static str, String> {
    match canonical_provider(provider) {
        Some("binance") => Ok("wss://fstream.binance.com/public/ws"),
        Some("gateio") => Ok("wss://fx-ws.gateio.ws/v4/ws/usdt"),
        Some("bybit") => Ok("wss://stream.bybit.com/v5/public/linear"),
        Some("okx") => Ok("wss://ws.okx.com/ws/v5/public"),
        Some("hyperliquid") => Ok("wss://api.hyperliquid.xyz/ws"),
        _ => Err(format!("Unsupported native market stream provider '{provider}'")),
    }
}

pub fn build_subscribe_frames(
    provider: &str,
    normalized_symbol: &str,
    time_secs: u64,
    request_id: u64,
) -> Result<Vec<String>, String> {
    match canonical_provider(provider) {
        Some("binance") => {
            let lower = normalized_symbol.to_ascii_lowercase();
            let frame = serde_json::json!({
                "method": "SUBSCRIBE",
                "params": [
                    format!("{lower}@bookTicker"),
                    format!("{lower}@depth@100ms"),
                ],
                "id": request_id,
            });
            Ok(vec![frame.to_string()])
        }
        Some("gateio") => {
            let specs = [
                ("futures.trades", serde_json::json!([normalized_symbol])),
                ("futures.book_ticker", serde_json::json!([normalized_symbol])),
                (
                    "futures.order_book_update",
                    serde_json::json!([normalized_symbol, "100ms", "100"]),
                ),
                ("futures.tickers", serde_json::json!([normalized_symbol])),
            ];
            Ok(specs
                .into_iter()
                .map(|(channel, payload)| {
                    serde_json::json!({
                        "time": time_secs,
                        "channel": channel,
                        "event": "subscribe",
                        "payload": payload,
                    })
                    .to_string()
                })
                .collect())
        }
        Some("bybit") => {
            let frame = serde_json::json!({
                "op": "subscribe",
                "args": [
                    format!("publicTrade.{normalized_symbol}"),
                    format!("tickers.{normalized_symbol}"),
                    format!("orderbook.50.{normalized_symbol}"),
                    format!("allLiquidation.{normalized_symbol}"),
                ],
            });
            Ok(vec![frame.to_string()])
        }
        Some("okx") => {
            let frame = serde_json::json!({
                "op": "subscribe",
                "args": [
                    { "channel": "trades", "instId": normalized_symbol },
                    { "channel": "tickers", "instId": normalized_symbol },
                    { "channel": "books", "instId": normalized_symbol },
                    { "channel": "liquidation-orders", "instType": "SWAP" },
                    { "channel": "open-interest", "instId": normalized_symbol },
                    { "channel": "funding-rate", "instId": normalized_symbol },
                ],
            });
            Ok(vec![frame.to_string()])
        }
        Some("hyperliquid") => Ok(vec![
            serde_json::json!({
                "method": "subscribe",
                "subscription": { "type": "trades", "coin": normalized_symbol },
            })
            .to_string(),
            serde_json::json!({
                "method": "subscribe",
                "subscription": { "type": "l2Book", "coin": normalized_symbol },
            })
            .to_string(),
            serde_json::json!({
                "method": "subscribe",
                "subscription": { "type": "activeAssetCtx", "coin": normalized_symbol },
            })
            .to_string(),
        ]),
        _ => Err(format!("Unsupported native market stream provider '{provider}'")),
    }
}

pub fn build_binance_market_subscribe_frame(normalized_symbol: &str, request_id: u64) -> String {
    let lower = normalized_symbol.to_ascii_lowercase();
    serde_json::json!({
        "method": "SUBSCRIBE",
        "params": [
            format!("{lower}@aggTrade"),
            format!("{lower}@forceOrder"),
            format!("{lower}@markPrice@1s"),
        ],
        "id": request_id,
    })
    .to_string()
}

pub fn heartbeat_message(provider: &str, time_secs: u64) -> Option<Message> {
    match canonical_provider(provider) {
        Some("okx") => Some(Message::Text("ping".into())),
        Some("bybit") => Some(Message::Text(r#"{"op":"ping"}"#.into())),
        Some("gateio") => Some(Message::Text(
            serde_json::json!({
                "time": time_secs,
                "channel": "futures.ping",
            })
            .to_string()
            .into(),
        )),
        Some("binance") => Some(Message::Ping(Default::default())),
        Some("hyperliquid") => Some(Message::Text(r#"{"method":"ping"}"#.into())),
        _ => None,
    }
}

fn summarize_stream_counts(streams: &HashMap<String, ActiveStream>) -> (usize, usize, usize) {
    let active = streams.len();
    let mut connected = 0;
    let mut degraded = 0;
    for entry in streams.values() {
        match entry.state.as_str() {
            "connected" => connected += 1,
            "degraded" => degraded += 1,
            _ => {}
        }
    }
    (active, connected, degraded)
}

fn refresh_tray_status(app: &AppHandle, streams: &Arc<Mutex<HashMap<String, ActiveStream>>>) {
    let text = {
        let Ok(guard) = streams.lock() else {
            return;
        };
        let (active, connected, degraded) = summarize_stream_counts(&guard);
        crate::tray::format_market_status(active, connected, degraded)
    };
    crate::tray::update_market_status(app, &text);
}

fn set_stream_state(
    app: Option<&AppHandle>,
    streams: &Arc<Mutex<HashMap<String, ActiveStream>>>,
    key: &str,
    generation: u64,
    new_state: &str,
) {
    let text = {
        let Ok(mut guard) = streams.lock() else {
            return;
        };
        if let Some(entry) = guard.get_mut(key) {
            if entry.generation == generation {
                entry.state = new_state.to_string();
            }
        }
        let (active, connected, degraded) = summarize_stream_counts(&guard);
        crate::tray::format_market_status(active, connected, degraded)
    };
    if let Some(app_handle) = app {
        crate::tray::update_market_status(app_handle, &text);
    }
}

fn emit_status(
    app: Option<&AppHandle>,
    emit: &mut dyn FnMut(MarketStreamFrame),
    provider: &str,
    symbol: &str,
    status: &str,
    reason: Option<String>,
) {
    if let Some(app_handle) = app {
        let timestamp = crate::commands::now_iso();
        let payload = match reason.as_deref() {
            Some(detail) => serde_json::json!({
                "provider": provider,
                "symbol": symbol,
                "status": status,
                "reason": detail,
                "timestamp": timestamp,
            }),
            None => serde_json::json!({
                "provider": provider,
                "symbol": symbol,
                "status": status,
                "timestamp": timestamp,
            }),
        };
        let _ = app_handle.emit("market-data-status", payload);
    }

    emit(MarketStreamFrame::Status {
        venue: provider.to_string(),
        symbol: symbol.to_string(),
        state: status.to_string(),
        detail: reason,
    });
}

fn emit_error(
    emit: &mut dyn FnMut(MarketStreamFrame),
    provider: &str,
    symbol: &str,
    message: &str,
) {
    emit(MarketStreamFrame::Status {
        venue: provider.to_string(),
        symbol: symbol.to_string(),
        state: "degraded".to_string(),
        detail: Some(message.to_string()),
    });
}

impl MarketStreamManager {
    /// Starts or replaces a real public WebSocket market data stream task.
    pub fn start_stream(
        &self,
        app: AppHandle,
        provider: &str,
        symbol: &str,
        interval_str: &str,
        decode_in_rust: bool,
        on_event: Option<Channel<MarketStreamFrame>>,
    ) -> Result<(), String> {
        let canonical = canonical_provider(provider)
            .ok_or_else(|| format!("Unsupported native market stream provider '{provider}'"))?;
        let _ = parse_interval_ns(interval_str)?;
        let _ = canonical_public_provider(canonical);
        let normalized_symbol = normalize_provider_symbol(canonical, symbol)?;
        let endpoint = provider_endpoint(canonical)?;
        let key = format!("{canonical}:{normalized_symbol}");
        let generation = self.next_generation.fetch_add(1, Ordering::Relaxed) + 1;
        let (cancel_tx, cancel_rx) = watch::channel(false);

        {
            let mut guard = self.streams.lock().map_err(|e| e.to_string())?;
            if let Some(previous) = guard.insert(
                key.clone(),
                ActiveStream {
                    generation,
                    cancel: cancel_tx,
                    state: "connecting".to_string(),
                },
            ) {
                let _ = previous.cancel.send(true);
            }
        }
        refresh_tray_status(&app, &self.streams);

        let mut frame_emit = |frame: MarketStreamFrame| {
            if let Some(ch) = on_event.as_ref() {
                let _ = ch.send(frame);
            }
        };
        emit_status(
            Some(&app),
            &mut frame_emit,
            canonical,
            &normalized_symbol,
            "connecting",
            None,
        );

        let streams = Arc::clone(&self.streams);
        let interval_owned = interval_str.trim().to_string();
        tauri::async_runtime::spawn(async move {
            run_stream_loop(
                app,
                streams,
                key,
                generation,
                canonical.to_string(),
                normalized_symbol,
                interval_owned,
                decode_in_rust,
                endpoint.to_string(),
                cancel_rx,
                on_event,
            )
            .await;
        });

        Ok(())
    }

    /// Signals matching active streams to stop cleanly and returns the count stopped.
    pub fn stop_stream_with_app(
        &self,
        app: Option<&AppHandle>,
        provider: Option<&str>,
        symbol: Option<&str>,
    ) -> Result<usize, String> {
        let target_provider = match provider.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(
                canonical_provider(p)
                    .ok_or_else(|| format!("Unsupported native market stream provider '{p}'"))?,
            ),
            None => None,
        };

        let symbol_filter = symbol.map(str::trim).filter(|s| !s.is_empty());
        if target_provider.is_none() {
            if let Some(s) = symbol_filter {
                let _ = normalize_provider_symbol("binance", s)?;
            }
        }
        let target_key = match (target_provider, symbol_filter) {
            (Some(p), Some(s)) => Some(format!("{p}:{}", normalize_provider_symbol(p, s)?)),
            _ => None,
        };

        let (stopped, tray_text) = {
            let mut guard = self.streams.lock().map_err(|e| e.to_string())?;
            let keys: Vec<String> = guard
                .keys()
                .filter(|key| match (&target_key, target_provider, symbol_filter) {
                    (Some(exact), _, _) => *key == exact,
                    (None, Some(p), _) => key.starts_with(&format!("{p}:")),
                    (None, None, Some(sym)) => key.split_once(':').is_some_and(|(prov, key_sym)| {
                        normalize_provider_symbol(prov, sym)
                            .is_ok_and(|expected| expected == key_sym)
                    }),
                    (None, None, None) => true,
                })
                .cloned()
                .collect();

            let stopped = keys.len();
            for key in keys {
                if let Some(entry) = guard.remove(&key) {
                    let _ = entry.cancel.send(true);
                }
            }
            let text = app.map(|_| {
                let (active, connected, degraded) = summarize_stream_counts(&guard);
                crate::tray::format_market_status(active, connected, degraded)
            });
            (stopped, text)
        };
        if let (Some(app_handle), Some(text)) = (app, tray_text) {
            crate::tray::update_market_status(app_handle, &text);
        }
        Ok(stopped)
    }

    #[allow(dead_code)]
    pub fn stop_stream(&self, provider: Option<&str>, symbol: Option<&str>) -> Result<usize, String> {
        self.stop_stream_with_app(None, provider, symbol)
    }

    /// Cancels every active market stream task synchronously during shutdown.
    pub fn stop_all(&self) {
        if let Ok(mut guard) = self.streams.lock() {
            for (_, entry) in guard.drain() {
                let _ = entry.cancel.send(true);
            }
        }
    }
}

enum StreamFeedInput {
    Text(String),
    Snapshot(serde_json::Value),
    SecondaryDegraded(String),
    SecondaryRecovered,
}

struct ResetInFlight(Arc<AtomicBool>);

impl Drop for ResetInFlight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn snapshot_url_for_provider(provider: &str, symbol: &str) -> Option<String> {
    match provider {
        "binance" => Some(format!(
            "https://fapi.binance.com/fapi/v1/depth?symbol={symbol}&limit=100"
        )),
        "gateio" => Some(format!(
            "https://api.gateio.ws/api/v4/futures/usdt/order_book?contract={symbol}&limit=100&with_id=true"
        )),
        _ => None,
    }
}

fn spawn_l2_snapshot_fetch_with_url(
    url: String,
    in_flight: Arc<AtomicBool>,
    tx: mpsc::Sender<StreamFeedInput>,
) {
    tokio::spawn(async move {
        let _guard = ResetInFlight(in_flight);
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .build()
        {
            Ok(c) => c,
            Err(err) => {
                let _ = tx
                    .send(StreamFeedInput::SecondaryDegraded(format!(
                        "L2 snapshot client error: {err}"
                    )))
                    .await;
                return;
            }
        };
        let resp = match client.get(&url).send().await {
            Ok(r) => r,
            Err(err) => {
                let _ = tx
                    .send(StreamFeedInput::SecondaryDegraded(format!(
                        "L2 snapshot request failed: {err}"
                    )))
                    .await;
                return;
            }
        };
        if !resp.status().is_success() {
            let _ = tx
                .send(StreamFeedInput::SecondaryDegraded(format!(
                    "L2 snapshot HTTP {}",
                    resp.status().as_u16()
                )))
                .await;
            return;
        }
        match resp.json::<serde_json::Value>().await {
            Ok(json) => {
                let _ = tx.send(StreamFeedInput::Snapshot(json)).await;
            }
            Err(err) => {
                let _ = tx
                    .send(StreamFeedInput::SecondaryDegraded(format!(
                        "Invalid L2 snapshot JSON: {err}"
                    )))
                    .await;
            }
        }
    });
}

fn spawn_binance_market_ws_with_endpoint(
    endpoint: String,
    symbol: String,
    generation: u64,
    mut cancel_rx: watch::Receiver<bool>,
    tx: mpsc::Sender<StreamFeedInput>,
    base_backoff: Duration,
) {
    tokio::spawn(async move {
        if endpoint.contains("binance.com") {
            let oi_symbol = symbol.clone();
            let oi_tx = tx.clone();
            let mut oi_cancel = cancel_rx.clone();
            tokio::spawn(async move {
                let client = match reqwest::Client::builder()
                    .timeout(Duration::from_secs(8))
                    .build()
                {
                    Ok(c) => c,
                    Err(_) => return,
                };
                let url = format!("https://fapi.binance.com/fapi/v1/openInterest?symbol={oi_symbol}");
                let mut ticker = interval(Duration::from_secs(15));
                loop {
                    tokio::select! {
                        _ = wait_for_cancel(&mut oi_cancel) => return,
                        _ = ticker.tick() => {
                            if oi_tx.is_closed() {
                                return;
                            }
                            if let Ok(resp) = client.get(&url).send().await {
                                if let Ok(text) = resp.text().await {
                                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                                        if let Some(oi) = val.get("openInterest").and_then(json_as_f64) {
                                            let ts_ms = val.get("time").and_then(json_as_u64).unwrap_or_else(|| epoch_secs() * 1_000);
                                            let synth = serde_json::json!({
                                                "e": "openInterestPoll",
                                                "E": ts_ms,
                                                "openInterest": oi,
                                            }).to_string();
                                            if oi_tx.send(StreamFeedInput::Text(synth)).await.is_err() {
                                                return;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            });
        }
        let mut attempt: u32 = 0;
        let mut had_degraded = false;
        loop {
            if *cancel_rx.borrow() || tx.is_closed() {
                return;
            }
            let connect_fut = timeout(CONNECT_TIMEOUT, connect_async(&endpoint));
            tokio::pin!(connect_fut);

            let ws_opt = tokio::select! {
                res = &mut connect_fut => match res {
                    Ok(Ok((ws, _))) => Some(ws),
                    Ok(Err(err)) => {
                        had_degraded = true;
                        if tx.send(StreamFeedInput::SecondaryDegraded(format!(
                            "Binance aggTrade WS failed: {err}"
                        ))).await.is_err() {
                            return;
                        }
                        None
                    }
                    Err(_) => {
                        had_degraded = true;
                        if tx.send(StreamFeedInput::SecondaryDegraded(
                            "Timed out connecting to Binance aggTrade WS".into()
                        )).await.is_err() {
                            return;
                        }
                        None
                    }
                },
                _ = wait_for_cancel(&mut cancel_rx) => return,
            };

            if let Some(ws_stream) = ws_opt {
                let (mut write, mut read) = ws_stream.split();
                let sub = build_binance_market_subscribe_frame(&symbol, generation);
                if let Err(err) = write.send(Message::Text(sub.into())).await {
                    had_degraded = true;
                    if tx
                        .send(StreamFeedInput::SecondaryDegraded(format!(
                            "Binance aggTrade subscribe failed: {err}"
                        )))
                        .await
                        .is_err()
                    {
                        return;
                    }
                } else {
                    attempt = 0;
                    if had_degraded && tx.send(StreamFeedInput::SecondaryRecovered).await.is_err() {
                        return;
                    }
                    let mut hb = interval(HEARTBEAT_INTERVAL);
                    hb.tick().await;
                    let disconnect_reason: String;

                    loop {
                        tokio::select! {
                            _ = wait_for_cancel(&mut cancel_rx) => {
                                let _ = write.send(Message::Close(None)).await;
                                return;
                            }
                            _ = hb.tick() => {
                                if let Err(err) = write.send(Message::Ping(Default::default())).await {
                                    disconnect_reason = format!(
                                        "Binance aggTrade heartbeat failed: {err}"
                                    );
                                    break;
                                }
                            }
                            maybe_frame = read.next() => {
                                match maybe_frame {
                                    Some(Ok(Message::Text(text))) => {
                                        if tx.send(StreamFeedInput::Text(text.to_string())).await.is_err() {
                                            return;
                                        }
                                    }
                                    Some(Ok(Message::Ping(payload))) => {
                                        let _ = write.send(Message::Pong(payload)).await;
                                    }
                                    Some(Ok(Message::Close(_))) => {
                                        disconnect_reason = "Binance aggTrade WS closed".into();
                                        break;
                                    }
                                    Some(Err(err)) => {
                                        disconnect_reason = format!(
                                            "Binance aggTrade WS error: {err}"
                                        );
                                        break;
                                    }
                                    None => {
                                        disconnect_reason = "Binance aggTrade WS ended".into();
                                        break;
                                    }
                                    Some(Ok(_)) => {}
                                }
                            }
                        }
                    }

                    had_degraded = true;
                    if tx
                        .send(StreamFeedInput::SecondaryDegraded(disconnect_reason))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            }

            attempt = attempt.saturating_add(1);
            let shift = (attempt - 1).min(5);
            let delay = (base_backoff * (1_u32 << shift)).min(Duration::from_secs(30));
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = wait_for_cancel(&mut cancel_rx) => return,
            }
        }
    });
}

fn bounded_backoff(base: Duration, attempts: u32, cap: Duration) -> Duration {
    let shift = attempts.saturating_sub(1).min(5);
    (base * (1_u32 << shift)).min(cap)
}

#[allow(clippy::too_many_arguments)]
async fn run_stream_loop(
    app: AppHandle,
    streams: Arc<Mutex<HashMap<String, ActiveStream>>>,
    key: String,
    generation: u64,
    provider: String,
    symbol: String,
    interval_str: String,
    decode_in_rust: bool,
    endpoint: String,
    cancel_rx: watch::Receiver<bool>,
    on_event: Option<Channel<MarketStreamFrame>>,
) {
    let app_for_alerts = app.clone();
    run_stream_loop_core(
        Some(&app),
        streams,
        key,
        generation,
        provider,
        symbol,
        interval_str,
        decode_in_rust,
        endpoint,
        "wss://fstream.binance.com/market/ws".to_string(),
        None,
        Duration::from_millis(500),
        cancel_rx,
        move |frame| {
            if let Some(alerts) = app_for_alerts.try_state::<crate::alerts::AlertManager>() {
                match frame {
                    MarketStreamFrame::Trade {
                        symbol: ref trade_symbol,
                        price,
                        ts_ms,
                        ..
                    } => {
                        alerts.on_price_tick(Some(&app_for_alerts), trade_symbol, price, ts_ms);
                    }
                    MarketStreamFrame::Bar {
                        symbol: ref bar_symbol,
                        open,
                        high,
                        low,
                        close,
                        time,
                        closed: true,
                        ..
                    } => {
                        alerts.on_closed_bar(
                            Some(&app_for_alerts),
                            bar_symbol,
                            open,
                            high,
                            low,
                            close,
                            time,
                        );
                    }
                    MarketStreamFrame::Status {
                        ref state,
                        ref detail,
                        ..
                    } => {
                        alerts.set_feed_connected(
                            matches!(state.as_str(), "live" | "connected"),
                            detail.as_deref(),
                        );
                    }
                    _ => {}
                }
            }
            if let Some(ch) = on_event.as_ref() {
                let _ = ch.send(frame);
            }
        },
    )
    .await;
}

#[allow(clippy::too_many_arguments)]
async fn run_stream_loop_core<F>(
    app: Option<&AppHandle>,
    streams: Arc<Mutex<HashMap<String, ActiveStream>>>,
    key: String,
    generation: u64,
    provider: String,
    symbol: String,
    interval_str: String,
    decode_in_rust: bool,
    endpoint: String,
    binance_market_endpoint: String,
    snapshot_url_override: Option<String>,
    retry_base_backoff: Duration,
    mut cancel_rx: watch::Receiver<bool>,
    mut on_frame: F,
) where
    F: FnMut(MarketStreamFrame),
{
    ensure_rustls_provider();

    let mut decoder = if decode_in_rust {
        match VenueStreamDecoder::new(&provider, &symbol, &interval_str) {
            Ok(d) => Some(d),
            Err(err) => {
                set_stream_state(app, &streams, &key, generation, "degraded");
                emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(err));
                remove_if_current(app, &streams, &key, generation);
                return;
            }
        }
    } else {
        None
    };

    let connect_fut = timeout(CONNECT_TIMEOUT, connect_async(&endpoint));
    tokio::pin!(connect_fut);

    let ws_stream = tokio::select! {
        res = &mut connect_fut => match res {
            Ok(Ok((ws, _))) => ws,
            Ok(Err(err)) => {
                let reason = format!("WebSocket connection failed: {err}");
                set_stream_state(app, &streams, &key, generation, "degraded");
                emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
                emit_error(&mut on_frame, &provider, &symbol, &reason);
                remove_if_current(app, &streams, &key, generation);
                return;
            }
            Err(_) => {
                let reason = format!("Timed out connecting to {endpoint}");
                set_stream_state(app, &streams, &key, generation, "degraded");
                emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
                emit_error(&mut on_frame, &provider, &symbol, &reason);
                remove_if_current(app, &streams, &key, generation);
                return;
            }
        },
        _ = wait_for_cancel(&mut cancel_rx) => {
            emit_status(app, &mut on_frame, &provider, &symbol, "disconnected", Some("Stream stopped".into()));
            remove_if_current(app, &streams, &key, generation);
            return;
        }
    };

    let (mut write, mut read) = ws_stream.split();

    let subscribe_frames = match build_subscribe_frames(&provider, &symbol, epoch_secs(), generation) {
        Ok(frames) => frames,
        Err(err) => {
            set_stream_state(app, &streams, &key, generation, "degraded");
            emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(err.clone()));
            emit_error(&mut on_frame, &provider, &symbol, &err);
            remove_if_current(app, &streams, &key, generation);
            return;
        }
    };

    for frame in subscribe_frames {
        if let Err(err) = write.send(Message::Text(frame.into())).await {
            let reason = format!("Failed to send subscription: {err}");
            set_stream_state(app, &streams, &key, generation, "degraded");
            emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
            emit_error(&mut on_frame, &provider, &symbol, &reason);
            remove_if_current(app, &streams, &key, generation);
            return;
        }
    }

    set_stream_state(app, &streams, &key, generation, "connected");
    emit_status(app, &mut on_frame, &provider, &symbol, "connected", None);

    let snapshot_url = snapshot_url_override
        .or_else(|| snapshot_url_for_provider(&provider, &symbol));
    let snapshot_in_flight = Arc::new(AtomicBool::new(false));
    let mut snapshot_retry_attempts: u32 = 0;
    let mut snapshot_retry_deadline: Option<tokio::time::Instant> = None;

    let mut ws_resubscribe_attempts: u32 = 0;
    let mut ws_resubscribe_deadline: Option<tokio::time::Instant> = None;
    let mut last_ws_resubscribe_at: Option<tokio::time::Instant> = None;

    let mut secondary_ws_degraded = false;
    let mut book_degraded = false;

    let (feed_tx, mut feed_rx) = mpsc::channel::<StreamFeedInput>(256);
    if decode_in_rust {
        if provider == "binance" {
            spawn_binance_market_ws_with_endpoint(
                binance_market_endpoint,
                symbol.clone(),
                generation,
                cancel_rx.clone(),
                feed_tx.clone(),
                retry_base_backoff,
            );
        }
        if matches!(provider.as_str(), "binance" | "gateio") {
            if let Some(url) = snapshot_url.clone() {
                if !snapshot_in_flight.swap(true, Ordering::AcqRel) {
                    spawn_l2_snapshot_fetch_with_url(
                        url,
                        Arc::clone(&snapshot_in_flight),
                        feed_tx.clone(),
                    );
                }
            }
        }
    }

    let mut heartbeat = interval(HEARTBEAT_INTERVAL);
    heartbeat.tick().await;

    loop {
        tokio::select! {
            _ = wait_for_cancel(&mut cancel_rx) => {
                let _ = write.send(Message::Close(None)).await;
                emit_status(app, &mut on_frame, &provider, &symbol, "disconnected", Some("Stream stopped".into()));
                break;
            }
            _ = heartbeat.tick() => {
                if let Some(ping) = heartbeat_message(&provider, epoch_secs()) {
                    if let Err(err) = write.send(ping).await {
                        let reason = format!("Heartbeat failed: {err}");
                        set_stream_state(app, &streams, &key, generation, "degraded");
                        emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
                        emit_error(&mut on_frame, &provider, &symbol, &reason);
                        break;
                    }
                }
            }
            _ = async {
                if let Some(deadline) = snapshot_retry_deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                snapshot_retry_deadline = None;
                if let Some(dec) = decoder.as_ref() {
                    if dec.needs_rest_snapshot() {
                        if let Some(url) = snapshot_url.clone() {
                            if !snapshot_in_flight.swap(true, Ordering::AcqRel) {
                                spawn_l2_snapshot_fetch_with_url(
                                    url,
                                    Arc::clone(&snapshot_in_flight),
                                    feed_tx.clone(),
                                );
                            }
                        }
                    }
                }
            }
            _ = async {
                if let Some(deadline) = ws_resubscribe_deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                ws_resubscribe_deadline = None;
                if let Some(dec) = decoder.as_mut() {
                    if dec.needs_ws_resubscribe() {
                        if let Ok(resub_frames) = build_subscribe_frames(&provider, &symbol, epoch_secs(), generation) {
                            let mut send_err = None;
                            for frame in resub_frames {
                                if let Err(err) = write.send(Message::Text(frame.into())).await {
                                    send_err = Some(err);
                                    break;
                                }
                            }
                            if let Some(err) = send_err {
                                let reason = format!("Failed to resend subscription: {err}");
                                set_stream_state(app, &streams, &key, generation, "degraded");
                                emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
                                emit_error(&mut on_frame, &provider, &symbol, &reason);
                                break;
                            }
                            dec.clear_ws_resubscribe();
                            last_ws_resubscribe_at = Some(tokio::time::Instant::now());
                            ws_resubscribe_attempts = ws_resubscribe_attempts.saturating_add(1);
                        }
                    }
                }
            }
            Some(input) = feed_rx.recv() => {
                if let Some(dec) = decoder.as_mut() {
                    match input {
                        StreamFeedInput::Text(raw) => {
                            if let Ok(frames) = dec.decode_text(&raw) {
                                for frame in frames {
                                    on_frame(frame);
                                }
                            }
                        }
                        StreamFeedInput::Snapshot(json) => {
                            let res = match provider.as_str() {
                                "binance" => dec.apply_binance_snapshot(&json),
                                "gateio" => dec.apply_gate_snapshot(&json),
                                _ => Ok(Vec::new()),
                            };
                            match res {
                                Ok(frames) => {
                                    for frame in frames {
                                        on_frame(frame);
                                    }
                                    if dec.needs_rest_snapshot() {
                                        book_degraded = true;
                                        set_stream_state(app, &streams, &key, generation, "degraded");
                                        if !snapshot_in_flight.load(Ordering::Acquire) && snapshot_retry_deadline.is_none() {
                                            snapshot_retry_attempts = snapshot_retry_attempts.saturating_add(1);
                                            let delay = bounded_backoff(retry_base_backoff, snapshot_retry_attempts, Duration::from_secs(15));
                                            snapshot_retry_deadline = Some(tokio::time::Instant::now() + delay);
                                        }
                                    } else {
                                        let was_degraded = book_degraded;
                                        book_degraded = false;
                                        snapshot_retry_attempts = 0;
                                        snapshot_retry_deadline = None;
                                        if was_degraded && !secondary_ws_degraded {
                                            set_stream_state(app, &streams, &key, generation, "connected");
                                            emit_status(app, &mut on_frame, &provider, &symbol, "connected", None);
                                        }
                                    }
                                }
                                Err(err) => {
                                    book_degraded = true;
                                    set_stream_state(app, &streams, &key, generation, "degraded");
                                    emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(err));
                                    if dec.needs_rest_snapshot() && !snapshot_in_flight.load(Ordering::Acquire) && snapshot_retry_deadline.is_none() {
                                        snapshot_retry_attempts = snapshot_retry_attempts.saturating_add(1);
                                        let delay = bounded_backoff(retry_base_backoff, snapshot_retry_attempts, Duration::from_secs(15));
                                        snapshot_retry_deadline = Some(tokio::time::Instant::now() + delay);
                                    }
                                }
                            }
                        }
                        StreamFeedInput::SecondaryDegraded(detail) => {
                            if detail.contains("aggTrade") {
                                secondary_ws_degraded = true;
                            } else if detail.contains("L2 snapshot") {
                                book_degraded = true;
                            }
                            set_stream_state(app, &streams, &key, generation, "degraded");
                            emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(detail));
                            if dec.needs_rest_snapshot()
                                && !snapshot_in_flight.load(Ordering::Acquire)
                                && snapshot_retry_deadline.is_none()
                            {
                                snapshot_retry_attempts = snapshot_retry_attempts.saturating_add(1);
                                let delay = bounded_backoff(retry_base_backoff, snapshot_retry_attempts, Duration::from_secs(15));
                                snapshot_retry_deadline = Some(tokio::time::Instant::now() + delay);
                            }
                        }
                        StreamFeedInput::SecondaryRecovered => {
                            secondary_ws_degraded = false;
                            if !book_degraded && !dec.needs_rest_snapshot() {
                                set_stream_state(app, &streams, &key, generation, "connected");
                                emit_status(app, &mut on_frame, &provider, &symbol, "connected", None);
                            }
                        }
                    }
                }
            }
            maybe_frame = read.next() => {
                match maybe_frame {
                    Some(Ok(Message::Text(text))) => {
                        let raw = text.to_string();
                        if raw == "ping" {
                            let _ = write.send(Message::Text("pong".into())).await;
                            continue;
                        }
                        if raw == "pong" {
                            continue;
                        }
                        if let Some(dec) = decoder.as_mut() {
                            match dec.decode_text(&raw) {
                                Ok(frames) => {
                                    let has_book_recovery = frames.iter().any(|f| matches!(f, MarketStreamFrame::Book { .. }));
                                    let needs_resync = dec.needs_rest_snapshot()
                                        && frames.iter().any(|f| matches!(
                                            f,
                                            MarketStreamFrame::Status { state, .. } if state == "degraded"
                                        ));
                                    let needs_resub = dec.needs_ws_resubscribe();
                                    for frame in frames {
                                        on_frame(frame);
                                    }
                                    if has_book_recovery && !dec.needs_rest_snapshot() && !dec.needs_ws_resubscribe() {
                                        let was_degraded = book_degraded;
                                        book_degraded = false;
                                        ws_resubscribe_attempts = 0;
                                        ws_resubscribe_deadline = None;
                                        last_ws_resubscribe_at = None;
                                        if was_degraded && !secondary_ws_degraded {
                                            set_stream_state(app, &streams, &key, generation, "connected");
                                            emit_status(app, &mut on_frame, &provider, &symbol, "connected", None);
                                        }
                                    }
                                    if needs_resync {
                                        book_degraded = true;
                                        set_stream_state(app, &streams, &key, generation, "degraded");
                                        snapshot_retry_deadline = None;
                                        if let Some(url) = snapshot_url.clone() {
                                            if !snapshot_in_flight.swap(true, Ordering::AcqRel) {
                                                spawn_l2_snapshot_fetch_with_url(
                                                    url,
                                                    Arc::clone(&snapshot_in_flight),
                                                    feed_tx.clone(),
                                                );
                                            }
                                        }
                                    }
                                    if needs_resub {
                                        book_degraded = true;
                                        set_stream_state(app, &streams, &key, generation, "degraded");
                                        let now = tokio::time::Instant::now();
                                        let cooldown = if ws_resubscribe_attempts == 0 {
                                            Duration::ZERO
                                        } else {
                                            bounded_backoff(retry_base_backoff, ws_resubscribe_attempts, Duration::from_secs(15))
                                        };
                                        let can_send_now = last_ws_resubscribe_at
                                            .is_none_or(|last| now.duration_since(last) >= cooldown);
                                        if can_send_now {
                                            if let Ok(resub_frames) = build_subscribe_frames(&provider, &symbol, epoch_secs(), generation) {
                                                let mut send_err = None;
                                                for frame in resub_frames {
                                                    if let Err(err) = write.send(Message::Text(frame.into())).await {
                                                        send_err = Some(err);
                                                        break;
                                                    }
                                                }
                                                if let Some(err) = send_err {
                                                    let reason = format!("Failed to resend subscription: {err}");
                                                    set_stream_state(app, &streams, &key, generation, "degraded");
                                                    emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
                                                    emit_error(&mut on_frame, &provider, &symbol, &reason);
                                                    break;
                                                }
                                                dec.clear_ws_resubscribe();
                                                last_ws_resubscribe_at = Some(now);
                                                ws_resubscribe_attempts = ws_resubscribe_attempts.saturating_add(1);
                                            }
                                        } else if ws_resubscribe_deadline.is_none() {
                                            let last = last_ws_resubscribe_at.unwrap_or(now);
                                            ws_resubscribe_deadline = Some(last + cooldown);
                                        }
                                    }
                                }
                                Err(err) => {
                                    emit_error(&mut on_frame, &provider, &symbol, &err);
                                }
                            }
                        } else {
                            on_frame(encode_raw_frame(&provider, &symbol, raw));
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = write.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Close(frame))) => {
                        let reason = frame
                            .map(|f| f.reason.to_string())
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| "WebSocket closed by exchange".to_string());
                        emit_status(app, &mut on_frame, &provider, &symbol, "disconnected", Some(reason));
                        break;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(err)) => {
                        let reason = format!("WebSocket read error: {err}");
                        set_stream_state(app, &streams, &key, generation, "degraded");
                        emit_status(app, &mut on_frame, &provider, &symbol, "degraded", Some(reason.clone()));
                        emit_error(&mut on_frame, &provider, &symbol, &reason);
                        break;
                    }
                    None => {
                        emit_status(app, &mut on_frame, &provider, &symbol, "disconnected", Some("WebSocket stream ended".into()));
                        break;
                    }
                }
            }
        }
    }

    remove_if_current(app, &streams, &key, generation);
}

async fn wait_for_cancel(cancel_rx: &mut watch::Receiver<bool>) {
    if *cancel_rx.borrow() {
        return;
    }
    while cancel_rx.changed().await.is_ok() {
        if *cancel_rx.borrow() {
            return;
        }
    }
}

fn remove_if_current(
    app: Option<&AppHandle>,
    streams: &Arc<Mutex<HashMap<String, ActiveStream>>>,
    key: &str,
    generation: u64,
) {
    let text = {
        let Ok(mut guard) = streams.lock() else {
            return;
        };
        if guard.get(key).is_some_and(|entry| entry.generation == generation) {
            guard.remove(key);
        }
        let (active, connected, degraded) = summarize_stream_counts(&guard);
        crate::tray::format_market_status(active, connected, degraded)
    };
    if let Some(app_handle) = app {
        crate::tray::update_market_status(app_handle, &text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zt_adapters::PublicProvider;

    #[test]
    fn normalizes_symbols_for_all_desktop_venues() {
        assert_eq!(normalize_provider_symbol("binance", "btc_usdt").unwrap(), "BTCUSDT");
        assert_eq!(normalize_provider_symbol("binance", "BTC-USDT-SWAP").unwrap(), "BTCUSDT");
        assert_eq!(normalize_provider_symbol("bybit", "ETHUSDT").unwrap(), "ETHUSDT");
        assert_eq!(normalize_provider_symbol("gate", "btcusdt").unwrap(), "BTC_USDT");
        assert_eq!(normalize_provider_symbol("gateio", "SOL-USDT").unwrap(), "SOL_USDT");
        assert_eq!(normalize_provider_symbol("okx", "btcusdt").unwrap(), "BTC-USDT-SWAP");
        assert_eq!(normalize_provider_symbol("okx", "btc-usdt-swap").unwrap(), "BTC-USDT-SWAP");
        assert!(normalize_provider_symbol("coinbase", "BTC-USD").is_err());
        assert!(normalize_provider_symbol("binance", "   ").is_err());
    }

    #[test]
    fn resolves_expected_endpoints_and_adapters() {
        assert_eq!(
            provider_endpoint("binance").unwrap(),
            "wss://fstream.binance.com/public/ws"
        );
        assert_eq!(
            provider_endpoint("gate").unwrap(),
            "wss://fx-ws.gateio.ws/v4/ws/usdt"
        );
        assert_eq!(
            provider_endpoint("bybit").unwrap(),
            "wss://stream.bybit.com/v5/public/linear"
        );
        assert_eq!(
            provider_endpoint("okx").unwrap(),
            "wss://ws.okx.com/ws/v5/public"
        );
        assert_eq!(
            canonical_public_provider("gate"),
            Some(PublicProvider::GateFutures)
        );
        assert_eq!(
            canonical_public_provider("bybit"),
            Some(PublicProvider::BybitLinear)
        );
        assert_eq!(
            canonical_public_provider("okx"),
            Some(PublicProvider::OkxSwap)
        );
        assert_eq!(canonical_public_provider("binance"), None);
    }

    #[test]
    fn builds_subscribe_and_heartbeat_frames() {
        let binance_frames = build_subscribe_frames("binance", "BTCUSDT", 100, 7).unwrap();
        assert_eq!(binance_frames.len(), 1);
        let b_json: serde_json::Value = serde_json::from_str(&binance_frames[0]).unwrap();
        assert_eq!(b_json["method"], "SUBSCRIBE");
        assert_eq!(b_json["params"][0], "btcusdt@bookTicker");
        assert_eq!(b_json["params"][1], "btcusdt@depth@100ms");

        let market_sub = build_binance_market_subscribe_frame("BTCUSDT", 7);
        let bm_json: serde_json::Value = serde_json::from_str(&market_sub).unwrap();
        assert_eq!(bm_json["params"][0], "btcusdt@aggTrade");

        let gate_frames = build_subscribe_frames("gateio", "BTC_USDT", 100, 7).unwrap();
        assert_eq!(gate_frames.len(), 4);
        let g0: serde_json::Value = serde_json::from_str(&gate_frames[0]).unwrap();
        assert_eq!(g0["channel"], "futures.trades");
        assert_eq!(g0["event"], "subscribe");
        assert_eq!(g0["payload"][0], "BTC_USDT");

        let bybit_frames = build_subscribe_frames("bybit", "BTCUSDT", 100, 7).unwrap();
        assert_eq!(bybit_frames.len(), 1);
        let by_json: serde_json::Value = serde_json::from_str(&bybit_frames[0]).unwrap();
        assert_eq!(by_json["op"], "subscribe");
        assert_eq!(by_json["args"][0], "publicTrade.BTCUSDT");
        assert_eq!(by_json["args"][2], "orderbook.50.BTCUSDT");

        let okx_frames = build_subscribe_frames("okx", "BTC-USDT-SWAP", 100, 7).unwrap();
        assert_eq!(okx_frames.len(), 1);
        let o_json: serde_json::Value = serde_json::from_str(&okx_frames[0]).unwrap();
        assert_eq!(o_json["op"], "subscribe");
        assert_eq!(o_json["args"][0]["channel"], "trades");
        assert_eq!(o_json["args"][0]["instId"], "BTC-USDT-SWAP");

        assert!(matches!(
            heartbeat_message("okx", 100),
            Some(Message::Text(ref s)) if s.as_str() == "ping"
        ));
        assert!(matches!(
            heartbeat_message("bybit", 100),
            Some(Message::Text(ref s)) if s.as_str() == r#"{"op":"ping"}"#
        ));
    }

    #[test]
    fn serializes_contract_frames_with_kind_tag() {
        let status_json = serde_json::to_value(MarketStreamFrame::Status {
            venue: "bybit".into(),
            symbol: "BTCUSDT".into(),
            state: "connected".into(),
            detail: None,
        })
        .unwrap();
        assert_eq!(status_json["kind"], "status");
        assert_eq!(status_json["state"], "connected");
        assert!(status_json.get("detail").is_none());

        let trade_json = serde_json::to_value(MarketStreamFrame::Trade {
            venue: "binance".into(),
            symbol: "BTCUSDT".into(),
            price: 60_000.0,
            qty: 0.5,
            is_buyer_maker: true,
            ts_ms: 1_700_000_000_000,
        })
        .unwrap();
        assert_eq!(trade_json["kind"], "trade");
        assert_eq!(trade_json["isBuyerMaker"], true);
        assert_eq!(trade_json["tsMs"], 1_700_000_000_000_u64);

        let bar_json = serde_json::to_value(MarketStreamFrame::Bar {
            venue: "binance".into(),
            symbol: "BTCUSDT".into(),
            interval: "1m".into(),
            time: 60_000,
            open: 100.0,
            high: 105.0,
            low: 99.0,
            close: 102.0,
            volume: 10.0,
            closed: true,
        })
        .unwrap();
        assert_eq!(bar_json["kind"], "bar");
        assert_eq!(bar_json["closed"], true);
    }

    #[test]
    fn parses_intervals_and_rejects_invalid() {
        assert_eq!(parse_interval_ns("1m").unwrap(), 60_000_000_000);
        assert_eq!(parse_interval_ns("5m").unwrap(), 300_000_000_000);
        assert_eq!(parse_interval_ns("15m").unwrap(), 900_000_000_000);
        assert_eq!(parse_interval_ns("1h").unwrap(), 3_600_000_000_000);
        assert_eq!(parse_interval_ns("4h").unwrap(), 14_400_000_000_000);
        assert_eq!(parse_interval_ns("1d").unwrap(), 86_400_000_000_000);
        assert_eq!(parse_interval_ns("1w").unwrap(), 604_800_000_000_000);
        assert!(parse_interval_ns("").is_err());
        assert!(parse_interval_ns("0m").is_err());
        assert!(parse_interval_ns("bad").is_err());
    }

    #[test]
    fn bounded_l2_book_evicts_furthest_levels_and_rejects_crossed() {
        let mut book = LocalL2Book::new(100);
        for i in 1..=150 {
            book.apply_bid(i as f64, 1.0);
            book.apply_ask(1000.0 + i as f64, 1.0);
        }
        let (bids, asks) = book.snapshot();
        assert_eq!(bids.len(), 100);
        assert_eq!(asks.len(), 100);
        assert_eq!(bids[0][0], 150.0);
        assert_eq!(bids[99][0], 51.0);
        assert_eq!(asks[0][0], 1001.0);
        assert_eq!(asks[99][0], 1100.0);
        assert!(!book.is_crossed());

        book.apply_bid(1005.0, 2.0);
        assert!(book.is_crossed());
    }

    #[test]
    fn decodes_binance_agg_trade_and_bars() {
        let mut dec = VenueStreamDecoder::new("binance", "BTCUSDT", "1m").unwrap();
        let f1 = r#"{"e":"aggTrade","E":60010,"s":"BTCUSDT","a":1,"p":"50000.50","q":"0.25","T":60000,"m":false}"#;
        let out1 = dec.decode_text(f1).unwrap();
        assert!(matches!(
            &out1[0],
            MarketStreamFrame::Trade { price, qty, is_buyer_maker: false, ts_ms: 60_000, .. }
            if (*price - 50000.50).abs() < 1e-8 && (*qty - 0.25).abs() < 1e-8
        ));
        assert!(matches!(
            &out1[1],
            MarketStreamFrame::Bar { time: 60_000, close, closed: false, .. }
            if (*close - 50000.50).abs() < 1e-8
        ));

        let f2 = r#"{"e":"aggTrade","E":120510,"s":"BTCUSDT","a":2,"p":"50100.00","q":"0.50","T":120500,"m":true}"#;
        let out2 = dec.decode_text(f2).unwrap();
        assert!(out2.iter().any(|f| matches!(
            f,
            MarketStreamFrame::Bar { time: 60_000, closed: true, .. }
        )));
        assert!(out2.iter().any(|f| matches!(
            f,
            MarketStreamFrame::Bar { time: 120_000, closed: false, .. }
        )));
    }

    #[test]
    fn bridges_binance_rest_snapshot_with_pending_deltas() {
        let mut dec = VenueStreamDecoder::new("binance", "BTCUSDT", "1m").unwrap();
        let delta1 = r#"{"e":"depthUpdate","E":1000,"U":98,"u":101,"pu":97,"b":[["50000","2"]],"a":[["50010","3"]]}"#;
        assert!(dec.decode_text(delta1).unwrap().is_empty());

        let snap = serde_json::json!({
            "lastUpdateId": 100,
            "bids": [["49990", "1"]],
            "asks": [["50010", "1"]]
        });
        let frames = dec.apply_binance_snapshot(&snap).unwrap();
        assert!(matches!(
            &frames[0],
            MarketStreamFrame::Book { bids, asks, .. }
            if bids[0] == [50000.0, 2.0] && asks[0] == [50010.0, 3.0]
        ));

        let delta2 = r#"{"e":"depthUpdate","E":1100,"U":102,"u":102,"pu":101,"b":[["50005","1.5"]],"a":[]}"#;
        let out2 = dec.decode_text(delta2).unwrap();
        assert!(matches!(
            &out2[0],
            MarketStreamFrame::Book { bids, .. } if bids[0] == [50005.0, 1.5]
        ));
    }

    #[test]
    fn decodes_gate_signed_trades_and_full_book() {
        let mut dec = VenueStreamDecoder::new("gateio", "BTC_USDT", "1m").unwrap();
        let ack = r#"{"time":1700000000,"channel":"futures.trades","event":"subscribe","result":{"status":"success"}}"#;
        assert!(dec.decode_text(ack).unwrap().is_empty());

        let tr = r#"{"channel":"futures.trades","event":"update","result":[{"contract":"BTC_USDT","id":10,"create_time_ms":1700000001000,"price":"60000.5","size":-3}]}"#;
        let out = dec.decode_text(tr).unwrap();
        assert!(matches!(
            &out[0],
            MarketStreamFrame::Trade { price, qty, is_buyer_maker: true, .. }
            if (*price - 60000.5).abs() < 1e-8 && (*qty - 3.0).abs() < 1e-8
        ));

        let bk = r#"{"channel":"futures.order_book_update","event":"update","result":{"s":"BTC_USDT","t":1700000002000,"U":100,"u":105,"full":true,"b":[{"p":"59999","s":2},{"p":"60000","s":1}],"a":[{"p":"60001","s":3},{"p":"60002","s":4}]}}"#;
        let out_bk = dec.decode_text(bk).unwrap();
        assert!(matches!(
            &out_bk[0],
            MarketStreamFrame::Book { bids, asks, .. }
            if bids[0][0] == 60000.0 && bids[1][0] == 59999.0 && asks[0][0] == 60001.0
        ));
    }

    #[test]
    fn decodes_bybit_trade_dedup_and_book_snapshot_delta() {
        let mut dec = VenueStreamDecoder::new("bybit", "BTCUSDT", "1m").unwrap();
        let tr = r#"{"topic":"publicTrade.BTCUSDT","ts":1700000000100,"type":"snapshot","data":[{"s":"BTCUSDT","i":"uuid-1","T":1700000000000,"p":"61000","v":"0.2","S":"Buy"},{"s":"BTCUSDT","i":"uuid-1","T":1700000000000,"p":"61000","v":"0.2","S":"Buy"}]}"#;
        let out = dec.decode_text(tr).unwrap();
        let trade_count = out
            .iter()
            .filter(|f| matches!(f, MarketStreamFrame::Trade { .. }))
            .count();
        assert_eq!(trade_count, 1);

        let snap = r#"{"topic":"orderbook.50.BTCUSDT","ts":1700000001000,"type":"snapshot","data":{"s":"BTCUSDT","u":10,"b":[["60990","1"],["60980","2"]],"a":[["61010","1.5"]]}}"#;
        let out_snap = dec.decode_text(snap).unwrap();
        assert!(matches!(&out_snap[0], MarketStreamFrame::Book { bids, .. } if bids.len() == 2));

        let delta = r#"{"topic":"orderbook.50.BTCUSDT","ts":1700000001200,"type":"delta","data":{"s":"BTCUSDT","u":11,"b":[["60980","0"],["60995","3"]],"a":[["61010","2.5"]]}}"#;
        let out_delta = dec.decode_text(delta).unwrap();
        assert!(matches!(
            &out_delta[0],
            MarketStreamFrame::Book { bids, asks, .. }
            if bids.len() == 2 && bids[0] == [60995.0, 3.0] && asks[0] == [61010.0, 2.5]
        ));
    }

    #[test]
    fn decodes_okx_trades_and_books_snapshot_update() {
        let mut dec = VenueStreamDecoder::new("okx", "BTC-USDT-SWAP", "1m").unwrap();
        let tr = r#"{"arg":{"channel":"trades","instId":"BTC-USDT-SWAP"},"data":[{"instId":"BTC-USDT-SWAP","tradeId":"101","px":"62000","sz":"4","side":"sell","ts":"1700000000000"}]}"#;
        let out = dec.decode_text(tr).unwrap();
        assert!(matches!(
            &out[0],
            MarketStreamFrame::Trade { is_buyer_maker: true, qty, .. } if (*qty - 4.0).abs() < 1e-8
        ));

        let snap = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"snapshot","data":[{"bids":[["61990","5","0","1"]],"asks":[["62010","6","0","1"]],"ts":"1700000001000","seqId":500}]}"#;
        assert!(matches!(
            &dec.decode_text(snap).unwrap()[0],
            MarketStreamFrame::Book { .. }
        ));

        let upd = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"update","data":[{"bids":[["61995","2","0","1"]],"asks":[],"ts":"1700000001100","seqId":501,"prevSeqId":500}]}"#;
        assert!(matches!(
            &dec.decode_text(upd).unwrap()[0],
            MarketStreamFrame::Book { bids, .. } if bids[0] == [61995.0, 2.0]
        ));

        let gap = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"update","data":[{"bids":[["61996","1","0","1"]],"asks":[],"ts":"1700000001200","seqId":505,"prevSeqId":503}]}"#;
        let gap_out = dec.decode_text(gap).unwrap();
        assert!(matches!(
            &gap_out[0],
            MarketStreamFrame::Status { state, .. } if state == "degraded"
        ));
    }

    #[test]
    fn decode_in_rust_false_emits_raw_frame() {
        let frame = encode_raw_frame("binance", "BTCUSDT", "{\"e\":\"aggTrade\"}".into());
        assert_eq!(
            frame,
            MarketStreamFrame::Raw {
                venue: "binance".into(),
                symbol: "BTCUSDT".into(),
                payload: "{\"e\":\"aggTrade\"}".into(),
            }
        );
    }

    #[test]
    fn bridges_gate_rest_snapshot_and_resets_crossed_book() {
        let mut dec = VenueStreamDecoder::new("gateio", "BTC_USDT", "1m").unwrap();
        let delta = r#"{"channel":"futures.order_book_update","event":"update","result":{"s":"BTC_USDT","t":1700000001000,"U":101,"u":102,"b":[{"p":"60000","s":2}],"a":[{"p":"60010","s":3}]}}"#;
        assert!(dec.decode_text(delta).unwrap().is_empty());

        let snap = serde_json::json!({
            "id": 100,
            "update": 1700000000.0,
            "bids": [{"p": "59990", "s": 1}],
            "asks": [{"p": "60010", "s": 1}]
        });
        let frames = dec.apply_gate_snapshot(&snap).unwrap();
        assert!(matches!(
            &frames[0],
            MarketStreamFrame::Book { bids, asks, .. }
            if bids[0] == [60000.0, 2.0] && asks[0] == [60010.0, 3.0]
        ));

        let crossed = r#"{"channel":"futures.order_book_update","event":"update","result":{"s":"BTC_USDT","t":1700000002000,"U":103,"u":103,"b":[{"p":"60020","s":1}],"a":[]}}"#;
        let out = dec.decode_text(crossed).unwrap();
        assert!(matches!(
            &out[0],
            MarketStreamFrame::Status { state, .. } if state == "degraded"
        ));
        assert!(dec.needs_rest_snapshot());
    }

    #[test]
    fn handles_u64_max_sequence_without_overflow_panic() {
        let mut b_dec = VenueStreamDecoder::new("binance", "BTCUSDT", "1m").unwrap();
        let d1 = format!(
            r#"{{"e":"depthUpdate","E":1000,"U":{},"u":{},"b":[["50000","1"]],"a":[]}}"#,
            u64::MAX,
            u64::MAX
        );
        let d2 = format!(
            r#"{{"e":"depthUpdate","E":1001,"U":{},"u":{},"b":[["50001","1"]],"a":[]}}"#,
            u64::MAX,
            u64::MAX
        );
        assert!(b_dec.decode_text(&d1).unwrap().is_empty());
        assert!(b_dec.decode_text(&d2).unwrap().is_empty());
        let b_snap = serde_json::json!({
            "lastUpdateId": u64::MAX,
            "bids": [["49990", "1"]],
            "asks": [["50010", "1"]]
        });
        let b_frames = b_dec.apply_binance_snapshot(&b_snap).unwrap();
        assert!(matches!(&b_frames[0], MarketStreamFrame::Book { .. }));

        let d3 = format!(
            r#"{{"e":"depthUpdate","E":1002,"U":{},"u":{},"b":[["50002","1"]],"a":[]}}"#,
            u64::MAX,
            u64::MAX
        );
        assert!(b_dec.decode_text(&d3).is_ok());

        let mut g_dec = VenueStreamDecoder::new("gateio", "BTC_USDT", "1m").unwrap();
        let gd = format!(
            r#"{{"channel":"futures.order_book_update","event":"update","result":{{"s":"BTC_USDT","t":1000,"U":{},"u":{},"b":[{{"p":"50000","s":1}}],"a":[]}}}}"#,
            u64::MAX,
            u64::MAX
        );
        assert!(g_dec.decode_text(&gd).unwrap().is_empty());
        let g_snap = serde_json::json!({
            "id": u64::MAX - 1,
            "update": 1000.0,
            "bids": [{"p": "49990", "s": 1}],
            "asks": [{"p": "50010", "s": 1}]
        });
        assert!(g_dec.apply_gate_snapshot(&g_snap).is_ok());
    }

    #[test]
    fn apply_binance_snapshot_requires_pu_none_on_fallback_bridge() {
        let mut dec = VenueStreamDecoder::new("binance", "BTCUSDT", "1m").unwrap();
        let d1 = r#"{"e":"depthUpdate","E":1000,"U":98,"u":100,"b":[["50000","2"]],"a":[["50010","3"]]}"#;
        // Mismatched pu=999 when previous bridged u_last=100 must NOT apply via fallback!
        let d_bad = r#"{"e":"depthUpdate","E":1001,"U":100,"u":101,"pu":999,"b":[["50005","9"]],"a":[]}"#;
        assert!(dec.decode_text(d1).unwrap().is_empty());
        assert!(dec.decode_text(d_bad).unwrap().is_empty());

        let snap = serde_json::json!({
            "lastUpdateId": 100,
            "bids": [["49990", "1"]],
            "asks": [["50010", "1"]]
        });
        let frames = dec.apply_binance_snapshot(&snap).unwrap();
        assert!(matches!(
            &frames[0],
            MarketStreamFrame::Book { bids, .. } if bids[0] == [50000.0, 2.0]
        ));
    }

    #[test]
    fn emits_bars_for_sub_5e9_prices_and_large_volumes_without_saturation() {
        let mut dec = VenueStreamDecoder::new("binance", "SHIBUSDT", "1m").unwrap();
        let tiny = r#"{"e":"aggTrade","E":60010,"s":"SHIBUSDT","a":1,"p":"0.000000004","q":"1000000","T":60000,"m":false}"#;
        let out_tiny = dec.decode_text(tiny).unwrap();
        assert!(
            out_tiny.iter().any(|f| matches!(
                f,
                MarketStreamFrame::Bar { time: 60_000, open, close, volume, closed: false, .. }
                if (*open - 4e-9).abs() < 1e-18 && (*close - 4e-9).abs() < 1e-18 && (*volume - 1_000_000.0).abs() < 1e-6
            )),
            "expected Bar frame for sub-5e-9 price, got: {out_tiny:?}"
        );

        let large = r#"{"e":"aggTrade","E":120010,"s":"SHIBUSDT","a":2,"p":"0.00001","q":"200000000000","T":120000,"m":true}"#;
        let out_large = dec.decode_text(large).unwrap();
        assert!(
            out_large.iter().any(|f| matches!(
                f,
                MarketStreamFrame::Bar { time: 120_000, volume, closed: false, .. }
                if (*volume - 200_000_000_000.0).abs() < 1.0
            )),
            "expected unsaturated Bar volume 2e11, got: {out_large:?}"
        );

        // Out-of-order trade must not emit a bar or corrupt active bar
        let ooo = r#"{"e":"aggTrade","E":60020,"s":"SHIBUSDT","a":3,"p":"0.000000001","q":"50","T":60010,"m":false}"#;
        let out_ooo = dec.decode_text(ooo).unwrap();
        assert!(!out_ooo.iter().any(|f| matches!(f, MarketStreamFrame::Bar { .. })));
    }

    #[test]
    fn okx_parses_stringified_prev_seq_id_for_gap_detection() {
        let mut dec = VenueStreamDecoder::new("okx", "BTC-USDT-SWAP", "1m").unwrap();
        let snap = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"snapshot","data":[{"bids":[["61990","5","0","1"]],"asks":[["62010","6","0","1"]],"ts":"1700000001000","seqId":500}]}"#;
        assert!(matches!(&dec.decode_text(snap).unwrap()[0], MarketStreamFrame::Book { .. }));

        let str_gap = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"update","data":[{"bids":[["61995","2","0","1"]],"asks":[],"ts":"1700000001100","seqId":1000,"prevSeqId":"999"}]}"#;
        let out = dec.decode_text(str_gap).unwrap();
        assert!(
            matches!(&out[0], MarketStreamFrame::Status { state, .. } if state == "degraded"),
            "expected stringified prevSeqId gap detection, got: {out:?}"
        );
    }

    #[test]
    fn stop_stream_with_symbol_only_stops_only_matching_symbol_streams() {
        let manager = MarketStreamManager::default();
        let (tx1, _rx1) = watch::channel(false);
        let (tx2, _rx2) = watch::channel(false);
        let (tx3, _rx3) = watch::channel(false);
        {
            let mut guard = manager.streams.lock().unwrap();
            guard.insert(
                "binance:BTCUSDT".into(),
                ActiveStream { generation: 1, cancel: tx1, state: "connected".into() },
            );
            guard.insert(
                "okx:BTC-USDT-SWAP".into(),
                ActiveStream { generation: 2, cancel: tx2, state: "connected".into() },
            );
            guard.insert(
                "binance:ETHUSDT".into(),
                ActiveStream { generation: 3, cancel: tx3, state: "connected".into() },
            );
        }

        let stopped = manager.stop_stream(None, Some("BTCUSDT")).unwrap();
        assert_eq!(stopped, 2);
        let guard = manager.streams.lock().unwrap();
        assert!(guard.contains_key("binance:ETHUSDT"));
        assert!(!guard.contains_key("binance:BTCUSDT"));
        assert!(!guard.contains_key("okx:BTC-USDT-SWAP"));
    }

    #[tokio::test]
    async fn okx_and_bybit_resubscribe_and_recover_from_gap_and_crossed_book() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        // 1. Unit decoder flags for Bybit & OKX
        let mut bybit = VenueStreamDecoder::new("bybit", "BTCUSDT", "1m").unwrap();
        let b_snap = r#"{"topic":"orderbook.50.BTCUSDT","ts":1,"type":"snapshot","data":{"u":1,"b":[["60000","1"]],"a":[["60010","1"]]}}"#;
        assert!(matches!(&bybit.decode_text(b_snap).unwrap()[0], MarketStreamFrame::Book { .. }));
        assert!(!bybit.needs_ws_resubscribe());
        let b_cross = r#"{"topic":"orderbook.50.BTCUSDT","ts":2,"type":"delta","data":{"u":2,"b":[["60020","1"]],"a":[]}}"#;
        assert!(matches!(&bybit.decode_text(b_cross).unwrap()[0], MarketStreamFrame::Status { state, .. } if state == "degraded"));
        assert!(bybit.needs_ws_resubscribe());
        assert!(matches!(&bybit.decode_text(b_snap).unwrap()[0], MarketStreamFrame::Book { .. }));
        assert!(!bybit.needs_ws_resubscribe());

        // 2. Full run_stream_loop_core test for OKX gap -> resubscribe -> snapshot recovery
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let ws = accept_async(stream).await.unwrap();
            let (mut write, mut read) = ws.split();

            // Initial subscribe
            let sub1 = read.next().await.unwrap().unwrap();
            assert!(sub1.to_text().unwrap().contains("subscribe"));

            // Send initial snapshot (seqId 500)
            let snap1 = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"snapshot","data":[{"bids":[["61990","5","0","1"]],"asks":[["62010","6","0","1"]],"ts":"1700000001000","seqId":500}]}"#;
            write.send(Message::Text(snap1.into())).await.unwrap();

            // Send gap update (prevSeqId "999" != 500)
            let gap = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"update","data":[{"bids":[["61995","2","0","1"]],"asks":[],"ts":"1700000001100","seqId":1000,"prevSeqId":"999"}]}"#;
            write.send(Message::Text(gap.into())).await.unwrap();

            // Expect resubscribe frame from run_stream_loop_core
            let sub2 = timeout(Duration::from_secs(3), read.next())
                .await
                .expect("expected OKX resubscribe frame")
                .unwrap()
                .unwrap();
            assert!(sub2.to_text().unwrap().contains("subscribe"));

            // Send fresh snapshot (seqId 1001)
            let snap2 = r#"{"arg":{"channel":"books","instId":"BTC-USDT-SWAP"},"action":"snapshot","data":[{"bids":[["62000","3","0","1"]],"asks":[["62010","4","0","1"]],"ts":"1700000001200","seqId":1001}]}"#;
            write.send(Message::Text(snap2.into())).await.unwrap();

            // Wait until client closes
            let _ = read.next().await;
        });

        let streams = Arc::new(Mutex::new(HashMap::new()));
        let (cancel_tx, cancel_rx) = watch::channel(false);
        {
            let mut guard = streams.lock().unwrap();
            guard.insert(
                "okx:BTC-USDT-SWAP".into(),
                ActiveStream {
                    generation: 1,
                    cancel: cancel_tx.clone(),
                    state: "connecting".into(),
                },
            );
        }
        let (frame_tx, mut frame_rx) = mpsc::unbounded_channel();
        let loop_handle = tokio::spawn(run_stream_loop_core(
            None,
            Arc::clone(&streams),
            "okx:BTC-USDT-SWAP".into(),
            1,
            "okx".into(),
            "BTC-USDT-SWAP".into(),
            "1m".into(),
            true,
            format!("ws://{addr}"),
            "ws://127.0.0.1:9".into(),
            None,
            Duration::from_millis(20),
            cancel_rx,
            move |frame| {
                let _ = frame_tx.send(frame);
            },
        ));

        let mut saw_degraded = false;
        let mut saw_recovered_book = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(frame)) = timeout(Duration::from_millis(500), frame_rx.recv()).await {
                match &frame {
                    MarketStreamFrame::Status { state, .. } if state == "degraded" => {
                        saw_degraded = true;
                    }
                    MarketStreamFrame::Book { bids, .. }
                        if saw_degraded && bids.first() == Some(&[62000.0, 3.0]) =>
                    {
                        saw_recovered_book = true;
                        break;
                    }
                    _ => {}
                }
            }
        }
        assert!(saw_degraded);
        assert!(saw_recovered_book);
        let _ = cancel_tx.send(true);
        let _ = loop_handle.await;
        server.abort();
    }

    #[tokio::test]
    async fn snapshot_fetch_emits_secondary_degraded_and_recovers_crossed_snapshot() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        // 1. Direct unit test for spawn_l2_snapshot_fetch_with_url HTTP 503
        let http_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_addr = http_listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = Arc::clone(&hits);
        let http_server = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = http_listener.accept().await else {
                    break;
                };
                let hit = hits_srv.fetch_add(1, Ordering::Relaxed) + 1;
                tokio::spawn(async move {
                    let mut buf = [0_u8; 1024];
                    let _ = sock.read(&mut buf).await;
                    let (status, body) = if hit == 1 {
                        ("503 Service Unavailable", "down".to_string())
                    } else if hit == 2 {
                        // Crossed snapshot!
                        (
                            "200 OK",
                            serde_json::json!({
                                "lastUpdateId": 100,
                                "bids": [["50050", "1"]],
                                "asks": [["50010", "1"]]
                            })
                            .to_string(),
                        )
                    } else {
                        (
                            "200 OK",
                            serde_json::json!({
                                "lastUpdateId": 105,
                                "bids": [["50000", "2"]],
                                "asks": [["50010", "3"]]
                            })
                            .to_string(),
                        )
                    };
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let (tx, mut rx) = mpsc::channel(8);
        let in_flight = Arc::new(AtomicBool::new(true));
        spawn_l2_snapshot_fetch_with_url(
            format!("http://{http_addr}/depth"),
            Arc::clone(&in_flight),
            tx,
        );
        let msg = timeout(Duration::from_secs(2), rx.recv()).await.unwrap().unwrap();
        assert!(matches!(msg, StreamFeedInput::SecondaryDegraded(_)));
        // Wait briefly for Drop guard to clear in_flight
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!in_flight.load(Ordering::Acquire));

        // 2. End-to-end run_stream_loop_core retry across hit 2 (crossed) -> hit 3 (valid)
        let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ws_addr = ws_listener.local_addr().unwrap();
        let ws_server = tokio::spawn(async move {
            let (stream, _) = ws_listener.accept().await.unwrap();
            let ws = accept_async(stream).await.unwrap();
            let (_write, mut read) = ws.split();
            while read.next().await.is_some() {}
        });

        let mkt_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mkt_addr = mkt_listener.local_addr().unwrap();
        let mkt_server = tokio::spawn(async move {
            let (stream, _) = mkt_listener.accept().await.unwrap();
            let ws = accept_async(stream).await.unwrap();
            let (_write, mut read) = ws.split();
            while read.next().await.is_some() {}
        });

        let streams = Arc::new(Mutex::new(HashMap::new()));
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let (frame_tx, mut frame_rx) = mpsc::unbounded_channel();
        let loop_handle = tokio::spawn(run_stream_loop_core(
            None,
            Arc::clone(&streams),
            "binance:BTCUSDT".into(),
            1,
            "binance".into(),
            "BTCUSDT".into(),
            "1m".into(),
            true,
            format!("ws://{ws_addr}"),
            format!("ws://{mkt_addr}"),
            Some(format!("http://{http_addr}/depth")),
            Duration::from_millis(25),
            cancel_rx,
            move |frame| {
                let _ = frame_tx.send(frame);
            },
        ));

        let mut saw_crossed_degraded = false;
        let mut saw_recovered_book = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(frame)) = timeout(Duration::from_millis(500), frame_rx.recv()).await {
                match &frame {
                    MarketStreamFrame::Status { state, detail, .. }
                        if state == "degraded"
                            && detail.as_deref().is_some_and(|d| d.contains("Crossed")) =>
                    {
                        saw_crossed_degraded = true;
                    }
                    MarketStreamFrame::Book { bids, .. }
                        if saw_crossed_degraded && bids.first() == Some(&[50000.0, 2.0]) =>
                    {
                        saw_recovered_book = true;
                        break;
                    }
                    _ => {}
                }
            }
        }
        assert!(saw_crossed_degraded);
        assert!(saw_recovered_book);

        let _ = cancel_tx.send(true);
        let _ = loop_handle.await;
        http_server.abort();
        ws_server.abort();
        mkt_server.abort();
    }

    #[tokio::test]
    async fn binance_market_ws_emits_secondary_degraded_on_disconnect_and_reconnects() {
        use std::sync::atomic::AtomicUsize;
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let conn_num = Arc::new(AtomicUsize::new(0));
        let conn_srv = Arc::clone(&conn_num);

        let server = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let n = conn_srv.fetch_add(1, Ordering::Relaxed) + 1;
                tokio::spawn(async move {
                    let ws = accept_async(stream).await.unwrap();
                    let (mut write, mut read) = ws.split();
                    let _ = read.next().await; // subscribe
                    if n == 1 {
                        let t1 = r#"{"e":"aggTrade","E":60010,"s":"BTCUSDT","a":1,"p":"50000","q":"1","T":60000,"m":false}"#;
                        let _ = write.send(Message::Text(t1.into())).await;
                        let _ = write.send(Message::Close(None)).await;
                    } else {
                        let t2 = r#"{"e":"aggTrade","E":60020,"s":"BTCUSDT","a":2,"p":"50001","q":"1","T":60010,"m":false}"#;
                        let _ = write.send(Message::Text(t2.into())).await;
                        while read.next().await.is_some() {}
                    }
                });
            }
        });

        let (cancel_tx, cancel_rx) = watch::channel(false);
        let (tx, mut rx) = mpsc::channel(16);
        spawn_binance_market_ws_with_endpoint(
            format!("ws://{addr}"),
            "BTCUSDT".into(),
            1,
            cancel_rx,
            tx,
            Duration::from_millis(20),
        );

        let mut saw_text1 = false;
        let mut saw_degraded = false;
        let mut saw_recovered = false;
        let mut saw_text2 = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(item)) = timeout(Duration::from_millis(500), rx.recv()).await {
                match item {
                    StreamFeedInput::Text(s) if s.contains("50000") => saw_text1 = true,
                    StreamFeedInput::SecondaryDegraded(_) => saw_degraded = true,
                    StreamFeedInput::SecondaryRecovered => saw_recovered = true,
                    StreamFeedInput::Text(s) if s.contains("50001") => {
                        saw_text2 = true;
                        break;
                    }
                    _ => {}
                }
            }
        }
        assert!(saw_text1);
        assert!(saw_degraded);
        assert!(saw_recovered);
        assert!(saw_text2);

        let _ = cancel_tx.send(true);
        // Clean cancel must not emit an extra SecondaryDegraded
        tokio::time::sleep(Duration::from_millis(50)).await;
        while let Ok(item) = rx.try_recv() {
            assert!(!matches!(item, StreamFeedInput::SecondaryDegraded(_)));
        }
        server.abort();
    }

    #[test]
    fn decodes_liquidations_and_derivatives_across_venues() {
        let mut bin = VenueStreamDecoder::new("binance", "BTCUSDT", "1m").unwrap();
        let liq = bin.decode_text(r#"{"e":"forceOrder","E":1700000001000,"o":{"s":"BTCUSDT","S":"SELL","ap":"95000.0","z":"2.0","T":1700000001000}}"#).unwrap();
        assert!(matches!(&liq[0], MarketStreamFrame::Liquidation { side, notional_usd, .. } if side == "sell" && (notional_usd - 190_000.0).abs() < 1e-6));
        let mp = bin.decode_text(r#"{"e":"markPriceUpdate","E":1700000002000,"p":"95100.0","i":"95090.0","r":"0.0001","T":1700008000000}"#).unwrap();
        assert!(matches!(&mp[0], MarketStreamFrame::Derivatives { funding_rate: Some(r), .. } if (r - 0.0001).abs() < 1e-9));
        let oi = bin.decode_text(r#"{"e":"openInterestPoll","E":1700000003000,"openInterest":"84500.5"}"#).unwrap();
        assert!(matches!(&oi[0], MarketStreamFrame::Derivatives { open_interest: Some(v), .. } if (v - 84500.5).abs() < 1e-6));

        let mut byb = VenueStreamDecoder::new("bybit", "BTCUSDT", "1m").unwrap();
        let bliq = byb.decode_text(r#"{"topic":"allLiquidation.BTCUSDT","ts":1700000004000,"data":[{"T":1700000004000,"s":"BTCUSDT","S":"Buy","v":"1.5","p":"96000"}]}"#).unwrap();
        assert!(matches!(&bliq[0], MarketStreamFrame::Liquidation { side, qty, .. } if side == "buy" && (qty - 1.5).abs() < 1e-6));
        let btick = byb.decode_text(r#"{"topic":"tickers.BTCUSDT","ts":1700000005000,"data":{"markPrice":"96010","fundingRate":"0.0002","openInterest":"50000"}}"#).unwrap();
        assert!(matches!(&btick[0], MarketStreamFrame::Derivatives { open_interest: Some(50000.0), funding_rate: Some(0.0002), .. }));

        let mut okx = VenueStreamDecoder::new("okx", "BTC-USDT-SWAP", "1m").unwrap();
        let oliq = okx.decode_text(r#"{"arg":{"channel":"liquidation-orders"},"data":[{"instId":"BTC-USDT-SWAP","details":[{"bkPx":"94500","sz":"3","side":"sell","ts":"1700000006000"}]}]}"#).unwrap();
        assert!(matches!(&oliq[0], MarketStreamFrame::Liquidation { price, qty, .. } if (price - 94500.0).abs() < 1e-6 && (qty - 3.0).abs() < 1e-6));
        let ooi = okx.decode_text(r#"{"arg":{"channel":"open-interest"},"data":[{"oiCcy":"12345.6","ts":"1700000007000"}]}"#).unwrap();
        assert!(matches!(&ooi[0], MarketStreamFrame::Derivatives { open_interest: Some(v), .. } if (v - 12345.6).abs() < 1e-6));
        let ofr = okx.decode_text(r#"{"arg":{"channel":"funding-rate"},"data":[{"fundingRate":"0.00015","fundingTime":"1700000008000","nextFundingTime":"1700028800000"}]}"#).unwrap();
        assert!(matches!(&ofr[0], MarketStreamFrame::Derivatives { funding_rate: Some(r), .. } if (r - 0.00015).abs() < 1e-9));

        let mut gate = VenueStreamDecoder::new("gateio", "BTC_USDT", "1m").unwrap();
        let gt = gate.decode_text(r#"{"event":"update","channel":"futures.tickers","time_ms":1700000009000,"result":[{"mark_price":"95000","index_price":"94990","funding_rate":"0.0001","total_size":"990000"}]}"#).unwrap();
        assert!(matches!(&gt[0], MarketStreamFrame::Derivatives { open_interest: Some(990000.0), .. }));
    }

    #[test]
    fn decodes_hyperliquid_trades_book_and_asset_ctx() {
        let mut hl = VenueStreamDecoder::new("hyperliquid", "BTC", "1m").unwrap();
        assert_eq!(normalize_provider_symbol("hyperliquid", "BTCUSDT").unwrap(), "BTC");
        assert_eq!(provider_endpoint("hyperliquid").unwrap(), "wss://api.hyperliquid.xyz/ws");

        let trades = hl.decode_text(r#"{"channel":"trades","data":[{"coin":"BTC","side":"B","px":"95100.5","sz":"0.25","time":1700000001000},{"coin":"BTC","side":"A","px":"95100.0","sz":"0.1","time":1700000002000}]}"#).unwrap();
        let trade_frames: Vec<_> = trades.iter().filter(|f| matches!(f, MarketStreamFrame::Trade { .. })).collect();
        assert_eq!(trade_frames.len(), 2);
        assert!(matches!(trade_frames[0], MarketStreamFrame::Trade { is_buyer_maker: false, price, .. } if (*price - 95100.5).abs() < 1e-6));
        assert!(matches!(trade_frames[1], MarketStreamFrame::Trade { is_buyer_maker: true, qty, .. } if (*qty - 0.1).abs() < 1e-6));

        let book = hl.decode_text(r#"{"channel":"l2Book","data":{"coin":"BTC","time":1700000003000,"levels":[[{"px":"95090","sz":"1.2"}],[{"px":"95110","sz":"0.8"}]]}}"#).unwrap();
        assert!(matches!(&book[0], MarketStreamFrame::Book { bids, asks, .. } if bids.len() == 1 && asks.len() == 1));

        let ctx = hl.decode_text(r#"{"channel":"activeAssetCtx","data":{"coin":"BTC","ctx":{"markPx":"95105","oraclePx":"95100","funding":"0.0000125","openInterest":"4200"}}}"#).unwrap();
        assert!(matches!(&ctx[0], MarketStreamFrame::Derivatives { mark_price: Some(95105.0), open_interest: Some(4200.0), .. }));
    }

    #[test]
    fn okx_snapshot_checksum_accepts_match_and_resyncs_on_mismatch() {
        let mut okx = VenueStreamDecoder::new("okx", "BTC-USDT-SWAP", "1m").unwrap();
        let valid_crc =
            zt_core::order_book::okx_book_checksum(&[("100.0", "2")], &[("100.5", "3")]);
        let good = format!(
            r#"{{"arg":{{"channel":"books"}},"action":"snapshot","data":[{{"ts":"1700000001000","seqId":10,"checksum":{valid_crc},"bids":[["100.0","2"]],"asks":[["100.5","3"]]}}]}}"#
        );
        let frames = okx.decode_text(&good).unwrap();
        assert!(matches!(&frames[0], MarketStreamFrame::Book { bids, asks, .. } if bids.len() == 1 && asks.len() == 1));
        assert!(!okx.needs_ws_resubscribe());

        let bad_crc = valid_crc.wrapping_add(1);
        let bad = format!(
            r#"{{"arg":{{"channel":"books"}},"action":"snapshot","data":[{{"ts":"1700000002000","seqId":11,"checksum":{bad_crc},"bids":[["100.0","2"]],"asks":[["100.5","3"]]}}]}}"#
        );
        let bad_frames = okx.decode_text(&bad).unwrap();
        assert!(matches!(
            &bad_frames[0],
            MarketStreamFrame::Status { state, detail: Some(d), .. }
                if state == "degraded" && d.contains("checksum mismatch")
        ));
        assert!(okx.needs_ws_resubscribe());
    }
}
