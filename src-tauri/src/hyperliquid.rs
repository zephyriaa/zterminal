//! Public read-only Hyperliquid DEX REST client (zero API keys, zero CSP widening).

use serde::{Deserialize, Serialize};
use std::time::Duration;

const HYPERLIQUID_INFO_URL: &str = "https://api.hyperliquid.xyz/info";
const MAX_INFO_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HyperliquidContractNative {
    pub coin: String,
    pub symbol: String,
    pub sz_decimals: u32,
    pub tick_size: f64,
    pub quantity_step: f64,
    pub mark_price: f64,
    pub oracle_price: f64,
    pub prev_day_price: f64,
    pub day_ntl_vlm: f64,
    pub open_interest: f64,
    pub funding_hourly: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HyperliquidCandleNative {
    pub t: u64,
    pub o: f64,
    pub h: f64,
    pub l: f64,
    pub c: f64,
    pub v: f64,
}

/// Normalizes user symbols such as `BTCUSDT`, `BTC_USDT`, `BTC-USD`, `BTC-PERP` -> `"BTC"`.
pub fn normalize_hyperliquid_coin(input: &str) -> Result<String, String> {
    let raw = input.trim().to_ascii_uppercase();
    let no_prefix = raw.rsplit(':').next().unwrap_or(&raw);
    let mut cleaned = no_prefix
        .replace("_PERP", "")
        .replace("-PERP", "")
        .replace("-SWAP", "")
        .replace("_SWAP", "")
        .replace(['_', '-'], "");
    for suffix in ["USDT", "USDC", "USD"] {
        if let Some(base) = cleaned.strip_suffix(suffix) {
            if !base.is_empty() {
                cleaned = base.to_string();
                break;
            }
        }
    }
    let coin: String = cleaned
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect();
    if coin.is_empty() || coin.len() > 16 {
        return Err(format!("Invalid Hyperliquid coin '{input}'"));
    }
    Ok(coin)
}

pub fn map_hyperliquid_interval(interval: &str) -> Result<&'static str, String> {
    match interval.trim() {
        "1m" => Ok("1m"),
        "5m" => Ok("5m"),
        "15m" => Ok("15m"),
        "30m" => Ok("30m"),
        "1h" => Ok("1h"),
        "4h" => Ok("4h"),
        "1d" => Ok("1d"),
        "1w" => Ok("1w"),
        other => Err(format!("Unsupported Hyperliquid interval '{other}'")),
    }
}

fn parse_f64(value: Option<&serde_json::Value>) -> Option<f64> {
    match value? {
        serde_json::Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        _ => None,
    }
}

async fn post_info_json(body: serde_json::Value) -> Result<serde_json::Value, String> {
    crate::market_stream::ensure_rustls_provider();
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("Failed to build Hyperliquid HTTP client: {e}"))?;
    let mut resp = client
        .post(HYPERLIQUID_INFO_URL)
        .header("Accept", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Hyperliquid request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Hyperliquid HTTP {}", resp.status().as_u16()));
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Hyperliquid stream error: {e}"))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_INFO_RESPONSE_BYTES {
            return Err("Hyperliquid response exceeded size limit".into());
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf).map_err(|e| format!("Invalid Hyperliquid JSON: {e}"))
}

pub fn parse_meta_and_asset_ctxs(val: &serde_json::Value) -> Result<Vec<HyperliquidContractNative>, String> {
    let arr = val
        .as_array()
        .filter(|a| a.len() >= 2)
        .ok_or("Invalid Hyperliquid metaAndAssetCtxs response")?;
    let universe = arr[0]
        .get("universe")
        .and_then(serde_json::Value::as_array)
        .ok_or("Missing Hyperliquid universe")?;
    let ctxs = arr[1]
        .as_array()
        .ok_or("Missing Hyperliquid asset contexts")?;

    let mut out = Vec::new();
    for (asset, ctx) in universe.iter().zip(ctxs.iter()) {
        if asset.get("isDelisted").and_then(serde_json::Value::as_bool) == Some(true) {
            continue;
        }
        let Some(coin) = asset.get("name").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let sz_decimals = asset
            .get("szDecimals")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(4) as u32;
        let mark_price = parse_f64(ctx.get("markPx")).unwrap_or(0.0);
        if mark_price <= 0.0 {
            continue;
        }
        let oracle_price = parse_f64(ctx.get("oraclePx")).unwrap_or(mark_price);
        let prev_day_price = parse_f64(ctx.get("prevDayPx")).unwrap_or(mark_price);
        let day_ntl_vlm = parse_f64(ctx.get("dayNtlVlm")).unwrap_or(0.0);
        let open_interest = parse_f64(ctx.get("openInterest")).unwrap_or(0.0);
        let funding_hourly = parse_f64(ctx.get("funding")).unwrap_or(0.0);
        let tick_size = if mark_price >= 10_000.0 {
            1.0
        } else if mark_price >= 100.0 {
            0.01
        } else if mark_price >= 1.0 {
            0.0001
        } else {
            0.00001
        };
        let quantity_step = 10_f64.powi(-(sz_decimals.min(8) as i32));
        out.push(HyperliquidContractNative {
            coin: coin.to_string(),
            symbol: coin.to_string(),
            sz_decimals,
            tick_size,
            quantity_step,
            mark_price,
            oracle_price,
            prev_day_price,
            day_ntl_vlm,
            open_interest,
            funding_hourly,
        });
    }
    Ok(out)
}

