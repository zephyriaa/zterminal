//! Session open levels (`dOpen`, `wOpen`, `mOpen`, `PDH`, `PDL`, `nPOC`) from OHLCV bars.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::indicators::OhlcvBar;

const MS_PER_DAY: i64 = 86_400_000;
const MS_PER_MINUTE: i64 = 60_000;

/// Kind of structural session level.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum OpenLevelKind {
    /// Current day open.
    #[serde(rename = "dOpen")]
    DOpen,
    /// Current ISO week (Monday 00:00) open.
    #[serde(rename = "wOpen")]
    WOpen,
    /// Current calendar month open.
    #[serde(rename = "mOpen")]
    MOpen,
    /// Previous completed day high.
    #[serde(rename = "pdh")]
    Pdh,
    /// Previous completed day low.
    #[serde(rename = "pdl")]
    Pdl,
    /// Previous completed day volume-weighted point of control (untested = naked).
    #[serde(rename = "npoc")]
    Npoc,
}

/// Horizontal structural price level projected onto the chart.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLevel {
    /// Structural level identifier.
    pub kind: OpenLevelKind,
    /// Short display label.
    pub label: String,
    /// Price level.
    pub price: f64,
    /// Start bar timestamp (UTC ms).
    pub start_time: i64,
    /// Whether price in the current session has already traded through this level.
    pub tested: bool,
}

/// Converts civil days since Unix epoch (1970-01-01) to `(year, month, day)`.
fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

fn day_key(ts_ms: i64, offset_ms: i64) -> i64 {
    ts_ms.saturating_add(offset_ms).div_euclid(MS_PER_DAY)
}

fn week_key(day: i64) -> i64 {
    // 1970-01-01 was Thursday (index 3 if Monday=0).
    let monday_offset = (day + 3).rem_euclid(7);
    day - monday_offset
}

fn month_key(day: i64) -> (i64, u32) {
    let (y, m, _) = civil_from_days(day);
    (y, m)
}

fn compute_session_poc(bars: &[OhlcvBar]) -> Option<f64> {
    if bars.is_empty() {
        return None;
    }
    let mut min_low = f64::INFINITY;
    let mut max_high = f64::NEG_INFINITY;
    let mut total_vol = 0.0_f64;
    for bar in bars {
        if !bar.high.is_finite() || !bar.low.is_finite() || !bar.volume.is_finite() {
            continue;
        }
        if bar.low < min_low {
            min_low = bar.low;
        }
        if bar.high > max_high {
            max_high = bar.high;
        }
        if bar.volume > 0.0 {
            total_vol += bar.volume;
        }
    }
    if total_vol <= 0.0 || !min_low.is_finite() || !max_high.is_finite() {
        return None;
    }
    let span = max_high - min_low;
    if span <= f64::EPSILON {
        return Some(min_low);
    }
    const BINS: usize = 32;
    let step = span / BINS as f64;
    let mut buckets = [0.0_f64; BINS];
    for bar in bars {
        if !bar.volume.is_finite() || bar.volume <= 0.0 {
            continue;
        }
        let tp = (bar.high + bar.low + bar.close) / 3.0;
        if !tp.is_finite() {
            continue;
        }
        let idx = (((tp - min_low) / step).floor() as isize).clamp(0, (BINS - 1) as isize) as usize;
        buckets[idx] += bar.volume;
    }
    let (best_idx, _) = buckets
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(b.1))?;
    Some(min_low + (best_idx as f64 + 0.5) * step)
}

