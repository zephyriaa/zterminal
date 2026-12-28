#![forbid(unsafe_code)]

//! Multi-core parallel market screener powered by `std::thread::scope` and `zt_core::indicators`.

use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::indicators::{compute_indicators, IndicatorKind, IndicatorParams, IndicatorSpec, OhlcvBar};

/// Default maximum rows returned by one screener pass.
pub const DEFAULT_SCREENER_LIMIT: usize = 100;
/// Hard ceiling for screener rows returned in a single payload.
pub const MAX_SCREENER_LIMIT: usize = 500;

/// Per-symbol snapshot and optional OHLCV history supplied to the screener.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenerSymbolInput {
    /// Source venue identifier (e.g. `"hyperliquid"`, `"binance"`, `"bybit"`).
    pub venue: String,
    /// Normalized display symbol (e.g. `"BTCUSDT"` or `"BTC"`).
    pub symbol: String,
    /// Latest traded or mark price.
    pub price: f64,
    /// 24-hour percentage price change.
    pub change_24h_pct: f64,
    /// 24-hour quote volume in USD.
    pub volume_24h_usd: f64,
    /// Open interest in USD (optional when unavailable on a venue).
    #[serde(default)]
    pub open_interest_usd: Option<f64>,
    /// Annualized funding rate percentage (e.g. `12.5` means +12.5% APR).
    #[serde(default)]
    pub funding_apr_pct: Option<f64>,
    /// Optional recent OHLCV bars used to compute RSI/EMA/ATR/relative volume locally.
    #[serde(default)]
    pub bars: Vec<OhlcvBar>,
}

/// Sort key for screener output rows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScreenerSortField {
    /// Sort by 24h USD volume.
    #[default]
    Volume24hUsd,
    /// Sort by 24h percentage change.
    Change24hPct,
    /// Sort by open interest in USD.
    OpenInterestUsd,
    /// Sort by signed funding APR percentage.
    FundingAprPct,
    /// Sort by absolute funding APR magnitude.
    AbsFundingApr,
    /// Sort by RSI(14).
    Rsi14,
    /// Sort by relative volume multiple.
    RelVolume,
    /// Sort by latest price.
    Price,
}

/// Filtering and sorting rules evaluated in parallel over all candidate symbols.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenerFilter {
    /// Case-insensitive symbol substring filter.
    #[serde(default)]
    pub search: Option<String>,
    /// Optional single-venue restriction (e.g. `"hyperliquid"`, `"binance"`, `"bybit"`).
    #[serde(default)]
    pub venue: Option<String>,
    /// Minimum 24h USD volume threshold.
    #[serde(default)]
    pub min_volume_usd: Option<f64>,
    /// Minimum open interest USD threshold.
    #[serde(default)]
    pub min_oi_usd: Option<f64>,
    /// Minimum absolute funding APR percentage threshold.
    #[serde(default)]
    pub min_abs_funding_apr: Option<f64>,
    /// Minimum RSI(14) value.
    #[serde(default)]
    pub rsi_min: Option<f64>,
    /// Maximum RSI(14) value.
    #[serde(default)]
    pub rsi_max: Option<f64>,
    /// Optional exact setup signal filter (e.g. `"Funding Squeeze"`, `"Oversold"`).
    #[serde(default)]
    pub signal: Option<String>,
    /// Field to sort results by.
    #[serde(default)]
    pub sort_by: ScreenerSortField,
    /// Sort descending when true (default true when omitted).
    #[serde(default = "default_true")]
    pub descending: bool,
    /// Maximum rows to return (clamped to `1..=MAX_SCREENER_LIMIT`).
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_true() -> bool {
    true
}

fn default_limit() -> usize {
    DEFAULT_SCREENER_LIMIT
}

/// Enriched screener row emitted by the multi-core engine.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenerRow {
    /// Source venue identifier.
    pub venue: String,
    /// Symbol name.
    pub symbol: String,
    /// Latest price.
    pub price: f64,
    /// 24h price change in percent.
    pub change_24h_pct: f64,
    /// 24h quote volume in USD.
    pub volume_24h_usd: f64,
    /// Open interest in USD, if supplied.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_interest_usd: Option<f64>,
    /// Annualized funding rate in percent, if supplied.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub funding_apr_pct: Option<f64>,
    /// Wilder's RSI(14), when sufficient bar history was provided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rsi14: Option<f64>,
    /// EMA(20), when sufficient bar history was provided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ema20: Option<f64>,
    /// EMA(50), when sufficient bar history was provided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ema50: Option<f64>,
    /// ATR(14) as percentage of price, when sufficient bar history was provided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub atr14_pct: Option<f64>,
    /// Latest bar volume relative to trailing 20-bar mean volume.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rel_volume: Option<f64>,
    /// Derived directional trend (`"bullish"`, `"bearish"`, or `"neutral"`).
    pub trend: String,
    /// Primary setup signal label.
    pub signal: String,
}

