//! Live Deribit public options flow engine (1-shot REST seed + public WS tape).

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::sync::watch;
use tokio::time::timeout;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use crate::gex::{calculate_delta, parse_deribit_instrument, OptionType};

const MAX_PRINTS_PER_CURRENCY: usize = 500;
const SWEEP_WINDOW_MS: u64 = 500;
const SWEEP_MIN_PREMIUM_USD: f64 = 25_000.0;
const SWEEP_MIN_PRINTS: usize = 3;
const MAX_REST_SEED_BYTES: usize = 2 * 1024 * 1024;
const MS_PER_DAY: f64 = 86_400_000.0;
const MS_PER_YEAR: f64 = 365.25 * MS_PER_DAY;

/// One decoded Deribit option trade print enriched with sentiment, moneyness, and block/sweep flags.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptionFlowPrint {
    pub id: String,
    pub underlying: String,
    pub instrument: String,
    pub expiry_ms: u64,
    pub dte_days: f64,
    pub strike: f64,
    pub option_type: OptionType,
    pub side: String,
    pub contracts: f64,
    pub price_coin: f64,
    pub index_price: f64,
    pub premium_usd: f64,
    pub iv: f64,
    pub delta_notional_usd: f64,
    pub is_block: bool,
    pub is_sweep: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_trade_id: Option<String>,
    pub sentiment: String,
    pub moneyness: String,
    pub ts_ms: u64,
}

/// Running options flow summary for one underlying (`BTC` or `ETH`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptionFlowSummary {
    pub underlying: String,
    pub total_call_premium_usd: f64,
    pub total_put_premium_usd: f64,
    pub net_premium_usd: f64,
    pub block_count: usize,
    pub sweep_count: usize,
    pub call_put_ratio: f64,
    pub updated_at_ms: u64,
}

/// Stream frame sent over Tauri IPC `Channel`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OptionsFlowFrame {
    #[serde(rename_all = "camelCase")]
    Snapshot {
        prints: Vec<OptionFlowPrint>,
        summary: OptionFlowSummary,
    },
    #[serde(rename_all = "camelCase")]
    Print {
        print: OptionFlowPrint,
        summary: OptionFlowSummary,
    },
    #[serde(rename_all = "camelCase")]
    Status {
        state: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
}

pub fn summarize_prints(underlying: &str, prints: &VecDeque<OptionFlowPrint>) -> OptionFlowSummary {
    let mut call_prem = 0.0;
    let mut put_prem = 0.0;
    let mut blocks = 0;
    let mut sweeps = 0;
    let mut latest = 0_u64;
    for p in prints {
        match p.option_type {
            OptionType::Call => call_prem += p.premium_usd,
            OptionType::Put => put_prem += p.premium_usd,
        }
        if p.is_block {
            blocks += 1;
        }
        if p.is_sweep {
            sweeps += 1;
        }
        latest = latest.max(p.ts_ms);
    }
    let ratio = if put_prem > 0.0 {
        call_prem / put_prem
    } else if call_prem > 0.0 {
        call_prem
    } else {
        0.0
    };
    OptionFlowSummary {
        underlying: underlying.to_string(),
        total_call_premium_usd: call_prem,
        total_put_premium_usd: put_prem,
        net_premium_usd: call_prem - put_prem,
        block_count: blocks,
        sweep_count: sweeps,
        call_put_ratio: ratio,
        updated_at_ms: latest,
    }
}

fn classify_sentiment(option_type: OptionType, side: &str) -> &'static str {
    match (option_type, side) {
        (OptionType::Call, "buy") | (OptionType::Put, "sell") => "bullish",
        (OptionType::Put, "buy") | (OptionType::Call, "sell") => "bearish",
        _ => "neutral",
    }
}

fn classify_moneyness(option_type: OptionType, strike: f64, index_price: f64) -> &'static str {
    if index_price <= 0.0 {
        return "ATM";
    }
    if ((strike - index_price).abs() / index_price) <= 0.02 {
        return "ATM";
    }
    match option_type {
        OptionType::Call => {
            if strike < index_price {
                "ITM"
            } else {
                "OTM"
            }
        }
        OptionType::Put => {
            if strike > index_price {
                "ITM"
            } else {
                "OTM"
            }
        }
    }
}

