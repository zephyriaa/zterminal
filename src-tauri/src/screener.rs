//! Concurrent multi-venue market scanner feeding `zt_core::screener::screen_markets_parallel`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use zt_core::indicators::OhlcvBar;
use zt_core::screener::{screen_markets_parallel, ScreenerFilter, ScreenerRow, ScreenerSymbolInput};

const VENUE_TIMEOUT: Duration = Duration::from_secs(10);
const KLINE_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_ENRICH_SYMBOLS: usize = 24;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenerResponse {
    pub rows: Vec<ScreenerRow>,
    pub scanned_count: usize,
    pub matched_count: usize,
    pub compute_us: u64,
    pub threads_used: usize,
    pub venues_ok: Vec<String>,
    pub warnings: Vec<String>,
}

fn as_f64(value: Option<&serde_json::Value>) -> Option<f64> {
    match value? {
        serde_json::Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        _ => None,
    }
}

async fn fetch_hyperliquid_candidates(client: &reqwest::Client) -> Result<Vec<ScreenerSymbolInput>, String> {
    let contracts = crate::hyperliquid::fetch_hyperliquid_catalogue().await?;
    let _ = client;
    Ok(contracts
        .into_iter()
        .map(|c| {
            let change_24h_pct = if c.prev_day_price > 0.0 {
                ((c.mark_price - c.prev_day_price) / c.prev_day_price) * 100.0
            } else {
                0.0
            };
            ScreenerSymbolInput {
                venue: "hyperliquid".into(),
                symbol: c.coin,
                price: c.mark_price,
                change_24h_pct,
                volume_24h_usd: c.day_ntl_vlm,
                open_interest_usd: Some(c.open_interest * c.mark_price),
                // Hyperliquid funding is hourly.
                funding_apr_pct: Some(c.funding_hourly * 24.0 * 365.0 * 100.0),
                bars: Vec::new(),
            }
        })
        .collect())
}

async fn fetch_binance_candidates(client: &reqwest::Client) -> Result<Vec<ScreenerSymbolInput>, String> {
    let (tickers_res, premium_res) = tokio::join!(
        client
            .get("https://fapi.binance.com/fapi/v1/ticker/24hr")
            .send(),
        client
            .get("https://fapi.binance.com/fapi/v1/premiumIndex")
            .send()
    );
    let tickers: serde_json::Value = tickers_res
        .map_err(|e| format!("Binance ticker fetch failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Binance ticker HTTP error: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Binance ticker JSON failed: {e}"))?;

    let mut funding_by_symbol: HashMap<String, f64> = HashMap::new();
    if let Ok(resp) = premium_res {
        if let Ok(ok) = resp.error_for_status() {
            if let Ok(list) = ok.json::<Vec<serde_json::Value>>().await {
                for item in list {
                    if let (Some(sym), Some(rate)) = (
                        item.get("symbol").and_then(serde_json::Value::as_str),
                        as_f64(item.get("lastFundingRate")),
                    ) {
                        // Binance funding settles every 8 hours (3x/day).
                        funding_by_symbol.insert(sym.to_string(), rate * 3.0 * 365.0 * 100.0);
                    }
                }
            }
        }
    }

    let items = tickers
        .as_array()
        .ok_or("Invalid Binance 24hr ticker array")?;
    let mut out = Vec::new();
    for item in items {
        let Some(symbol) = item.get("symbol").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if !symbol.ends_with("USDT") {
            continue;
        }
        let price = as_f64(item.get("lastPrice")).unwrap_or(0.0);
        if price <= 0.0 {
            continue;
        }
        let change_24h_pct = as_f64(item.get("priceChangePercent")).unwrap_or(0.0);
        let volume_24h_usd = as_f64(item.get("quoteVolume")).unwrap_or(0.0);
        out.push(ScreenerSymbolInput {
            venue: "binance".into(),
            symbol: symbol.to_string(),
            price,
            change_24h_pct,
            volume_24h_usd,
            open_interest_usd: None,
            funding_apr_pct: funding_by_symbol.get(symbol).copied(),
            bars: Vec::new(),
        });
    }
    Ok(out)
}

