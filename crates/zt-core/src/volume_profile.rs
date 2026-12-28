//! Fixed-range Volume Profile computation with symmetric Value Area calculation.

use serde::{Deserialize, Serialize};

use crate::indicators::OhlcvBar;

/// Single price bucket row in a Volume Profile.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeProfileRow {
    /// Representative price (tick center or bin midpoint).
    pub price: f64,
    /// Lower price bound of the bucket.
    pub low: f64,
    /// Upper price bound of the bucket.
    pub high: f64,
    /// Total volume attributed to this bucket.
    pub volume: f64,
    /// Estimated buyer-initiated volume.
    pub buy_volume: f64,
    /// Estimated seller-initiated volume.
    pub sell_volume: f64,
}

/// Output payload for `compute_volume_profile`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeProfileResponse {
    /// Point of Control price (highest-volume bucket).
    pub poc: f64,
    /// Value Area High price.
    pub vah: f64,
    /// Value Area Low price.
    pub val: f64,
    /// Total volume across all buckets.
    pub total_volume: f64,
    /// Price-sorted volume profile buckets.
    pub rows: Vec<VolumeProfileRow>,
}

fn round_to_tick(price: f64, tick_size: f64) -> f64 {
    (price / tick_size).round() * tick_size
}

/// Computes a Fixed-Range Volume Profile across `bars`.
pub fn compute_volume_profile(
    bars: &[OhlcvBar],
    bins: Option<usize>,
    value_area_pct: Option<f64>,
    tick_size: Option<f64>,
) -> Result<VolumeProfileResponse, String> {
    for (idx, bar) in bars.iter().enumerate() {
        if !bar.open.is_finite()
            || !bar.high.is_finite()
            || !bar.low.is_finite()
            || !bar.close.is_finite()
            || !bar.volume.is_finite()
        {
            return Err(format!("Bar at index {idx} contains non-finite OHLCV values"));
        }
        if bar.volume < 0.0 {
            return Err(format!("Bar at index {idx} has negative volume"));
        }
    }

    if let Some(ts) = tick_size {
        if !ts.is_finite() || ts <= 0.0 {
            return Err("tickSize must be finite and > 0".into());
        }
    }

    let pct = match value_area_pct {
        Some(p) => {
            if !p.is_finite() {
                return Err("valueAreaPct must be finite".into());
            }
            p.clamp(0.1, 0.99)
        }
        None => 0.70,
    };

    if bars.is_empty() {
        return Ok(VolumeProfileResponse {
            poc: 0.0,
            vah: 0.0,
            val: 0.0,
            total_volume: 0.0,
            rows: Vec::new(),
        });
    }

    let mut global_low = f64::INFINITY;
    let mut global_high = f64::NEG_INFINITY;
    for bar in bars {
        global_low = global_low.min(bar.low.min(bar.high));
        global_high = global_high.max(bar.low.max(bar.high));
    }

    let mut rows = if let Some(ts) = tick_size {
        let min_snapped = round_to_tick(global_low, ts);
        let max_snapped = round_to_tick(global_high, ts);
        if !min_snapped.is_finite()
            || !max_snapped.is_finite()
            || !(max_snapped - min_snapped).is_finite()
        {
            return Err("Price range overflows tickSize precision".into());
        }
        let span_ticks = ((max_snapped - min_snapped) / ts).round();
        if !span_ticks.is_finite() || span_ticks < 0.0 {
            return Err("Price range overflows tickSize precision".into());
        }
        let eff_ts = if span_ticks >= 10_000.0 {
            let scaled = (max_snapped - min_snapped) / 10_000.0;
            if !scaled.is_finite() || scaled <= 0.0 {
                return Err("Price range overflows tickSize precision".into());
            }
            scaled.max(ts)
        } else {
            ts
        };
        let min_price = round_to_tick(global_low, eff_ts);
        let max_price = round_to_tick(global_high, eff_ts);
        if !min_price.is_finite()
            || !max_price.is_finite()
            || !(max_price - min_price).is_finite()
            || !(min_price - eff_ts * 0.5).is_finite()
            || !(max_price + eff_ts * 0.5).is_finite()
        {
            return Err("Price range overflows tickSize precision".into());
        }
        let num_span = ((max_price - min_price) / eff_ts).round();
        if !num_span.is_finite() || !(0.0..=20_000.0).contains(&num_span) {
            return Err("Price range exceeds bounded tick level count".into());
        }
        let num_levels = num_span as usize + 1;
        let mut buckets: Vec<VolumeProfileRow> = (0..num_levels)
            .map(|i| {
                let price = min_price + i as f64 * eff_ts;
                VolumeProfileRow {
                    price,
                    low: price - eff_ts * 0.5,
                    high: price + eff_ts * 0.5,
                    volume: 0.0,
                    buy_volume: 0.0,
                    sell_volume: 0.0,
                }
            })
            .collect();

        for bar in bars {
            if bar.volume <= 0.0 {
                continue;
            }
            let b_low = round_to_tick(bar.low.min(bar.high), eff_ts);
            let b_high = round_to_tick(bar.low.max(bar.high), eff_ts);
            let start = (((b_low - min_price) / eff_ts).round() as isize)
                .clamp(0, num_levels as isize - 1) as usize;
            let end = (((b_high - min_price) / eff_ts).round() as isize)
                .clamp(start as isize, num_levels as isize - 1) as usize;
            let span = (end - start + 1) as f64;
            let vol_per = bar.volume / span;
            let buy_frac = if bar.close >= bar.open { 0.6 } else { 0.4 };
            let sell_frac = 1.0 - buy_frac;
            for row in &mut buckets[start..=end] {
                row.volume += vol_per;
                row.buy_volume += vol_per * buy_frac;
                row.sell_volume += vol_per * sell_frac;
                if !row.volume.is_finite()
                    || !row.buy_volume.is_finite()
                    || !row.sell_volume.is_finite()
                {
                    return Err("Volume profile bucket volume overflowed to non-finite value".into());
                }
            }
        }
        buckets
    } else {
        if !(global_high - global_low).is_finite() {
            return Err("Price range overflows finite bounds".into());
        }
        let bin_count = bins.unwrap_or(24).clamp(1, 500);
        if global_high <= global_low || bin_count == 1 {
            let mut total = 0.0;
            let mut buy = 0.0;
            let mut sell = 0.0;
            for bar in bars {
                let buy_frac = if bar.close >= bar.open { 0.6 } else { 0.4 };
                total += bar.volume;
                buy += bar.volume * buy_frac;
                sell += bar.volume * (1.0 - buy_frac);
                if !total.is_finite() || !buy.is_finite() || !sell.is_finite() {
                    return Err("Volume profile volume overflowed to non-finite value".into());
                }
            }
            vec![VolumeProfileRow {
                price: global_low + (global_high - global_low) * 0.5,
                low: global_low,
                high: global_high,
                volume: total,
                buy_volume: buy,
                sell_volume: sell,
            }]
        } else {
            let step = (global_high - global_low) / bin_count as f64;
            let mut buckets: Vec<VolumeProfileRow> = (0..bin_count)
                .map(|i| {
                    let low = global_low + i as f64 * step;
                    let high = if i + 1 == bin_count {
                        global_high
                    } else {
                        global_low + (i + 1) as f64 * step
                    };
                    VolumeProfileRow {
                        price: low + (high - low) * 0.5,
                        low,
                        high,
                        volume: 0.0,
                        buy_volume: 0.0,
                        sell_volume: 0.0,
                    }
                })
                .collect();

            for bar in bars {
                if bar.volume <= 0.0 {
                    continue;
                }
                let b_low = bar.low.min(bar.high);
                let b_high = bar.low.max(bar.high);
                let start = (((b_low - global_low) / step).floor() as isize)
                    .clamp(0, bin_count as isize - 1) as usize;
                let end = (((b_high - global_low) / step - 1e-12).floor() as isize)
                    .clamp(start as isize, bin_count as isize - 1) as usize;
                let span = (end - start + 1) as f64;
                let vol_per = bar.volume / span;
                let buy_frac = if bar.close >= bar.open { 0.6 } else { 0.4 };
                let sell_frac = 1.0 - buy_frac;
                for row in &mut buckets[start..=end] {
                    row.volume += vol_per;
                    row.buy_volume += vol_per * buy_frac;
                    row.sell_volume += vol_per * sell_frac;
                    if !row.volume.is_finite()
                        || !row.buy_volume.is_finite()
                        || !row.sell_volume.is_finite()
                    {
                        return Err(
                            "Volume profile bucket volume overflowed to non-finite value".into(),
                        );
                    }
                }
            }
            buckets
        }
    };

    rows.sort_by(|a, b| a.price.total_cmp(&b.price));

    // Retain contiguous range `min_price..=max_price` for parity with `volume-profile.ts`.
    let total_volume: f64 = rows.iter().map(|r| r.volume).sum();
    if !total_volume.is_finite() {
        return Err("Volume profile total volume overflowed to non-finite value".into());
    }
    if total_volume <= 0.0 || rows.is_empty() {
        let fallback_price = rows.first().map(|r| r.price).unwrap_or(0.0);
        return Ok(VolumeProfileResponse {
            poc: fallback_price,
            vah: fallback_price,
            val: fallback_price,
            total_volume: 0.0,
            rows,
        });
    }

    let mut poc_idx = 0;
    let mut max_vol = -1.0;
    for (idx, row) in rows.iter().enumerate() {
        if row.volume > max_vol {
            max_vol = row.volume;
            poc_idx = idx;
        }
    }

    let target = total_volume * pct;
    let mut lower = poc_idx;
    let mut upper = poc_idx;
    let mut current = rows[poc_idx].volume;

    while current < target && (lower > 0 || upper + 1 < rows.len()) {
        let next_up = if upper + 1 < rows.len() {
            rows[upper + 1].volume
        } else {
            -1.0
        };
        let next_down = if lower > 0 {
            rows[lower - 1].volume
        } else {
            -1.0
        };
        if next_up >= next_down && upper + 1 < rows.len() {
            upper += 1;
            current += rows[upper].volume;
        } else if lower > 0 {
            lower -= 1;
            current += rows[lower].volume;
        } else {
            break;
        }
    }

    Ok(VolumeProfileResponse {
        poc: rows[poc_idx].price,
        vah: rows[upper].price,
        val: rows[lower].price,
        total_volume,
        rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vp_bars() -> Vec<OhlcvBar> {
        vec![
            OhlcvBar { time: 1, open: 100.0, high: 105.0, low: 95.0, close: 102.0, volume: 1000.0 },
            OhlcvBar { time: 2, open: 102.0, high: 108.0, low: 100.0, close: 105.0, volume: 2000.0 },
            OhlcvBar { time: 3, open: 105.0, high: 106.0, low: 104.0, close: 105.0, volume: 5000.0 },
            OhlcvBar { time: 4, open: 105.0, high: 110.0, low: 103.0, close: 108.0, volume: 1500.0 },
        ]
    }

    #[test]
    fn computes_tick_snapped_volume_profile_and_value_area() {
        let res = compute_volume_profile(&vp_bars(), None, Some(0.70), Some(1.0)).unwrap();
        assert!((res.poc - 104.0).abs() <= 1e-6);
        assert!((res.vah - 106.0).abs() <= 1e-6);
        assert!((res.val - 103.0).abs() <= 1e-6);
        assert!((res.total_volume - 9500.0).abs() <= 1e-6);
        assert_eq!(res.rows.len(), 16);
    }

    #[test]
    fn computes_binned_volume_profile_and_buy_sell_split() {
        let res = compute_volume_profile(&vp_bars(), Some(15), Some(0.70), None).unwrap();
        assert!((res.total_volume - 9500.0).abs() <= 1e-6);
        assert!(res.val <= res.poc && res.poc <= res.vah);
        let sum_vol: f64 = res.rows.iter().map(|r| r.buy_volume + r.sell_volume).sum();
        assert!((sum_vol - 9500.0).abs() <= 1e-6);
        let sum_buy: f64 = res.rows.iter().map(|r| r.buy_volume).sum();
        assert!((sum_buy - 0.6 * 9500.0).abs() <= 1e-6);
    }

    #[test]
    fn handles_empty_and_flat_bars() {
        let empty = compute_volume_profile(&[], None, None, None).unwrap();
        assert_eq!(empty.total_volume, 0.0);
        assert!(empty.rows.is_empty());

        let flat = compute_volume_profile(
            &[OhlcvBar {
                time: 1,
                open: 100.0,
                high: 100.0,
                low: 100.0,
                close: 100.0,
                volume: 50.0,
            }],
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(flat.rows.len(), 1);
        assert_eq!(flat.poc, 100.0);
        assert_eq!(flat.vah, 100.0);
        assert_eq!(flat.val, 100.0);
    }

    #[test]
    fn rejects_extreme_tick_size_and_overflow_ranges_without_panicking() {
        let huge = vec![OhlcvBar {
            time: 0,
            open: 0.0,
            high: 1e308,
            low: -1e308,
            close: 0.0,
            volume: 100.0,
        }];
        assert!(compute_volume_profile(&huge, None, None, Some(1.0)).is_err());
        assert!(compute_volume_profile(&huge, Some(10), None, None).is_err());
        assert!(compute_volume_profile(&vp_bars(), None, None, Some(1e-308)).is_err());
    }

    #[test]
    fn rejects_non_finite_value_area_pct() {
        assert!(compute_volume_profile(&vp_bars(), Some(10), Some(f64::NAN), None).is_err());
        assert!(compute_volume_profile(&vp_bars(), Some(10), Some(f64::INFINITY), None).is_err());
    }

    #[test]
    fn rejects_overflow_to_non_finite_total_volume() {
        let bars = vec![
            OhlcvBar { time: 1, open: 100.0, high: 102.0, low: 98.0, close: 101.0, volume: 1e308 },
            OhlcvBar { time: 2, open: 100.0, high: 102.0, low: 98.0, close: 101.0, volume: 1e308 },
        ];
        assert!(compute_volume_profile(&bars, Some(10), None, None).is_err());
        assert!(compute_volume_profile(&bars, None, None, Some(1.0)).is_err());
        assert!(compute_volume_profile(&bars, Some(1), None, None).is_err());
    }
}