/// Decodes one raw Deribit trade object into an `OptionFlowPrint`.
pub fn parse_deribit_option_trade(val: &serde_json::Value) -> Option<OptionFlowPrint> {
    let instrument = val.get("instrument_name")?.as_str()?;
    let parsed = parse_deribit_instrument(instrument)?;
    let trade_id = val
        .get("trade_id")
        .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_u64().map(|n| n.to_string())))
        .unwrap_or_default();
    let side = val.get("direction")?.as_str()?.to_ascii_lowercase();
    if side != "buy" && side != "sell" {
        return None;
    }
    let contracts = val.get("amount")?.as_f64()?;
    let price_coin = val.get("price")?.as_f64()?;
    let index_price = val
        .get("index_price")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0);
    let ts_ms = val.get("timestamp")?.as_u64()?;
    if !contracts.is_finite()
        || contracts <= 0.0
        || !price_coin.is_finite()
        || price_coin < 0.0
        || !index_price.is_finite()
        || index_price <= 0.0
    {
        return None;
    }
    let iv_pct = val
        .get("iv")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.0);
    let iv = iv_pct / 100.0;
    let premium_usd = contracts * price_coin * index_price;
    let dte_days = if parsed.expiry_ms > ts_ms {
        (parsed.expiry_ms - ts_ms) as f64 / MS_PER_DAY
    } else {
        0.0
    };
    let t_years = (dte_days * MS_PER_DAY) / MS_PER_YEAR;
    let delta = calculate_delta(index_price, parsed.strike, t_years, iv, 0.0, parsed.option_type);
    let delta_notional_usd = contracts * index_price * delta.abs();
    let block_trade_id = val
        .get("block_trade_id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let is_block = block_trade_id.is_some();
    Some(OptionFlowPrint {
        id: if trade_id.is_empty() {
            format!("{instrument}:{ts_ms}")
        } else {
            trade_id
        },
        underlying: parsed.currency,
        instrument: instrument.to_string(),
        expiry_ms: parsed.expiry_ms,
        dte_days,
        strike: parsed.strike,
        option_type: parsed.option_type,
        side: side.clone(),
        contracts,
        price_coin,
        index_price,
        premium_usd,
        iv,
        delta_notional_usd,
        is_block,
        is_sweep: false,
        block_trade_id,
        sentiment: classify_sentiment(parsed.option_type, &side).to_string(),
        moneyness: classify_moneyness(parsed.option_type, parsed.strike, index_price).to_string(),
        ts_ms,
    })
}

/// Inserts a print into the bounded ring buffer and marks sweep bursts (`>= 3` prints, same strike+side within 500ms, `>= $25k`).
pub fn record_print_with_sweep_detection(
    ring: &mut VecDeque<OptionFlowPrint>,
    mut print: OptionFlowPrint,
) -> OptionFlowPrint {
    if ring.iter().any(|existing| existing.id == print.id) {
        return print;
    }
    if !print.is_block {
        let mut match_count = 1usize;
        let mut match_prem = print.premium_usd;
        for existing in ring.iter().rev() {
            if print.ts_ms.saturating_sub(existing.ts_ms) > SWEEP_WINDOW_MS {
                break;
            }
            if existing.side == print.side
                && existing.option_type == print.option_type
                && (existing.strike - print.strike).abs() < f64::EPSILON
            {
                match_count += 1;
                match_prem += existing.premium_usd;
            }
        }
        if match_count >= SWEEP_MIN_PRINTS && match_prem >= SWEEP_MIN_PREMIUM_USD {
            print.is_sweep = true;
        }
    }
    if ring.len() >= MAX_PRINTS_PER_CURRENCY {
        ring.pop_front();
    }
    ring.push_back(print.clone());
    print
}

#[derive(Default)]
struct ActiveFlowStream {
    cancel_tx: Option<watch::Sender<bool>>,
    generation: u64,
}

/// Managed Tauri state for live Deribit public options flow streams.
#[derive(Clone, Default)]
pub struct OptionsFlowManager {
    inner: Arc<Mutex<HashMap<String, ActiveFlowStream>>>,
    history: Arc<Mutex<HashMap<String, VecDeque<OptionFlowPrint>>>>,
    next_gen: Arc<Mutex<u64>>,
}

impl OptionsFlowManager {
    pub fn snapshot(&self, currency: &str) -> (Vec<OptionFlowPrint>, OptionFlowSummary) {
        let cur = currency.trim().to_ascii_uppercase();
        let guard = self.history.lock().unwrap_or_else(|e| e.into_inner());
        let ring = guard.get(&cur);
        let prints = ring
            .map(|r| r.iter().cloned().collect())
            .unwrap_or_default();
        let empty = VecDeque::new();
        let summary = summarize_prints(&cur, ring.unwrap_or(&empty));
        (prints, summary)
    }