pub fn parse_candle_snapshot(val: &serde_json::Value) -> Result<Vec<HyperliquidCandleNative>, String> {
    let items = val
        .as_array()
        .ok_or("Invalid Hyperliquid candleSnapshot response")?;
    let mut candles = Vec::with_capacity(items.len());
    for item in items {
        let Some(t) = item.get("t").and_then(serde_json::Value::as_u64) else {
            continue;
        };
        let (Some(o), Some(h), Some(l), Some(c), Some(v)) = (
            parse_f64(item.get("o")),
            parse_f64(item.get("h")),
            parse_f64(item.get("l")),
            parse_f64(item.get("c")),
            parse_f64(item.get("v")),
        ) else {
            continue;
        };
        if o <= 0.0 || h <= 0.0 || l <= 0.0 || c <= 0.0 || v < 0.0 {
            continue;
        }
        candles.push(HyperliquidCandleNative { t, o, h, l, c, v });
    }
    candles.sort_by_key(|c| c.t);
    candles.dedup_by_key(|c| c.t);
    Ok(candles)
}

pub async fn fetch_hyperliquid_catalogue() -> Result<Vec<HyperliquidContractNative>, String> {
    let json = post_info_json(serde_json::json!({ "type": "metaAndAssetCtxs" })).await?;
    parse_meta_and_asset_ctxs(&json)
}

pub async fn fetch_hyperliquid_bars(
    coin: &str,
    interval: &str,
    start_ms: u64,
    end_ms: u64,
) -> Result<Vec<HyperliquidCandleNative>, String> {
    let normalized = normalize_hyperliquid_coin(coin)?;
    let tf = map_hyperliquid_interval(interval)?;
    let json = post_info_json(serde_json::json!({
        "type": "candleSnapshot",
        "req": {
            "coin": normalized,
            "interval": tf,
            "startTime": start_ms,
            "endTime": end_ms,
        }
    }))
    .await?;
    parse_candle_snapshot(&json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_hyperliquid_coins() {
        assert_eq!(normalize_hyperliquid_coin("BTCUSDT").unwrap(), "BTC");
        assert_eq!(normalize_hyperliquid_coin("eth_usdt").unwrap(), "ETH");
        assert_eq!(normalize_hyperliquid_coin("SOL-USD-SWAP").unwrap(), "SOL");
        assert_eq!(normalize_hyperliquid_coin("HYPERLIQUID:HYPE").unwrap(), "HYPE");
        assert!(normalize_hyperliquid_coin("!!!").is_err());
    }

    #[test]
    fn parses_meta_and_candles() {
        let meta = serde_json::json!([
            { "universe": [ { "name": "BTC", "szDecimals": 5 }, { "name": "OLD", "szDecimals": 2, "isDelisted": true } ] },
            [ { "markPx": "95000.5", "oraclePx": "95000", "prevDayPx": "92000", "dayNtlVlm": "12345678", "openInterest": "2500", "funding": "0.0000125" }, { "markPx": "1" } ]
        ]);
        let contracts = parse_meta_and_asset_ctxs(&meta).unwrap();
        assert_eq!(contracts.len(), 1);
        assert_eq!(contracts[0].coin, "BTC");
        assert!((contracts[0].mark_price - 95000.5).abs() < 1e-6);

        let candles_json = serde_json::json!([
            { "t": 120000, "o": "101", "h": "105", "l": "100", "c": "104", "v": "10" },
            { "t": 60000, "o": "99", "h": "102", "l": "98", "c": "101", "v": "8" }
        ]);
        let candles = parse_candle_snapshot(&candles_json).unwrap();
        assert_eq!(candles.len(), 2);
        assert_eq!(candles[0].t, 60000);
    }
}