async fn fetch_bybit_candidates(client: &reqwest::Client) -> Result<Vec<ScreenerSymbolInput>, String> {
    let val: serde_json::Value = client
        .get("https://api.bybit.com/v5/market/tickers?category=linear")
        .send()
        .await
        .map_err(|e| format!("Bybit tickers failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Bybit HTTP error: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Bybit JSON failed: {e}"))?;
    let list = val
        .get("result")
        .and_then(|r| r.get("list"))
        .and_then(serde_json::Value::as_array)
        .ok_or("Invalid Bybit ticker list")?;
    let mut out = Vec::new();
    for item in list {
        let Some(symbol) = item.get("symbol").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if !symbol.ends_with("USDT") {
            continue;
        }
        let price = as_f64(item.get("lastPrice")).unwrap_or(0.0);
        if price <= 0.0 {
            continue;
        }
        let change_24h_pct = as_f64(item.get("price24hPcnt")).unwrap_or(0.0) * 100.0;
        let volume_24h_usd = as_f64(item.get("turnover24h")).unwrap_or(0.0);
        let open_interest_usd = as_f64(item.get("openInterestValue"));
        let funding_apr_pct = as_f64(item.get("fundingRate")).map(|r| r * 3.0 * 365.0 * 100.0);
        out.push(ScreenerSymbolInput {
            venue: "bybit".into(),
            symbol: symbol.to_string(),
            price,
            change_24h_pct,
            volume_24h_usd,
            open_interest_usd,
            funding_apr_pct,
            bars: Vec::new(),
        });
    }
    Ok(out)
}

