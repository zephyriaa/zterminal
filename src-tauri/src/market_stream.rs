use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;
use tokio::time::{interval, timeout};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

static RUSTLS_PROVIDER_INIT: Once = Once::new();

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(20);

/// Stream lifecycle updates and raw frames emitted over a Tauri IPC channel.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum MarketStreamFrame {
    #[serde(rename_all = "camelCase")]
    Status {
        provider: String,
        symbol: String,
        status: String,
        reason: Option<String>,
        timestamp: String,
    },
    #[serde(rename_all = "camelCase")]
    RawFrame {
        provider: String,
        symbol: String,
        payload: String,
        timestamp: String,
    },
    #[serde(rename_all = "camelCase")]
    Error {
        provider: String,
        symbol: String,
        message: String,
        timestamp: String,
    },
}

struct ActiveStream {
    generation: u64,
    cancel: watch::Sender<bool>,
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
        _ => None,
    }
}

#[cfg(test)]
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
                ],
            });
            Ok(vec![frame.to_string()])
        }
        _ => Err(format!("Unsupported native market stream provider '{provider}'")),
    }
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
        _ => None,
    }
}

fn emit_status(
    app: &AppHandle,
    channel: Option<&Channel<MarketStreamFrame>>,
    provider: &str,
    symbol: &str,
    status: &str,
    reason: Option<String>,
) {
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
    let _ = app.emit("market-data-status", payload);

    if let Some(ch) = channel {
        let _ = ch.send(MarketStreamFrame::Status {
            provider: provider.to_string(),
            symbol: symbol.to_string(),
            status: status.to_string(),
            reason,
            timestamp,
        });
    }
}

fn emit_error(
    channel: Option<&Channel<MarketStreamFrame>>,
    provider: &str,
    symbol: &str,
    message: &str,
) {
    if let Some(ch) = channel {
        let _ = ch.send(MarketStreamFrame::Error {
            provider: provider.to_string(),
            symbol: symbol.to_string(),
            message: message.to_string(),
            timestamp: crate::commands::now_iso(),
        });
    }
}

impl MarketStreamManager {
    /// Starts or replaces a real public WebSocket market data stream task.
    pub fn start_stream(
        &self,
        app: AppHandle,
        provider: &str,
        symbol: &str,
        on_event: Option<Channel<MarketStreamFrame>>,
    ) -> Result<(), String> {
        let canonical = canonical_provider(provider)
            .ok_or_else(|| format!("Unsupported native market stream provider '{provider}'"))?;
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
                },
            ) {
                let _ = previous.cancel.send(true);
            }
        }

        emit_status(
            &app,
            on_event.as_ref(),
            canonical,
            &normalized_symbol,
            "connecting",
            None,
        );

        let streams = Arc::clone(&self.streams);
        tauri::async_runtime::spawn(async move {
            run_stream_loop(
                app,
                streams,
                key,
                generation,
                canonical.to_string(),
                normalized_symbol,
                endpoint.to_string(),
                cancel_rx,
                on_event,
            )
            .await;
        });

        Ok(())
    }

    /// Signals matching active streams to stop cleanly and returns the count stopped.
    pub fn stop_stream(&self, provider: Option<&str>, symbol: Option<&str>) -> Result<usize, String> {
        let target_provider = match provider.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(
                canonical_provider(p)
                    .ok_or_else(|| format!("Unsupported native market stream provider '{p}'"))?,
            ),
            None => None,
        };

        let target_key = match (target_provider, symbol.map(str::trim).filter(|s| !s.is_empty())) {
            (Some(p), Some(s)) => Some(format!("{p}:{}", normalize_provider_symbol(p, s)?)),
            _ => None,
        };

        let mut guard = self.streams.lock().map_err(|e| e.to_string())?;
        let keys: Vec<String> = guard
            .keys()
            .filter(|key| match (&target_key, target_provider) {
                (Some(exact), _) => *key == exact,
                (None, Some(p)) => key.starts_with(&format!("{p}:")),
                (None, None) => true,
            })
            .cloned()
            .collect();

        let stopped = keys.len();
        for key in keys {
            if let Some(entry) = guard.remove(&key) {
                let _ = entry.cancel.send(true);
            }
        }
        Ok(stopped)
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

