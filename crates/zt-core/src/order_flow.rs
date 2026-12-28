//! Order-flow aggregation: buy/sell delta, CVD series, big prints, and absorption signals.

use serde::{Deserialize, Serialize};

/// Trade aggressor side.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TradeSide {
    /// Buyer-initiated trade (`isBuyerMaker == false`).
    Buy,
    /// Seller-initiated trade (`isBuyerMaker == true`).
    Sell,
}

/// Normalized trade input for order-flow analytics.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFlowTradeInput {
    /// Execution price.
    pub price: f64,
    /// Execution quantity (base asset or contract units).
    pub qty: f64,
    /// Exchange flag: `true` means buyer was maker (sell aggressor).
    pub is_buyer_maker: bool,
    /// Trade timestamp in UTC milliseconds.
    pub ts_ms: i64,
}

/// Time-bucketed delta and cumulative volume delta point.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CvdBucketPoint {
    /// Inclusive bucket start timestamp in UTC milliseconds.
    pub timestamp: i64,
    /// Exclusive bucket end timestamp in UTC milliseconds.
    pub end_timestamp: i64,
    /// Aggressor buy volume in bucket.
    pub buy_volume: f64,
    /// Aggressor sell volume in bucket.
    pub sell_volume: f64,
    /// Net delta (`buy_volume - sell_volume`).
    pub delta: f64,
    /// Number of trades in bucket.
    pub trade_count: usize,
    /// Cumulative volume delta through this bucket.
    pub value: f64,
}

/// Large institutional trade print exceeding notional threshold.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BigTradePrint {
    /// Trade timestamp in UTC milliseconds.
    pub ts_ms: i64,
    /// Execution price.
    pub price: f64,
    /// Execution quantity.
    pub qty: f64,
    /// Aggressor side.
    pub side: TradeSide,
    /// Quote notional (`price * qty`).
    pub notional_usd: f64,
}

/// Detected one-sided high-volume absorption cluster within a tight price range.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbsorptionSignal {
    /// Bucket timestamp in UTC milliseconds.
    pub timestamp: i64,
    /// Dominant aggressor side being absorbed.
    pub side: TradeSide,
    /// Buy volume in the absorption bucket.
    pub buy_volume: f64,
    /// Sell volume in the absorption bucket.
    pub sell_volume: f64,
    /// Net volume delta in the absorption bucket.
    pub delta: f64,
    /// Price span (`max_price - min_price`) within the bucket.
    pub price_range: f64,
    /// Total quote notional traded in the bucket.
    pub notional: f64,
    /// Number of trades in the bucket.
    pub trade_count: usize,
}

/// Output payload for `compute_order_flow`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFlowResponse {
    /// Total aggressor buy volume across all trades.
    pub total_buy_vol: f64,
    /// Total aggressor sell volume across all trades.
    pub total_sell_vol: f64,
    /// Total net delta (`total_buy_vol - total_sell_vol`).
    pub delta: f64,
    /// Chronological CVD bucket series.
    pub cvd_series: Vec<CvdBucketPoint>,
    /// Trades meeting or exceeding `big_trade_usd_threshold`.
    pub big_trades: Vec<BigTradePrint>,
    /// Detected absorption clusters.
    pub absorption_signals: Vec<AbsorptionSignal>,
    /// Adaptive 98th-percentile trade notional threshold (USD, clamped >= $10,000).
    #[serde(default)]
    pub auto_threshold_usd: f64,
}

