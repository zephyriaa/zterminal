//! Candle-aligned footprint clusters with diagonal imbalance detection and bar POC.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::order_flow::OrderFlowTradeInput;

/// One price row inside a footprint candle.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FootprintPriceLevel {
    /// Bucketed price level.
    pub price: f64,
    /// Aggressor buy volume (traded on ask).
    pub buy_vol: f64,
    /// Aggressor sell volume (traded on bid).
    pub sell_vol: f64,
    /// Net delta (`buy_vol - sell_vol`).
    pub delta: f64,
    /// Diagonal buy imbalance (`buy_vol[i] >= ratio * sell_vol[i-1]`).
    pub buy_imbalance: bool,
    /// Diagonal sell imbalance (`sell_vol[i] >= ratio * buy_vol[i+1]`).
    pub sell_imbalance: bool,
}

/// Aggregated footprint cluster data for one candle interval.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FootprintCandle {
    /// Bar open timestamp in UTC milliseconds.
    pub time: i64,
    /// First observed trade price in the bucket.
    pub open: f64,
    /// Highest observed trade price in the bucket.
    pub high: f64,
    /// Lowest observed trade price in the bucket.
    pub low: f64,
    /// Last observed trade price in the bucket.
    pub close: f64,
    /// Total aggressor buy volume.
    pub total_buy: f64,
    /// Total aggressor sell volume.
    pub total_sell: f64,
    /// Net bar delta (`total_buy - total_sell`).
    pub delta: f64,
    /// Price level with the highest total traded volume in the bar.
    pub poc_price: f64,
    /// Sorted ascending price rows.
    pub levels: Vec<FootprintPriceLevel>,
}

fn snap_price(price: f64, tick_size: f64) -> f64 {
    let bucket = (price / tick_size).round() * tick_size;
    // Avoid floating-point drift on decimal ticks while staying zero-dependency.
    if tick_size < 1.0 {
        let decimals = (-tick_size.log10()).ceil().clamp(0.0, 10.0) as i32;
        let scale = 10_f64.powi(decimals);
        (bucket * scale).round() / scale
    } else {
        bucket
    }
}

#[derive(Clone, Copy)]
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

struct CandleAcc {
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    total_buy: f64,
    total_sell: f64,
    levels: BTreeMap<PriceKey, (f64, f64)>,
}

/// Computes candle-aligned footprint clusters with diagonal imbalance flags and bar POC.
pub fn compute_footprint_candles(
    trades: &[OrderFlowTradeInput],
    interval_ms: i64,
    tick_size: f64,
    imbalance_ratio: f64,
) -> Result<Vec<FootprintCandle>, String> {
    if interval_ms <= 0 {
        return Err("intervalMs must be > 0".into());
    }
    if !tick_size.is_finite() || tick_size <= 0.0 {
        return Err("tickSize must be finite and > 0".into());
    }
    if !imbalance_ratio.is_finite() || imbalance_ratio < 1.0 {
        return Err("imbalanceRatio must be finite and >= 1.0".into());
    }
    if trades.is_empty() {
        return Ok(Vec::new());
    }

    let mut order: Vec<usize> = (0..trades.len()).collect();
    order.sort_by_key(|&i| (trades[i].ts_ms, i));

    let mut candles: BTreeMap<i64, CandleAcc> = BTreeMap::new();
    for idx in order {
        let trade = trades[idx];
        if !trade.price.is_finite() || trade.price <= 0.0 {
            return Err(format!("Trade at index {idx} has invalid price"));
        }
        if !trade.qty.is_finite() || trade.qty <= 0.0 {
            return Err(format!("Trade at index {idx} has invalid quantity"));
        }
        let bar_time = trade
            .ts_ms
            .div_euclid(interval_ms)
            .saturating_mul(interval_ms);
        let level_price = snap_price(trade.price, tick_size);
        let acc = candles.entry(bar_time).or_insert_with(|| CandleAcc {
            open: trade.price,
            high: trade.price,
            low: trade.price,
            close: trade.price,
            total_buy: 0.0,
            total_sell: 0.0,
            levels: BTreeMap::new(),
        });
        acc.high = acc.high.max(trade.price);
        acc.low = acc.low.min(trade.price);
        acc.close = trade.price;
        let entry = acc.levels.entry(PriceKey(level_price)).or_insert((0.0, 0.0));
        if trade.is_buyer_maker {
            entry.1 += trade.qty;
            acc.total_sell += trade.qty;
        } else {
            entry.0 += trade.qty;
            acc.total_buy += trade.qty;
        }
    }

    let mut out = Vec::with_capacity(candles.len());
    for (time, acc) in candles {
        let raw_levels: Vec<(f64, f64, f64)> = acc
            .levels
            .into_iter()
            .map(|(k, (b, s))| (k.0, b, s))
            .collect();
        let mut poc_price = acc.close;
        let mut poc_vol = -1.0_f64;
        let mut levels = Vec::with_capacity(raw_levels.len());
        for (i, &(price, buy_vol, sell_vol)) in raw_levels.iter().enumerate() {
            let total = buy_vol + sell_vol;
            if total > poc_vol {
                poc_vol = total;
                poc_price = price;
            }
            let lower_sell = if i > 0 { raw_levels[i - 1].2 } else { 0.0 };
            let upper_buy = if i + 1 < raw_levels.len() {
                raw_levels[i + 1].1
            } else {
                0.0
            };
            let buy_imbalance =
                buy_vol > 0.0 && (lower_sell == 0.0 || buy_vol >= imbalance_ratio * lower_sell);
            let sell_imbalance =
                sell_vol > 0.0 && (upper_buy == 0.0 || sell_vol >= imbalance_ratio * upper_buy);
            levels.push(FootprintPriceLevel {
                price,
                buy_vol,
                sell_vol,
                delta: buy_vol - sell_vol,
                buy_imbalance,
                sell_imbalance,
            });
        }
        out.push(FootprintCandle {
            time,
            open: acc.open,
            high: acc.high,
            low: acc.low,
            close: acc.close,
            total_buy: acc.total_buy,
            total_sell: acc.total_sell,
            delta: acc.total_buy - acc.total_sell,
            poc_price,
            levels,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_footprint_buckets_poc_and_diagonal_imbalances() {
        let trades = vec![
            OrderFlowTradeInput { price: 100.0, qty: 2.0, is_buyer_maker: true, ts_ms: 1_000 },
            OrderFlowTradeInput { price: 101.0, qty: 9.0, is_buyer_maker: false, ts_ms: 2_000 },
            OrderFlowTradeInput { price: 102.0, qty: 1.0, is_buyer_maker: false, ts_ms: 3_000 },
            OrderFlowTradeInput { price: 100.0, qty: 4.0, is_buyer_maker: true, ts_ms: 61_000 },
        ];
        let candles = compute_footprint_candles(&trades, 60_000, 1.0, 3.0).unwrap();
        assert_eq!(candles.len(), 2);
        let c0 = &candles[0];
        assert_eq!(c0.time, 0);
        assert_eq!(c0.poc_price, 101.0);
        assert!((c0.delta - 8.0).abs() <= 1e-9);
        assert_eq!(c0.levels.len(), 3);
        // 101.0 ask (9.0) >= 3.0 * 100.0 bid (2.0)
        assert!(c0.levels[1].buy_imbalance);
        assert!(!c0.levels[1].sell_imbalance);
        // Invalid inputs fail cleanly
        assert!(compute_footprint_candles(&trades, 0, 1.0, 3.0).is_err());
        assert!(compute_footprint_candles(&trades, 60_000, -1.0, 3.0).is_err());
    }
}