/// Complete output batch and compute telemetry from `screen_markets_parallel`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenerBatchResult {
    /// Filtered and sorted screener rows.
    pub rows: Vec<ScreenerRow>,
    /// Total input symbols inspected.
    pub scanned_count: usize,
    /// Number of symbols matching filters before truncation.
    pub matched_count: usize,
    /// Total parallel computation duration in microseconds.
    pub compute_us: u64,
    /// Number of OS worker threads spawned for the scan.
    pub threads_used: usize,
}

fn evaluate_single(input: &ScreenerSymbolInput) -> Option<ScreenerRow> {
    if !input.price.is_finite() || input.price <= 0.0 || !input.volume_24h_usd.is_finite() {
        return None;
    }

    let mut rsi14 = None;
    let mut ema20 = None;
    let mut ema50 = None;
    let mut atr14_pct = None;
    let mut rel_volume = None;

    if input.bars.len() >= 15 {
        let specs = vec![
            IndicatorSpec {
                id: "rsi14".into(),
                kind: IndicatorKind::Rsi,
                period: 14,
                params: None,
            },
            IndicatorSpec {
                id: "ema20".into(),
                kind: IndicatorKind::Ema,
                period: 20,
                params: None,
            },
            IndicatorSpec {
                id: "ema50".into(),
                kind: IndicatorKind::Ema,
                period: 50,
                params: None,
            },
            IndicatorSpec {
                id: "atr14".into(),
                kind: IndicatorKind::Atr,
                period: 14,
                params: Some(IndicatorParams {
                    smoothing: Some("rma".into()),
                    ..Default::default()
                }),
            },
        ];
        if let Ok(resp) = compute_indicators(&input.bars, &specs) {
            for series in resp.results {
                let last_val = series.points.iter().rev().find_map(|p| p.value).filter(|v| v.is_finite());
                match series.id.as_str() {
                    "rsi14" => rsi14 = last_val,
                    "ema20" => ema20 = last_val,
                    "ema50" => ema50 = last_val,
                    "atr14" => {
                        atr14_pct = last_val.map(|atr| (atr / input.price) * 100.0);
                    }
                    _ => {}
                }
            }
        }
        if input.bars.len() >= 21 {
            let tail = &input.bars[input.bars.len() - 21..];
            let last_vol = tail[20].volume;
            let avg_vol: f64 = tail[..20].iter().map(|b| b.volume).sum::<f64>() / 20.0;
            if avg_vol > 0.0 && last_vol.is_finite() {
                rel_volume = Some(last_vol / avg_vol);
            }
        }
    }

    let trend = match (ema20, ema50) {
        (Some(e20), Some(e50)) if input.price > e20 && e20 > e50 => "bullish",
        (Some(e20), Some(e50)) if input.price < e20 && e20 < e50 => "bearish",
        _ if input.change_24h_pct >= 2.0 => "bullish",
        _ if input.change_24h_pct <= -2.0 => "bearish",
        _ => "neutral",
    };

    let signal = if input.funding_apr_pct.is_some_and(|f| f.is_finite() && f.abs() >= 40.0) {
        "Funding Squeeze"
    } else if rel_volume.is_some_and(|rv| rv >= 2.2) {
        "Vol Spike"
    } else if rsi14.is_some_and(|r| r <= 30.0) {
        "Oversold"
    } else if rsi14.is_some_and(|r| r >= 70.0) {
        "Overbought"
    } else if input.change_24h_pct.is_finite() && input.change_24h_pct.abs() >= 6.0 {
        "Breakout"
    } else {
        "Neutral"
    };

    Some(ScreenerRow {
        venue: input.venue.to_ascii_lowercase(),
        symbol: input.symbol.to_ascii_uppercase(),
        price: input.price,
        change_24h_pct: if input.change_24h_pct.is_finite() {
            input.change_24h_pct
        } else {
            0.0
        },
        volume_24h_usd: input.volume_24h_usd.max(0.0),
        open_interest_usd: input.open_interest_usd.filter(|v| v.is_finite() && *v >= 0.0),
        funding_apr_pct: input.funding_apr_pct.filter(|v| v.is_finite()),
        rsi14,
        ema20,
        ema50,
        atr14_pct,
        rel_volume,
        trend: trend.to_string(),
        signal: signal.to_string(),
    })
}