#[allow(clippy::too_many_arguments)]
async fn run_stream_loop(
    app: AppHandle,
    streams: Arc<Mutex<HashMap<String, ActiveStream>>>,
    key: String,
    generation: u64,
    provider: String,
    symbol: String,
    endpoint: String,
    mut cancel_rx: watch::Receiver<bool>,
    on_event: Option<Channel<MarketStreamFrame>>,
) {
    ensure_rustls_provider();

    let connect_fut = timeout(CONNECT_TIMEOUT, connect_async(&endpoint));
    tokio::pin!(connect_fut);

    let ws_stream = tokio::select! {
        res = &mut connect_fut => match res {
            Ok(Ok((ws, _))) => ws,
            Ok(Err(err)) => {
                let reason = format!("WebSocket connection failed: {err}");
                emit_status(&app, on_event.as_ref(), &provider, &symbol, "degraded", Some(reason.clone()));
                emit_error(on_event.as_ref(), &provider, &symbol, &reason);
                remove_if_current(&streams, &key, generation);
                return;
            }
            Err(_) => {
                let reason = format!("Timed out connecting to {endpoint}");
                emit_status(&app, on_event.as_ref(), &provider, &symbol, "degraded", Some(reason.clone()));
                emit_error(on_event.as_ref(), &provider, &symbol, &reason);
                remove_if_current(&streams, &key, generation);
                return;
            }
        },
        _ = wait_for_cancel(&mut cancel_rx) => {
            emit_status(&app, on_event.as_ref(), &provider, &symbol, "disconnected", Some("Stream stopped".into()));
            remove_if_current(&streams, &key, generation);
            return;
        }
    };

    let (mut write, mut read) = ws_stream.split();

    let subscribe_frames = match build_subscribe_frames(&provider, &symbol, epoch_secs(), generation) {
        Ok(frames) => frames,
        Err(err) => {
            emit_status(&app, on_event.as_ref(), &provider, &symbol, "degraded", Some(err.clone()));
            emit_error(on_event.as_ref(), &provider, &symbol, &err);
            remove_if_current(&streams, &key, generation);
            return;
        }
    };

    for frame in subscribe_frames {
        if let Err(err) = write.send(Message::Text(frame.into())).await {
            let reason = format!("Failed to send subscription: {err}");
            emit_status(&app, on_event.as_ref(), &provider, &symbol, "degraded", Some(reason.clone()));
            emit_error(on_event.as_ref(), &provider, &symbol, &reason);
            remove_if_current(&streams, &key, generation);
            return;
        }
    }

    emit_status(&app, on_event.as_ref(), &provider, &symbol, "connected", None);

    let mut heartbeat = interval(HEARTBEAT_INTERVAL);
    // Consume the immediate initial tick so the first heartbeat fires after HEARTBEAT_INTERVAL.
    heartbeat.tick().await;

    loop {
        tokio::select! {
            _ = wait_for_cancel(&mut cancel_rx) => {
                let _ = write.send(Message::Close(None)).await;
                emit_status(&app, on_event.as_ref(), &provider, &symbol, "disconnected", Some("Stream stopped".into()));
                break;
            }
            _ = heartbeat.tick() => {
                if let Some(ping) = heartbeat_message(&provider, epoch_secs()) {
                    if let Err(err) = write.send(ping).await {
                        let reason = format!("Heartbeat failed: {err}");
                        emit_status(&app, on_event.as_ref(), &provider, &symbol, "degraded", Some(reason.clone()));
                        emit_error(on_event.as_ref(), &provider, &symbol, &reason);
                        break;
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
                        if let Some(ch) = on_event.as_ref() {
                            let _ = ch.send(MarketStreamFrame::RawFrame {
                                provider: provider.clone(),
                                symbol: symbol.clone(),
                                payload: raw,
                                timestamp: crate::commands::now_iso(),
                            });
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
                        emit_status(&app, on_event.as_ref(), &provider, &symbol, "disconnected", Some(reason));
                        break;
                    }
                    Some(Ok(_)) => {}
                    Some(Err(err)) => {
                        let reason = format!("WebSocket read error: {err}");
                        emit_status(&app, on_event.as_ref(), &provider, &symbol, "degraded", Some(reason.clone()));
                        emit_error(on_event.as_ref(), &provider, &symbol, &reason);
                        break;
                    }
                    None => {
                        emit_status(&app, on_event.as_ref(), &provider, &symbol, "disconnected", Some("WebSocket stream ended".into()));
                        break;
                    }
                }
            }
        }
    }

    remove_if_current(&streams, &key, generation);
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
    streams: &Arc<Mutex<HashMap<String, ActiveStream>>>,
    key: &str,
    generation: u64,
) {
    if let Ok(mut guard) = streams.lock() {
        if guard.get(key).is_some_and(|entry| entry.generation == generation) {
            guard.remove(key);
        }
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

        let gate_frames = build_subscribe_frames("gateio", "BTC_USDT", 100, 7).unwrap();
        assert_eq!(gate_frames.len(), 3);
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
    fn serializes_channel_frame_with_camel_case_tags() {
        let status_json = serde_json::to_value(MarketStreamFrame::Status {
            provider: "bybit".into(),
            symbol: "BTCUSDT".into(),
            status: "connected".into(),
            reason: None,
            timestamp: "2026-11-27T00:00:00.000Z".into(),
        })
        .unwrap();
        assert_eq!(status_json["event"], "status");
        assert_eq!(status_json["data"]["status"], "connected");

        let frame_json = serde_json::to_value(MarketStreamFrame::RawFrame {
            provider: "okx".into(),
            symbol: "BTC-USDT-SWAP".into(),
            payload: "{\"arg\":{}}".into(),
            timestamp: "2026-11-27T00:00:00.000Z".into(),
        })
        .unwrap();
        assert_eq!(frame_json["event"], "rawFrame");
        assert_eq!(frame_json["data"]["symbol"], "BTC-USDT-SWAP");
    }
}