/// Computes `dOpen`, `wOpen`, `mOpen`, `PDH`, `PDL`, and previous-session `nPOC`.
pub fn compute_open_levels(bars: &[OhlcvBar], utc_offset_minutes: i32) -> Vec<OpenLevel> {
    if bars.is_empty() {
        return Vec::new();
    }
    let valid: Vec<OhlcvBar> = bars
        .iter()
        .copied()
        .filter(|b| {
            b.open.is_finite()
                && b.high.is_finite()
                && b.low.is_finite()
                && b.close.is_finite()
                && b.volume.is_finite()
        })
        .collect();
    if valid.is_empty() {
        return Vec::new();
    }

    let offset_ms = i64::from(utc_offset_minutes.clamp(-720, 840)) * MS_PER_MINUTE;
    let last = *valid.last().unwrap();
    let cur_day = day_key(last.time, offset_ms);
    let cur_week = week_key(cur_day);
    let cur_month = month_key(cur_day);

    let mut levels = Vec::with_capacity(6);
    let mut by_day: BTreeMap<i64, Vec<OhlcvBar>> = BTreeMap::new();
    let mut week_open: Option<&OhlcvBar> = None;
    let mut month_open: Option<&OhlcvBar> = None;

    for bar in &valid {
        let d = day_key(bar.time, offset_ms);
        by_day.entry(d).or_default().push(*bar);
        if week_open.is_none() && week_key(d) == cur_week {
            week_open = Some(bar);
        }
        if month_open.is_none() && month_key(d) == cur_month {
            month_open = Some(bar);
        }
    }

    let cur_day_bars = by_day.get(&cur_day);
    if let Some(day_bars) = cur_day_bars {
        if let Some(first) = day_bars.first() {
            levels.push(OpenLevel {
                kind: OpenLevelKind::DOpen,
                label: "dOpen".into(),
                price: first.open,
                start_time: first.time,
                tested: false,
            });
        }
    }
    if let Some(bar) = week_open {
        levels.push(OpenLevel {
            kind: OpenLevelKind::WOpen,
            label: "wOpen".into(),
            price: bar.open,
            start_time: bar.time,
            tested: false,
        });
    }
    if let Some(bar) = month_open {
        levels.push(OpenLevel {
            kind: OpenLevelKind::MOpen,
            label: "mOpen".into(),
            price: bar.open,
            start_time: bar.time,
            tested: false,
        });
    }

    // Current session high/low to mark PDH/PDL/nPOC as tested once visited.
    let (cur_low, cur_high) = match cur_day_bars {
        Some(list) => list.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), b| {
            (lo.min(b.low), hi.max(b.high))
        }),
        None => (last.low, last.high),
    };

    if let Some((&_prev_day, prev_bars)) = by_day.range(..cur_day).next_back() {
        if let Some(first_prev) = prev_bars.first() {
            let (prev_low, prev_high) = prev_bars
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), b| {
                    (lo.min(b.low), hi.max(b.high))
                });
            if prev_high.is_finite() {
                levels.push(OpenLevel {
                    kind: OpenLevelKind::Pdh,
                    label: "PDH".into(),
                    price: prev_high,
                    start_time: first_prev.time,
                    tested: cur_high >= prev_high,
                });
            }
            if prev_low.is_finite() {
                levels.push(OpenLevel {
                    kind: OpenLevelKind::Pdl,
                    label: "PDL".into(),
                    price: prev_low,
                    start_time: first_prev.time,
                    tested: cur_low <= prev_low,
                });
            }
            if let Some(poc) = compute_session_poc(prev_bars) {
                let tested = cur_low <= poc && cur_high >= poc;
                levels.push(OpenLevel {
                    kind: OpenLevelKind::Npoc,
                    label: "nPOC".into(),
                    price: poc,
                    start_time: first_prev.time,
                    tested,
                });
            }
        }
    }

    levels
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(time: i64, o: f64, h: f64, l: f64, c: f64, v: f64) -> OhlcvBar {
        OhlcvBar {
            time,
            open: o,
            high: h,
            low: l,
            close: c,
            volume: v,
        }
    }

    #[test]
    fn computes_daily_weekly_monthly_opens_and_prev_day_levels() {
        // 2025-01-05 (Sun) and 2025-01-06 (Mon)
        let sun = 1_736_035_200_000_i64;
        let mon = sun + MS_PER_DAY;
        let bars = vec![
            bar(sun, 95_000.0, 96_000.0, 94_000.0, 95_500.0, 10.0),
            bar(sun + 3_600_000, 95_500.0, 95_700.0, 95_200.0, 95_500.0, 90.0),
            bar(mon, 96_100.0, 96_500.0, 95_900.0, 96_200.0, 20.0),
        ];
        let levels = compute_open_levels(&bars, 0);
        let find = |kind: OpenLevelKind| levels.iter().find(|l| l.kind == kind).unwrap();

        assert_eq!(find(OpenLevelKind::DOpen).price, 96_100.0);
        assert_eq!(find(OpenLevelKind::WOpen).price, 96_100.0);
        assert_eq!(find(OpenLevelKind::MOpen).price, 95_000.0);
        assert_eq!(find(OpenLevelKind::Pdh).price, 96_000.0);
        assert!(find(OpenLevelKind::Pdh).tested);
        assert_eq!(find(OpenLevelKind::Pdl).price, 94_000.0);
        assert!(!find(OpenLevelKind::Pdl).tested);
        let npoc = find(OpenLevelKind::Npoc);
        assert!(!npoc.tested);
        assert!(npoc.price > 95_200.0 && npoc.price < 95_800.0);
    }

    #[test]
    fn empty_bars_yield_empty_levels() {
        assert!(compute_open_levels(&[], 0).is_empty());
    }

    #[test]
    fn marks_npoc_tested_when_current_session_trades_through() {
        let day1 = 1_736_035_200_000_i64;
        let day2 = day1 + MS_PER_DAY;
        let bars = vec![
            bar(day1, 100.0, 102.0, 98.0, 100.0, 100.0),
            bar(day2, 103.0, 104.0, 99.0, 101.0, 50.0),
        ];
        let levels = compute_open_levels(&bars, 0);
        let npoc = levels.iter().find(|l| l.kind == OpenLevelKind::Npoc).unwrap();
        assert!(npoc.tested);
    }
}