fn matches_filter(row: &ScreenerRow, filter: &ScreenerFilter, search_lc: Option<&str>, venue_lc: Option<&str>, signal_lc: Option<&str>) -> bool {
    if let Some(q) = search_lc {
        if !row.symbol.to_ascii_lowercase().contains(q) && !row.venue.contains(q) {
            return false;
        }
    }
    if let Some(v) = venue_lc {
        if v != "all" && row.venue != v {
            return false;
        }
    }
    if let Some(min_vol) = filter.min_volume_usd {
        if row.volume_24h_usd < min_vol {
            return false;
        }
    }
    if let Some(min_oi) = filter.min_oi_usd {
        if row.open_interest_usd.unwrap_or(0.0) < min_oi {
            return false;
        }
    }
    if let Some(min_f) = filter.min_abs_funding_apr {
        if row.funding_apr_pct.map(|v| v.abs()).unwrap_or(0.0) < min_f {
            return false;
        }
    }
    if let Some(rsi_min) = filter.rsi_min {
        if !row.rsi14.is_some_and(|r| r >= rsi_min) {
            return false;
        }
    }
    if let Some(rsi_max) = filter.rsi_max {
        if !row.rsi14.is_some_and(|r| r <= rsi_max) {
            return false;
        }
    }
    if let Some(sig) = signal_lc {
        if sig != "all" && row.signal.to_ascii_lowercase() != sig {
            return false;
        }
    }
    true
}

fn sort_key(row: &ScreenerRow, field: ScreenerSortField) -> f64 {
    match field {
        ScreenerSortField::Volume24hUsd => row.volume_24h_usd,
        ScreenerSortField::Change24hPct => row.change_24h_pct,
        ScreenerSortField::OpenInterestUsd => row.open_interest_usd.unwrap_or(-1.0),
        ScreenerSortField::FundingAprPct => row.funding_apr_pct.unwrap_or(f64::NEG_INFINITY),
        ScreenerSortField::AbsFundingApr => row.funding_apr_pct.map(|v| v.abs()).unwrap_or(-1.0),
        ScreenerSortField::Rsi14 => row.rsi14.unwrap_or(-1.0),
        ScreenerSortField::RelVolume => row.rel_volume.unwrap_or(-1.0),
        ScreenerSortField::Price => row.price,
    }
}