async fn fetch_1h_bars(client: &reqwest::Client, venue: &str, symbol: &str) -> Vec<OhlcvBar> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    match venue {
        "hyperliquid" => {
            let start = now_ms.saturating_sub(65 * 3_600_000);
            crate::hyperliquid::fetch_hyperliquid_bars(symbol, "1h", start, now_ms)
                .await
                .map(|list| {
                    list.into_iter()
                        .map(|c| OhlcvBar {
                            time: c.t as i64,
                            open: c.o,
                            high: c.h,
                            low: c.l,
                            close: c.c,
                            volume: c.v,
                        })
                        .collect()
                })
                .unwrap_or_default()
        }
        "binance" => {
            let url = format!("https://fapi.binance.com/fapi/v1/klines?symbol={symbol}&interval=1h&limit=60");
            let Ok(resp) = client.get(url).timeout(KLINE_TIMEOUT).send().await else {
                return Vec::new();
            };
            let Ok(val) = resp.json::<serde_json::Value>().await else {
                return Vec::new();
            };
            val.as_array()
                .map(|rows| {
                    rows.iter()
                        .filter_map(|row| {
                            let arr = row.as_array()?;
                            if arr.len() < 6 {
                                return None;
                            }
                            Some(OhlcvBar {
                                time: arr[0].as_i64()?,
                                open: as_f64(Some(&arr[1]))?,
                                high: as_f64(Some(&arr[2]))?,
                                low: as_f64(Some(&arr[3]))?,
                                close: as_f64(Some(&arr[4]))?,
                                volume: as_f64(Some(&arr[5]))?,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default()
        }
        "bybit" => {
            let url = format!("https://api.bybit.com/v5/market/kline?category=linear&symbol={symbol}&interval=60&limit=60");
            let Ok(resp) = client.get(url).timeout(KLINE_TIMEOUT).send().await else {
                return Vec::new();
            };
            let Ok(val) = resp.json::<serde_json::Value>().await else {
                return Vec::new();
            };
            let mut bars: Vec<OhlcvBar> = val
                .get("result")
                .and_then(|r| r.get("list"))
                .and_then(serde_json::Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(|row| {
                            let arr = row.as_array()?;
                            if arr.len() < 6 {
                                return None;
                            }
                            Some(OhlcvBar {
                                time: as_f64(Some(&arr[0]))? as i64,
                                open: as_f64(Some(&arr[1]))?,
                                high: as_f64(Some(&arr[2]))?,
                                low: as_f64(Some(&arr[3]))?,
                                close: as_f64(Some(&arr[4]))?,
                                volume: as_f64(Some(&arr[5]))?,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            bars.sort_by_key(|b| b.time);
            bars
        }
        _ => Vec::new(),
    }
}

pub async fn fetch_and_screen_markets(
    venues: Vec<String>,
    filter: ScreenerFilter,
) -> Result<ScreenerResponse, String> {
    crate::market_stream::ensure_rustls_provider();
    let client = reqwest::Client::builder()
        .timeout(VENUE_TIMEOUT)
        .build()
        .map_err(|e| format!("Failed to build screener HTTP client: {e}"))?;

    let selected: Vec<String> = if venues.is_empty() {
        vec!["hyperliquid".into(), "binance".into(), "bybit".into()]
    } else {
        venues
            .into_iter()
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| matches!(v.as_str(), "hyperliquid" | "binance" | "bybit"))
            .collect()
    };

    let want_hl = selected.iter().any(|v| v == "hyperliquid");
    let want_bn = selected.iter().any(|v| v == "binance");
    let want_bb = selected.iter().any(|v| v == "bybit");

    let (hl_res, bn_res, bb_res) = tokio::join!(
        async {
            if want_hl {
                Some(fetch_hyperliquid_candidates(&client).await)
            } else {
                None
            }
        },
        async {
            if want_bn {
                Some(fetch_binance_candidates(&client).await)
            } else {
                None
            }
        },
        async {
            if want_bb {
                Some(fetch_bybit_candidates(&client).await)
            } else {
                None
            }
        }
    );

    let mut candidates = Vec::new();
    let mut venues_ok = Vec::new();
    let mut warnings = Vec::new();

    for (name, outcome) in [
        ("hyperliquid", hl_res),
        ("binance", bn_res),
        ("bybit", bb_res),
    ] {
        match outcome {
            Some(Ok(mut list)) => {
                venues_ok.push(name.to_string());
                candidates.append(&mut list);
            }
            Some(Err(err)) => warnings.push(format!("{name}: {err}")),
            None => {}
        }
    }

    if venues_ok.is_empty() {
        return Err(if warnings.is_empty() {
            "No supported screener venues selected".into()
        } else {
            warnings.join(" | ")
        });
    }

    // Best-effort 1h candle enrichment for top 24 highest-volume candidates.
    let mut order: Vec<usize> = (0..candidates.len()).collect();
    order.sort_by(|&a, &b| candidates[b].volume_24h_usd.total_cmp(&candidates[a].volume_24h_usd));
    order.truncate(MAX_ENRICH_SYMBOLS);

    let sem = Arc::new(Semaphore::new(6));
    let mut join_handles = Vec::with_capacity(order.len());
    for idx in order {
        let client_c = client.clone();
        let sem_c = Arc::clone(&sem);
        let venue = candidates[idx].venue.clone();
        let symbol = candidates[idx].symbol.clone();
        join_handles.push(tokio::spawn(async move {
            let Ok(_permit) = sem_c.acquire().await else {
                return (idx, Vec::new());
            };
            (idx, fetch_1h_bars(&client_c, &venue, &symbol).await)
        }));
    }
    for handle in join_handles {
        if let Ok((idx, bars)) = handle.await {
            if !bars.is_empty() {
                candidates[idx].bars = bars;
            }
        }
    }

    let batch = tauri::async_runtime::spawn_blocking(move || {
        screen_markets_parallel(&candidates, &filter)
    })
    .await
    .map_err(|e| format!("Screener task failed: {e}"))?;

    Ok(ScreenerResponse {
        rows: batch.rows,
        scanned_count: batch.scanned_count,
        matched_count: batch.matched_count,
        compute_us: batch.compute_us,
        threads_used: batch.threads_used,
        venues_ok,
        warnings,
    })
}