    pub fn stop_stream(&self, currency: &str) {
        let cur = currency.trim().to_ascii_uppercase();
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut active) = guard.remove(&cur) {
                if let Some(tx) = active.cancel_tx.take() {
                    let _ = tx.send(true);
                }
            }
        }
    }

    pub fn stop_all(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            for (_, mut active) in guard.drain() {
                if let Some(tx) = active.cancel_tx.take() {
                    let _ = tx.send(true);
                }
            }
        }
    }

    pub fn start_stream(
        &self,
        currency: &str,
        channel: Channel<OptionsFlowFrame>,
    ) -> Result<(), String> {
        let cur = currency.trim().to_ascii_uppercase();
        if cur != "BTC" && cur != "ETH" {
            return Err("Options flow supports only BTC or ETH".into());
        }
        crate::market_stream::ensure_rustls_provider();

        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        let generation = {
            let mut g = self.next_gen.lock().map_err(|e| e.to_string())?;
            *g += 1;
            *g
        };

        {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if let Some(mut prev) = guard.remove(&cur) {
                if let Some(tx) = prev.cancel_tx.take() {
                    let _ = tx.send(true);
                }
            }
            guard.insert(
                cur.clone(),
                ActiveFlowStream {
                    cancel_tx: Some(cancel_tx),
                    generation,
                },
            );
        }

        let history = Arc::clone(&self.history);
        let inner = Arc::clone(&self.inner);
        tauri::async_runtime::spawn(async move {
            let _ = channel.send(OptionsFlowFrame::Status {
                state: "connecting".into(),
                detail: Some(format!("Seeding Deribit {cur} options tape...")),
            });

            // One-shot bounded REST seed so the tape is immediately useful without polling loops.
            let seed_url = format!(
                "https://www.deribit.com/api/v2/public/get_last_trades_by_currency?currency={cur}&kind=option&count=150"
            );
            if let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
            {
                if let Ok(resp) = client.get(&seed_url).send().await {
                    if let Ok(bytes) = resp.bytes().await {
                        if bytes.len() <= MAX_REST_SEED_BYTES {
                            if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                                if let Some(trades) = val
                                    .get("result")
                                    .and_then(|r| r.get("trades"))
                                    .and_then(serde_json::Value::as_array)
                                {
                                    let mut parsed_list: Vec<OptionFlowPrint> = trades
                                        .iter()
                                        .filter_map(parse_deribit_option_trade)
                                        .collect();
                                    parsed_list.sort_by_key(|p| p.ts_ms);
                                    let (prints, summary) = {
                                        let mut h = history.lock().unwrap_or_else(|e| e.into_inner());
                                        let ring = h.entry(cur.clone()).or_default();
                                        for p in parsed_list {
                                            record_print_with_sweep_detection(ring, p);
                                        }
                                        (
                                            ring.iter().cloned().collect(),
                                            summarize_prints(&cur, ring),
                                        )
                                    };
                                    let _ = channel.send(OptionsFlowFrame::Snapshot {
                                        prints,
                                        summary,
                                    });
                                }
                            }
                        }
                    }
                }
            }

            let ws_url = "wss://www.deribit.com/ws/api/v2";
            loop {
                if *cancel_rx.borrow() {
                    break;
                }
                let connect = timeout(Duration::from_secs(10), connect_async(ws_url)).await;
                let ws_stream = match connect {
                    Ok(Ok((ws, _))) => ws,
                    Ok(Err(err)) => {
                        let _ = channel.send(OptionsFlowFrame::Status {
                            state: "reconnecting".into(),
                            detail: Some(format!("Deribit WS error: {err}")),
                        });
                        tokio::select! {
                            _ = cancel_rx.changed() => break,
                            _ = tokio::time::sleep(Duration::from_secs(3)) => continue,
                        }
                    }
                    Err(_) => {
                        let _ = channel.send(OptionsFlowFrame::Status {
                            state: "reconnecting".into(),
                            detail: Some("Deribit WS connect timeout".into()),
                        });
                        tokio::select! {
                            _ = cancel_rx.changed() => break,
                            _ = tokio::time::sleep(Duration::from_secs(3)) => continue,
                        }
                    }
                };

                let (mut sink, mut stream) = ws_stream.split();
                let hb = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "public/set_heartbeat",
                    "params": { "interval": 30 }
                });
                let sub = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "public/subscribe",
                    "params": { "channels": [format!("trades.option.{cur}.raw")] }
                });
                if sink.send(Message::Text(hb.to_string().into())).await.is_err()
                    || sink.send(Message::Text(sub.to_string().into())).await.is_err()
                {
                    tokio::select! {
                        _ = cancel_rx.changed() => break,
                        _ = tokio::time::sleep(Duration::from_secs(2)) => continue,
                    }
                }
                let _ = channel.send(OptionsFlowFrame::Status {
                    state: "connected".into(),
                    detail: Some(format!("Live Deribit {cur} options flow")),
                });

                loop {
                    tokio::select! {
                        _ = cancel_rx.changed() => break,
                        msg = stream.next() => {
                            match msg {
                                Some(Ok(Message::Text(text))) => {
                                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                                        if val.get("method").and_then(serde_json::Value::as_str) == Some("heartbeat") {
                                            if val.get("params").and_then(|p| p.get("type")).and_then(serde_json::Value::as_str) == Some("test_request") {
                                                let pong = serde_json::json!({
                                                    "jsonrpc": "2.0",
                                                    "id": 99,
                                                    "method": "public/test",
                                                    "params": {}
                                                });
                                                let _ = sink.send(Message::Text(pong.to_string().into())).await;
                                            }
                                            continue;
                                        }
                                        if let Some(items) = val
                                            .get("params")
                                            .and_then(|p| p.get("data"))
                                            .and_then(serde_json::Value::as_array)
                                        {
                                            for item in items {
                                                if let Some(parsed) = parse_deribit_option_trade(item) {
                                                    let (updated, summary) = {
                                                        let mut h = history.lock().unwrap_or_else(|e| e.into_inner());
                                                        let ring = h.entry(cur.clone()).or_default();
                                                        let stored = record_print_with_sweep_detection(ring, parsed);
                                                        (stored, summarize_prints(&cur, ring))
                                                    };
                                                    let _ = channel.send(OptionsFlowFrame::Print {
                                                        print: updated,
                                                        summary,
                                                    });
                                                }
                                            }
                                        }
                                    }
                                }
                                Some(Ok(Message::Ping(payload))) => {
                                    let _ = sink.send(Message::Pong(payload)).await;
                                }
                                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                                _ => {}
                            }
                        }
                    }
                }
                if *cancel_rx.borrow() {
                    break;
                }
                tokio::select! {
                    _ = cancel_rx.changed() => break,
                    _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                }
            }

            if let Ok(mut guard) = inner.lock() {
                if guard.get(&cur).is_some_and(|a| a.generation == generation) {
                    guard.remove(&cur);
                }
            }
        });

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_deribit_trade_block_sentiment_and_moneyness() {
        let block = serde_json::json!({
            "trade_id": "BTC-1",
            "instrument_name": "BTC-27MAR27-100000-C",
            "direction": "buy",
            "amount": 10.0,
            "price": 0.05,
            "index_price": 95000.0,
            "iv": 62.0,
            "timestamp": 1_760_000_000_000_u64,
            "block_trade_id": "BLK-42"
        });
        let p = parse_deribit_option_trade(&block).unwrap();
        assert_eq!(p.underlying, "BTC");
        assert_eq!(p.option_type, OptionType::Call);
        assert!(p.is_block);
        assert_eq!(p.sentiment, "bullish");
        assert_eq!(p.moneyness, "OTM");
        assert!((p.premium_usd - 47_500.0).abs() < 1e-6);
        assert!(p.delta_notional_usd > 0.0);
    }

    #[test]
    fn detects_sweep_burst_and_summarizes_prints() {
        let mut ring = VecDeque::new();
        for i in 0..3 {
            let p = parse_deribit_option_trade(&serde_json::json!({
                "trade_id": format!("T-{i}"),
                "instrument_name": "ETH-27MAR27-3500-P",
                "direction": "buy",
                "amount": 50.0,
                "price": 0.06,
                "index_price": 3500.0,
                "iv": 70.0,
                "timestamp": 1_760_000_000_000_u64 + i * 100
            }))
            .unwrap();
            let stored = record_print_with_sweep_detection(&mut ring, p);
            if i == 2 {
                assert!(stored.is_sweep);
                assert_eq!(stored.sentiment, "bearish");
                assert_eq!(stored.moneyness, "ATM");
            }
        }
        let summary = summarize_prints("ETH", &ring);
        assert_eq!(summary.sweep_count, 1);
        assert_eq!(summary.block_count, 0);
        assert!(summary.net_premium_usd < 0.0);
    }
}