/// Evaluates technical indicators, trend, and setup signals across `inputs`
/// using bounded `std::thread::scope` multi-core parallelism.
#[must_use]
pub fn screen_markets_parallel(
    inputs: &[ScreenerSymbolInput],
    filter: &ScreenerFilter,
) -> ScreenerBatchResult {
    let started = Instant::now();
    let scanned_count = inputs.len();
    if inputs.is_empty() {
        return ScreenerBatchResult {
            rows: Vec::new(),
            scanned_count: 0,
            matched_count: 0,
            compute_us: started.elapsed().as_micros() as u64,
            threads_used: 1,
        };
    }

    let search_lc = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let venue_lc = filter
        .venue
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let signal_lc = filter
        .signal
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let threads_used = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .min(inputs.len())
        .clamp(1, 16);
    let chunk_size = inputs.len().div_ceil(threads_used);

    let mut rows: Vec<ScreenerRow> = if threads_used <= 1 {
        inputs
            .iter()
            .filter_map(evaluate_single)
            .filter(|row| matches_filter(row, filter, search_lc.as_deref(), venue_lc.as_deref(), signal_lc.as_deref()))
            .collect()
    } else {
        std::thread::scope(|scope| {
            let mut handles = Vec::new();
            for chunk in inputs.chunks(chunk_size) {
                let s_ref = search_lc.as_deref();
                let v_ref = venue_lc.as_deref();
                let sig_ref = signal_lc.as_deref();
                handles.push(scope.spawn(move || {
                    chunk
                        .iter()
                        .filter_map(evaluate_single)
                        .filter(|row| matches_filter(row, filter, s_ref, v_ref, sig_ref))
                        .collect::<Vec<_>>()
                }));
            }
            let mut combined = Vec::new();
            for handle in handles {
                if let Ok(mut part) = handle.join() {
                    combined.append(&mut part);
                }
            }
            combined
        })
    };

    rows.sort_by(|a, b| {
        let ka = sort_key(a, filter.sort_by);
        let kb = sort_key(b, filter.sort_by);
        let ord = ka.total_cmp(&kb);
        let directed = if filter.descending { ord.reverse() } else { ord };
        directed.then_with(|| a.symbol.cmp(&b.symbol)).then_with(|| a.venue.cmp(&b.venue))
    });

    let matched_count = rows.len();
    let limit = filter.limit.clamp(1, MAX_SCREENER_LIMIT);
    rows.truncate(limit);

    ScreenerBatchResult {
        rows,
        scanned_count,
        matched_count,
        compute_us: started.elapsed().as_micros() as u64,
        threads_used,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_bars(count: usize, start_price: f64, step: f64, spike_last: bool) -> Vec<OhlcvBar> {
        (0..count)
            .map(|i| {
                let close = (start_price + step * i as f64).max(1.0);
                OhlcvBar {
                    time: 1_700_000_000_000 + i as i64 * 3_600_000,
                    open: close - step * 0.5,
                    high: close + 1.0,
                    low: (close - 1.0).max(0.5),
                    close,
                    volume: if spike_last && i == count - 1 { 500.0 } else { 100.0 },
                }
            })
            .collect()
    }

    #[test]
    fn screens_200_symbols_deterministically_across_threads() {
        let inputs: Vec<ScreenerSymbolInput> = (0..200)
            .map(|i| ScreenerSymbolInput {
                venue: if i % 3 == 0 {
                    "hyperliquid"
                } else if i % 3 == 1 {
                    "binance"
                } else {
                    "bybit"
                }
                .into(),
                symbol: format!("SYM{i:03}USDT"),
                price: 100.0 + i as f64,
                change_24h_pct: if i == 25 { 8.5 } else { (i % 7) as f64 - 3.0 },
                volume_24h_usd: 1_000_000.0 + (i as f64) * 50_000.0,
                open_interest_usd: Some(500_000.0 + (i as f64) * 20_000.0),
                funding_apr_pct: Some(if i == 5 { 65.0 } else { 8.0 }),
                bars: if i < 20 {
                    synthetic_bars(60, 100.0, if i == 15 { -1.2 } else { 1.2 }, i == 12)
                } else {
                    Vec::new()
                },
            })
            .collect();

        let filter = ScreenerFilter {
            sort_by: ScreenerSortField::Volume24hUsd,
            descending: true,
            limit: 200,
            ..Default::default()
        };
        let r1 = screen_markets_parallel(&inputs, &filter);
        let r2 = screen_markets_parallel(&inputs, &filter);

        assert_eq!(r1.scanned_count, 200);
        assert_eq!(r1.matched_count, 200);
        assert_eq!(r1.rows, r2.rows);
        assert_eq!(r1.rows.iter().find(|r| r.symbol == "SYM005USDT").unwrap().signal, "Funding Squeeze");
        assert_eq!(r1.rows.iter().find(|r| r.symbol == "SYM012USDT").unwrap().signal, "Vol Spike");
        assert_eq!(r1.rows.iter().find(|r| r.symbol == "SYM015USDT").unwrap().signal, "Oversold");
        assert_eq!(r1.rows.iter().find(|r| r.symbol == "SYM010USDT").unwrap().signal, "Overbought");
        assert_eq!(r1.rows.iter().find(|r| r.symbol == "SYM025USDT").unwrap().signal, "Breakout");
    }

    #[test]
    fn filters_by_venue_volume_and_funding() {
        let inputs = vec![
            ScreenerSymbolInput {
                venue: "hyperliquid".into(),
                symbol: "BTC".into(),
                price: 95_000.0,
                change_24h_pct: 4.0,
                volume_24h_usd: 500_000_000.0,
                open_interest_usd: Some(250_000_000.0),
                funding_apr_pct: Some(55.0),
                bars: Vec::new(),
            },
            ScreenerSymbolInput {
                venue: "binance".into(),
                symbol: "DOGEUSDT".into(),
                price: 0.3,
                change_24h_pct: -1.0,
                volume_24h_usd: 20_000_000.0,
                open_interest_usd: Some(5_000_000.0),
                funding_apr_pct: Some(10.0),
                bars: Vec::new(),
            },
        ];
        let res = screen_markets_parallel(
            &inputs,
            &ScreenerFilter {
                venue: Some("hyperliquid".into()),
                min_abs_funding_apr: Some(40.0),
                ..Default::default()
            },
        );
        assert_eq!(res.rows.len(), 1);
        assert_eq!(res.rows[0].symbol, "BTC");
    }
}