/// Computes order-flow delta, CVD series, big prints, and absorption signals.
pub fn compute_order_flow(
    trades: &[OrderFlowTradeInput],
    bucket_ms: Option<i64>,
    big_trade_usd_threshold: Option<f64>,
) -> Result<OrderFlowResponse, String> {
    for (idx, trade) in trades.iter().enumerate() {
        if !trade.price.is_finite() || trade.price <= 0.0 {
            return Err(format!("Trade at index {idx} has invalid price"));
        }
        if !trade.qty.is_finite() || trade.qty <= 0.0 {
            return Err(format!("Trade at index {idx} has invalid quantity"));
        }
    }

    let bucket_width = bucket_ms.unwrap_or(1_000).max(1);
    let big_threshold = match big_trade_usd_threshold {
        Some(t) => {
            if !t.is_finite() || t < 0.0 {
                return Err("bigTradeUsdThreshold must be finite and >= 0".into());
            }
            t
        }
        None => 50_000.0,
    };

    if trades.is_empty() {
        return Ok(OrderFlowResponse {
            total_buy_vol: 0.0,
            total_sell_vol: 0.0,
            delta: 0.0,
            cvd_series: Vec::new(),
            big_trades: Vec::new(),
            absorption_signals: Vec::new(),
            auto_threshold_usd: 10_000.0,
        });
    }

    let mut order: Vec<usize> = (0..trades.len()).collect();
    order.sort_by_key(|&i| (trades[i].ts_ms, i));

    let mut total_buy_vol = 0.0;
    let mut total_sell_vol = 0.0;
    let mut cvd_series = Vec::new();
    let mut big_trades = Vec::new();
    let mut absorption_signals = Vec::new();
    let mut notionals: Vec<f64> = Vec::with_capacity(trades.len());

    struct BucketAcc {
        timestamp: i64,
        buy_vol: f64,
        sell_vol: f64,
        trade_count: usize,
        min_price: f64,
        max_price: f64,
        notional: f64,
    }

    let mut current: Option<BucketAcc> = None;
    let mut cum_delta = 0.0;

    let flush_bucket = |acc: BucketAcc,
                        cum_delta: &mut f64,
                        cvd_series: &mut Vec<CvdBucketPoint>,
                        absorption_signals: &mut Vec<AbsorptionSignal>|
     -> Result<(), String> {
        let delta = acc.buy_vol - acc.sell_vol;
        *cum_delta += delta;
        let total_vol = acc.buy_vol + acc.sell_vol;
        let mid_price = 0.5 * acc.min_price + 0.5 * acc.max_price;
        let price_range = acc.max_price - acc.min_price;
        if !delta.is_finite()
            || !cum_delta.is_finite()
            || !total_vol.is_finite()
            || !mid_price.is_finite()
            || !price_range.is_finite()
        {
            return Err("Order flow calculation overflowed to non-finite values".into());
        }

        cvd_series.push(CvdBucketPoint {
            timestamp: acc.timestamp,
            end_timestamp: acc.timestamp.saturating_add(bucket_width),
            buy_volume: acc.buy_vol,
            sell_volume: acc.sell_vol,
            delta,
            trade_count: acc.trade_count,
            value: *cum_delta,
        });

        if total_vol > 0.0 && acc.trade_count >= 2 && mid_price > 0.0 {
            let dominant = acc.buy_vol.max(acc.sell_vol);
            if (dominant / total_vol) >= 0.8 && (price_range / mid_price) <= 0.001 {
                let side = if acc.buy_vol >= acc.sell_vol {
                    TradeSide::Buy
                } else {
                    TradeSide::Sell
                };
                absorption_signals.push(AbsorptionSignal {
                    timestamp: acc.timestamp,
                    side,
                    buy_volume: acc.buy_vol,
                    sell_volume: acc.sell_vol,
                    delta,
                    price_range,
                    notional: acc.notional,
                    trade_count: acc.trade_count,
                });
            }
        }
        Ok(())
    };

    for idx in order {
        let trade = trades[idx];
        let notional = trade.price * trade.qty;
        if !notional.is_finite() {
            return Err("Order flow notional overflowed to non-finite value".into());
        }
        notionals.push(notional);
        let side = if trade.is_buyer_maker {
            total_sell_vol += trade.qty;
            TradeSide::Sell
        } else {
            total_buy_vol += trade.qty;
            TradeSide::Buy
        };
        if !total_buy_vol.is_finite() || !total_sell_vol.is_finite() {
            return Err("Order flow volume overflowed to non-finite value".into());
        }

        if notional >= big_threshold {
            big_trades.push(BigTradePrint {
                ts_ms: trade.ts_ms,
                price: trade.price,
                qty: trade.qty,
                side,
                notional_usd: notional,
            });
        }

        let b_ts = trade
            .ts_ms
            .div_euclid(bucket_width)
            .saturating_mul(bucket_width);
        match current.as_mut() {
            Some(acc) if acc.timestamp == b_ts => {
                if trade.is_buyer_maker {
                    acc.sell_vol += trade.qty;
                } else {
                    acc.buy_vol += trade.qty;
                }
                acc.trade_count += 1;
                acc.min_price = acc.min_price.min(trade.price);
                acc.max_price = acc.max_price.max(trade.price);
                acc.notional += notional;
                if !acc.buy_vol.is_finite()
                    || !acc.sell_vol.is_finite()
                    || !acc.notional.is_finite()
                {
                    return Err("Order flow bucket overflowed to non-finite values".into());
                }
            }
            _ => {
                if let Some(prev) = current.take() {
                    flush_bucket(prev, &mut cum_delta, &mut cvd_series, &mut absorption_signals)?;
                }
                current = Some(BucketAcc {
                    timestamp: b_ts,
                    buy_vol: if trade.is_buyer_maker { 0.0 } else { trade.qty },
                    sell_vol: if trade.is_buyer_maker { trade.qty } else { 0.0 },
                    trade_count: 1,
                    min_price: trade.price,
                    max_price: trade.price,
                    notional,
                });
            }
        }
    }

    if let Some(last) = current.take() {
        flush_bucket(last, &mut cum_delta, &mut cvd_series, &mut absorption_signals)?;
    }

    let delta = total_buy_vol - total_sell_vol;
    if !delta.is_finite() {
        return Err("Order flow delta overflowed to non-finite value".into());
    }

    notionals.sort_by(|a, b| a.total_cmp(b));
    let p98_idx = ((notionals.len().saturating_sub(1)) * 98) / 100;
    let auto_threshold_usd = notionals
        .get(p98_idx)
        .copied()
        .unwrap_or(10_000.0)
        .max(10_000.0);

    Ok(OrderFlowResponse {
        total_buy_vol,
        total_sell_vol,
        delta,
        cvd_series,
        big_trades,
        absorption_signals,
        auto_threshold_usd,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_cvd_delta_and_big_trades() {
        let trades = vec![
            OrderFlowTradeInput { ts_ms: 100, price: 100.0, qty: 2.0, is_buyer_maker: false },
            OrderFlowTradeInput { ts_ms: 900, price: 100.0, qty: 0.5, is_buyer_maker: true },
            OrderFlowTradeInput { ts_ms: 1100, price: 99.5, qty: 3.0, is_buyer_maker: true },
            OrderFlowTradeInput { ts_ms: 1500, price: 100.5, qty: 1.0, is_buyer_maker: false },
        ];
        let res = compute_order_flow(&trades, Some(1000), Some(250.0)).unwrap();
        assert!((res.total_buy_vol - 3.0).abs() <= 1e-9);
        assert!((res.total_sell_vol - 3.5).abs() <= 1e-9);
        assert!((res.delta - (-0.5)).abs() <= 1e-9);

        assert_eq!(res.cvd_series.len(), 2);
        assert_eq!(res.cvd_series[0].timestamp, 0);
        assert_eq!(res.cvd_series[0].end_timestamp, 1000);
        assert!((res.cvd_series[0].delta - 1.5).abs() <= 1e-9);
        assert!((res.cvd_series[0].value - 1.5).abs() <= 1e-9);
        assert_eq!(res.cvd_series[1].timestamp, 1000);
        assert!((res.cvd_series[1].delta - (-2.0)).abs() <= 1e-9);
        assert!((res.cvd_series[1].value - (-0.5)).abs() <= 1e-9);

        assert_eq!(res.big_trades.len(), 1);
        assert_eq!(res.big_trades[0].ts_ms, 1100);
        assert_eq!(res.big_trades[0].side, TradeSide::Sell);
        assert!((res.big_trades[0].notional_usd - 298.5).abs() <= 1e-9);
    }

    #[test]
    fn detects_absorption_and_handles_empty_or_invalid_inputs() {
        let empty = compute_order_flow(&[], None, None).unwrap();
        assert_eq!(empty.total_buy_vol, 0.0);
        assert!(empty.cvd_series.is_empty());

        let absorption_trades = vec![
            OrderFlowTradeInput { ts_ms: 100, price: 100.0, qty: 5.0, is_buyer_maker: true },
            OrderFlowTradeInput { ts_ms: 200, price: 100.02, qty: 5.0, is_buyer_maker: true },
            OrderFlowTradeInput { ts_ms: 300, price: 100.0, qty: 1.0, is_buyer_maker: false },
        ];
        let res = compute_order_flow(&absorption_trades, Some(1000), Some(10_000.0)).unwrap();
        assert_eq!(res.absorption_signals.len(), 1);
        assert_eq!(res.absorption_signals[0].side, TradeSide::Sell);
        assert!((res.absorption_signals[0].sell_volume - 10.0).abs() <= 1e-9);
        assert!((res.absorption_signals[0].buy_volume - 1.0).abs() <= 1e-9);

        let invalid = vec![OrderFlowTradeInput {
            ts_ms: 100,
            price: -1.0,
            qty: 1.0,
            is_buyer_maker: false,
        }];
        assert!(compute_order_flow(&invalid, None, None).is_err());
    }

    #[test]
    fn handles_i64_min_timestamp_without_bucket_overflow() {
        let trades = vec![OrderFlowTradeInput {
            price: 100.0,
            qty: 1.0,
            is_buyer_maker: false,
            ts_ms: i64::MIN,
        }];
        let res = compute_order_flow(&trades, Some(1000), None).unwrap();
        assert_eq!(res.cvd_series.len(), 1);
        assert_eq!(res.cvd_series[0].timestamp, i64::MIN);
    }

    #[test]
    fn rejects_non_finite_or_negative_big_trade_threshold() {
        let trades = vec![OrderFlowTradeInput {
            price: 10.0,
            qty: 1.0,
            is_buyer_maker: false,
            ts_ms: 1000,
        }];
        assert!(compute_order_flow(&trades, Some(1000), Some(f64::NAN)).is_err());
        assert!(compute_order_flow(&trades, Some(1000), Some(f64::INFINITY)).is_err());
        assert!(compute_order_flow(&trades, Some(1000), Some(-1.0)).is_err());
    }

    #[test]
    fn rejects_overflow_to_non_finite_notional_and_volumes() {
        let trades = vec![
            OrderFlowTradeInput { price: 1e200, qty: 1e308, is_buyer_maker: false, ts_ms: 1000 },
            OrderFlowTradeInput { price: 1e200, qty: 1e308, is_buyer_maker: false, ts_ms: 1100 },
            OrderFlowTradeInput { price: 1e200, qty: 1e308, is_buyer_maker: true, ts_ms: 1200 },
            OrderFlowTradeInput { price: 1e200, qty: 1e308, is_buyer_maker: true, ts_ms: 1300 },
        ];
        assert!(compute_order_flow(&trades, Some(1000), None).is_err());

        let vol_overflow_only = vec![
            OrderFlowTradeInput { price: 1.0, qty: 1e308, is_buyer_maker: false, ts_ms: 1000 },
            OrderFlowTradeInput { price: 1.0, qty: 1e308, is_buyer_maker: false, ts_ms: 1100 },
            OrderFlowTradeInput { price: 1.0, qty: 1e308, is_buyer_maker: true, ts_ms: 2000 },
            OrderFlowTradeInput { price: 1.0, qty: 1e308, is_buyer_maker: true, ts_ms: 2100 },
        ];
        assert!(compute_order_flow(&vol_overflow_only, Some(1000), None).is_err());
    }

    #[test]
    fn computes_adaptive_auto_threshold_usd() {
        let trades: Vec<OrderFlowTradeInput> = (1..=100)
            .map(|i| OrderFlowTradeInput {
                price: 100.0,
                qty: i as f64 * 10.0,
                is_buyer_maker: i % 2 == 0,
                ts_ms: i * 100,
            })
            .collect();
        let res = compute_order_flow(&trades, Some(1000), None).unwrap();
        // 98th percentile of [1000..=100000] is index 97 -> 98_000.0
        assert!((res.auto_threshold_usd - 98_000.0).abs() <= 1e-6);
    }
}
