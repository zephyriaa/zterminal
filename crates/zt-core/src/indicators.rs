//! Zero-allocation technical indicator engine for OHLCV bar series.

use serde::{Deserialize, Serialize};

/// Floating-point OHLCV candle bar in UTC milliseconds.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OhlcvBar {
    /// Bar open timestamp in UTC milliseconds.
    pub time: i64,
    /// Open price.
    pub open: f64,
    /// High price.
    pub high: f64,
    /// Low price.
    pub low: f64,
    /// Close price.
    pub close: f64,
    /// Traded volume.
    pub volume: f64,
}

/// Supported technical indicator variants.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IndicatorKind {
    /// Simple Moving Average.
    Sma,
    /// Exponential Moving Average.
    Ema,
    /// Weighted Moving Average.
    Wma,
    /// Volume-Weighted Moving Average.
    Vwma,
    /// Session Volume-Weighted Average Price (resets on UTC/offset day boundary).
    Vwap,
    /// Relative Strength Index (Wilder's smoothing).
    Rsi,
    /// Moving Average Convergence Divergence.
    Macd,
    /// Bollinger Bands.
    #[serde(alias = "bb")]
    Bollinger,
    /// Average True Range.
    Atr,
    /// Stochastic Oscillator (%K and %D).
    #[serde(alias = "stochastic")]
    Stoch,
    /// Donchian Channels.
    Donchian,
}

/// Optional per-indicator configuration parameters.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorParams {
    /// Bollinger band standard deviation multiplier (default: 2.0).
    pub multiplier: Option<f64>,
    /// MACD fast EMA period (default: 12).
    pub fast: Option<usize>,
    /// MACD slow EMA period (default: 26).
    pub slow: Option<usize>,
    /// MACD signal EMA period (default: 9).
    pub signal_period: Option<usize>,
    /// Stochastic %K smoothing period (default: 3).
    pub smooth_k: Option<usize>,
    /// Stochastic %D smoothing period (default: 3).
    pub smooth_d: Option<usize>,
    /// Fixed UTC offset in minutes for VWAP daily reset (default: 0).
    pub utc_offset_minutes: Option<i32>,
    /// ATR smoothing mode: `"sma"` (default) or `"rma"` (Wilder's).
    pub smoothing: Option<String>,
}

fn default_period() -> usize {
    14
}

/// Request specification for a single indicator computation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorSpec {
    /// Caller-supplied identifier echoed in the result series.
    pub id: String,
    /// Indicator algorithm to compute.
    pub kind: IndicatorKind,
    /// Lookback window period (defaults to 14 if omitted).
    #[serde(default = "default_period")]
    pub period: usize,
    /// Optional algorithm-specific overrides.
    pub params: Option<IndicatorParams>,
}

/// Single timestamped output point for an indicator series.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorPoint {
    /// Bar timestamp in UTC milliseconds.
    pub time: i64,
    /// Primary series value (`None` during warmup or invalid denominator).
    pub value: Option<f64>,
    /// Upper band (Bollinger / Donchian).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upper: Option<f64>,
    /// Lower band (Bollinger / Donchian).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lower: Option<f64>,
    /// Signal / %D line (MACD / Stochastic).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signal: Option<f64>,
    /// Histogram value (MACD).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub histogram: Option<f64>,
}

/// Output series for one requested indicator.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndicatorSeriesResult {
    /// Identifier matching the input `IndicatorSpec.id`.
    pub id: String,
    /// Computed points aligned 1:1 with input bars.
    pub points: Vec<IndicatorPoint>,
}

/// Top-level response payload for `compute_indicators`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputeIndicatorsResponse {
    /// Computed series in the order of requested `specs`.
    pub results: Vec<IndicatorSeriesResult>,
}

use std::collections::VecDeque;

/// Computes all requested technical indicators over `bars`.
pub fn compute_indicators(
    bars: &[OhlcvBar],
    specs: &[IndicatorSpec],
) -> Result<ComputeIndicatorsResponse, String> {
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

    let mut results = Vec::with_capacity(specs.len());
    for spec in specs {
        let points = compute_single_indicator(bars, spec)?;
        results.push(IndicatorSeriesResult {
            id: spec.id.clone(),
            points,
        });
    }

    Ok(ComputeIndicatorsResponse { results })
}

fn empty_point(time: i64, value: Option<f64>) -> IndicatorPoint {
    IndicatorPoint {
        time,
        value,
        upper: None,
        lower: None,
        signal: None,
        histogram: None,
    }
}

fn compute_single_indicator(
    bars: &[OhlcvBar],
    spec: &IndicatorSpec,
) -> Result<Vec<IndicatorPoint>, String> {
    let params = spec.params.as_ref();
    match spec.kind {
        IndicatorKind::Sma => {
            if spec.period == 0 {
                return Err("SMA period must be >= 1".into());
            }
            compute_sma(bars, spec.period)
        }
        IndicatorKind::Ema => {
            if spec.period == 0 {
                return Err("EMA period must be >= 1".into());
            }
            compute_ema(bars, spec.period)
        }
        IndicatorKind::Wma => {
            if spec.period == 0 {
                return Err("WMA period must be >= 1".into());
            }
            compute_wma(bars, spec.period)
        }
        IndicatorKind::Vwma => {
            if spec.period == 0 {
                return Err("VWMA period must be >= 1".into());
            }
            compute_vwma(bars, spec.period)
        }
        IndicatorKind::Vwap => {
            let offset_mins = params.and_then(|p| p.utc_offset_minutes).unwrap_or(0);
            compute_vwap(bars, offset_mins)
        }
        IndicatorKind::Bollinger => {
            if spec.period == 0 {
                return Err("Bollinger period must be >= 1".into());
            }
            let mult = params.and_then(|p| p.multiplier).unwrap_or(2.0);
            if !mult.is_finite() || mult < 0.0 {
                return Err("Bollinger multiplier must be finite and >= 0".into());
            }
            compute_bollinger(bars, spec.period, mult)
        }
        IndicatorKind::Donchian => {
            if spec.period == 0 {
                return Err("Donchian period must be >= 1".into());
            }
            compute_donchian(bars, spec.period)
        }
        IndicatorKind::Rsi => {
            if spec.period == 0 {
                return Err("RSI period must be >= 1".into());
            }
            compute_rsi(bars, spec.period)
        }
        IndicatorKind::Macd => {
            let fast = params.and_then(|p| p.fast).unwrap_or(12);
            let slow = params.and_then(|p| p.slow).unwrap_or(26);
            let signal = params.and_then(|p| p.signal_period).unwrap_or(9);
            if fast == 0 || slow == 0 || signal == 0 {
                return Err("MACD periods must all be >= 1".into());
            }
            compute_macd(bars, fast, slow, signal)
        }
        IndicatorKind::Atr => {
            if spec.period == 0 {
                return Err("ATR period must be >= 1".into());
            }
            let use_rma = params
                .and_then(|p| p.smoothing.as_deref())
                .is_some_and(|s| s.eq_ignore_ascii_case("rma"));
            compute_atr(bars, spec.period, use_rma)
        }
        IndicatorKind::Stoch => {
            if spec.period == 0 {
                return Err("Stochastic period must be >= 1".into());
            }
            let smooth_k = params.and_then(|p| p.smooth_k).unwrap_or(3);
            let smooth_d = params.and_then(|p| p.smooth_d).unwrap_or(3);
            if smooth_k == 0 || smooth_d == 0 {
                return Err("Stochastic smoothing periods must be >= 1".into());
            }
            compute_stoch(bars, spec.period, smooth_k, smooth_d)
        }
    }
}

fn compute_sma(bars: &[OhlcvBar], period: usize) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let mut sum = 0.0;
    let p_f = period as f64;
    for (i, bar) in bars.iter().enumerate() {
        sum += bar.close;
        if i >= period {
            sum -= bars[i - period].close;
        }
        if !sum.is_finite() {
            return Err("SMA calculation overflowed to non-finite values".into());
        }
        let val = if i + 1 >= period {
            let v = sum / p_f;
            if !v.is_finite() {
                return Err("SMA calculation overflowed to non-finite values".into());
            }
            Some(v)
        } else {
            None
        };
        out.push(empty_point(bar.time, val));
    }
    Ok(out)
}

fn compute_ema(bars: &[OhlcvBar], period: usize) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let k = 2.0 / (period as f64 + 1.0);
    let mut ema = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        ema = if i == 0 {
            bar.close
        } else {
            bar.close * k + ema * (1.0 - k)
        };
        if !ema.is_finite() {
            return Err("EMA calculation overflowed to non-finite values".into());
        }
        out.push(empty_point(bar.time, Some(ema)));
    }
    Ok(out)
}

fn compute_wma(bars: &[OhlcvBar], period: usize) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let p_f = period as f64;
    let denom = p_f * (p_f + 1.0) * 0.5;
    let mut window_sum = 0.0;
    let mut weighted_sum = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        if i < period {
            window_sum += bar.close;
            weighted_sum += (i + 1) as f64 * bar.close;
        } else {
            weighted_sum = weighted_sum - window_sum + p_f * bar.close;
            window_sum = window_sum - bars[i - period].close + bar.close;
        }
        if !window_sum.is_finite() || !weighted_sum.is_finite() {
            return Err("WMA calculation overflowed to non-finite values".into());
        }
        let val = if i + 1 >= period {
            let v = weighted_sum / denom;
            if !v.is_finite() {
                return Err("WMA calculation overflowed to non-finite values".into());
            }
            Some(v)
        } else {
            None
        };
        out.push(empty_point(bar.time, val));
    }
    Ok(out)
}

fn compute_vwma(bars: &[OhlcvBar], period: usize) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let mut pv_sum = 0.0;
    let mut vol_sum = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        pv_sum += bar.close * bar.volume;
        vol_sum += bar.volume;
        if i >= period {
            let old = &bars[i - period];
            pv_sum -= old.close * old.volume;
            vol_sum -= old.volume;
        }
        if !pv_sum.is_finite() || !vol_sum.is_finite() {
            return Err("VWMA calculation overflowed to non-finite values".into());
        }
        let val = if i + 1 >= period && vol_sum > 0.0 {
            let v = pv_sum / vol_sum;
            if !v.is_finite() {
                return Err("VWMA calculation overflowed to non-finite values".into());
            }
            Some(v)
        } else {
            None
        };
        out.push(empty_point(bar.time, val));
    }
    Ok(out)
}

fn compute_vwap(bars: &[OhlcvBar], utc_offset_minutes: i32) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let offset_ms = i64::from(utc_offset_minutes) * 60_000;
    let mut current_day: Option<i64> = None;
    let mut cum_pv = 0.0;
    let mut cum_vol = 0.0;
    for bar in bars {
        let day = bar.time.saturating_add(offset_ms).div_euclid(86_400_000);
        if current_day != Some(day) {
            current_day = Some(day);
            cum_pv = 0.0;
            cum_vol = 0.0;
        }
        let typical = (bar.high + bar.low + bar.close) / 3.0;
        cum_pv += typical * bar.volume;
        cum_vol += bar.volume;
        if !typical.is_finite() || !cum_pv.is_finite() || !cum_vol.is_finite() {
            return Err("VWAP calculation overflowed to non-finite values".into());
        }
        let val = if cum_vol > 0.0 {
            let v = cum_pv / cum_vol;
            if !v.is_finite() {
                return Err("VWAP calculation overflowed to non-finite values".into());
            }
            Some(v)
        } else {
            None
        };
        out.push(empty_point(bar.time, val));
    }
    Ok(out)
}

fn compute_bollinger(
    bars: &[OhlcvBar],
    period: usize,
    multiplier: f64,
) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let mut sum = 0.0;
    let p_f = period as f64;
    for (i, bar) in bars.iter().enumerate() {
        sum += bar.close;
        if i >= period {
            sum -= bars[i - period].close;
        }
        if !sum.is_finite() {
            return Err("Bollinger calculation overflowed to non-finite values".into());
        }
        if i + 1 >= period {
            let mean = sum / p_f;
            let sq_sum: f64 = bars[i + 1 - period..=i]
                .iter()
                .map(|b| {
                    let diff = b.close - mean;
                    diff * diff
                })
                .sum();
            let std_dev = (sq_sum / p_f).sqrt();
            let offset = std_dev * multiplier;
            let upper = mean + offset;
            let lower = mean - offset;
            if !mean.is_finite()
                || !sq_sum.is_finite()
                || !std_dev.is_finite()
                || !upper.is_finite()
                || !lower.is_finite()
            {
                return Err("Bollinger calculation overflowed to non-finite values".into());
            }
            out.push(IndicatorPoint {
                time: bar.time,
                value: Some(mean),
                upper: Some(upper),
                lower: Some(lower),
                signal: None,
                histogram: None,
            });
        } else {
            out.push(empty_point(bar.time, None));
        }
    }
    Ok(out)
}

fn compute_donchian(bars: &[OhlcvBar], period: usize) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    for (i, bar) in bars.iter().enumerate() {
        if i + 1 >= period {
            let window = &bars[i + 1 - period..=i];
            let mut hi = f64::NEG_INFINITY;
            let mut lo = f64::INFINITY;
            for b in window {
                hi = hi.max(b.high);
                lo = lo.min(b.low);
            }
            let mid = 0.5 * hi + 0.5 * lo;
            if !hi.is_finite() || !lo.is_finite() || !mid.is_finite() {
                return Err("Donchian calculation overflowed to non-finite values".into());
            }
            out.push(IndicatorPoint {
                time: bar.time,
                value: Some(mid),
                upper: Some(hi),
                lower: Some(lo),
                signal: None,
                histogram: None,
            });
        } else {
            out.push(empty_point(bar.time, None));
        }
    }
    Ok(out)
}

fn compute_rsi(bars: &[OhlcvBar], period: usize) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    if bars.is_empty() {
        return Ok(out);
    }
    out.push(empty_point(bars[0].time, None));

    let p_f = period as f64;
    let mut sum_gain = 0.0;
    let mut sum_loss = 0.0;
    let mut avg_gain = 0.0;
    let mut avg_loss = 0.0;

    for i in 1..bars.len() {
        let change = bars[i].close - bars[i - 1].close;
        if !change.is_finite() {
            return Err("RSI calculation overflowed to non-finite values".into());
        }
        let gain = change.max(0.0);
        let loss = (-change).max(0.0);

        let val = if i < period {
            sum_gain += gain;
            sum_loss += loss;
            if !sum_gain.is_finite() || !sum_loss.is_finite() {
                return Err("RSI calculation overflowed to non-finite values".into());
            }
            None
        } else if i == period {
            sum_gain += gain;
            sum_loss += loss;
            avg_gain = sum_gain / p_f;
            avg_loss = sum_loss / p_f;
            if !sum_gain.is_finite()
                || !sum_loss.is_finite()
                || !avg_gain.is_finite()
                || !avg_loss.is_finite()
            {
                return Err("RSI calculation overflowed to non-finite values".into());
            }
            let r = rsi_from_avgs(avg_gain, avg_loss);
            if !r.is_finite() {
                return Err("RSI calculation overflowed to non-finite values".into());
            }
            Some(r)
        } else {
            avg_gain = (avg_gain * (p_f - 1.0) + gain) / p_f;
            avg_loss = (avg_loss * (p_f - 1.0) + loss) / p_f;
            if !avg_gain.is_finite() || !avg_loss.is_finite() {
                return Err("RSI calculation overflowed to non-finite values".into());
            }
            let r = rsi_from_avgs(avg_gain, avg_loss);
            if !r.is_finite() {
                return Err("RSI calculation overflowed to non-finite values".into());
            }
            Some(r)
        };
        out.push(empty_point(bars[i].time, val));
    }
    Ok(out)
}

fn rsi_from_avgs(avg_gain: f64, avg_loss: f64) -> f64 {
    if avg_gain == 0.0 && avg_loss == 0.0 {
        50.0
    } else if avg_loss == 0.0 {
        100.0
    } else {
        let rs = avg_gain / avg_loss;
        100.0 - 100.0 / (1.0 + rs)
    }
}

fn compute_macd(
    bars: &[OhlcvBar],
    fast: usize,
    slow: usize,
    signal_period: usize,
) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let k_fast = 2.0 / (fast as f64 + 1.0);
    let k_slow = 2.0 / (slow as f64 + 1.0);
    let k_sig = 2.0 / (signal_period as f64 + 1.0);

    let mut fast_ema = 0.0;
    let mut slow_ema = 0.0;
    let mut sig_ema = 0.0;

    for (i, bar) in bars.iter().enumerate() {
        if i == 0 {
            fast_ema = bar.close;
            slow_ema = bar.close;
            let macd = 0.0;
            sig_ema = macd;
        } else {
            fast_ema = bar.close * k_fast + fast_ema * (1.0 - k_fast);
            slow_ema = bar.close * k_slow + slow_ema * (1.0 - k_slow);
        }
        let macd = fast_ema - slow_ema;
        if i > 0 {
            sig_ema = macd * k_sig + sig_ema * (1.0 - k_sig);
        }
        let hist = macd - sig_ema;
        if !fast_ema.is_finite()
            || !slow_ema.is_finite()
            || !macd.is_finite()
            || !sig_ema.is_finite()
            || !hist.is_finite()
        {
            return Err("MACD calculation overflowed to non-finite values".into());
        }
        out.push(IndicatorPoint {
            time: bar.time,
            value: Some(macd),
            upper: None,
            lower: None,
            signal: Some(sig_ema),
            histogram: Some(hist),
        });
    }
    Ok(out)
}

fn true_range(bars: &[OhlcvBar], i: usize) -> f64 {
    let b = &bars[i];
    let hl = b.high - b.low;
    if i == 0 {
        hl
    } else {
        let prev_c = bars[i - 1].close;
        hl.max((b.high - prev_c).abs()).max((b.low - prev_c).abs())
    }
}

fn compute_atr(
    bars: &[OhlcvBar],
    period: usize,
    use_rma: bool,
) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let p_f = period as f64;
    let mut sum = 0.0;
    let mut rma = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        let tr = true_range(bars, i);
        if !tr.is_finite() {
            return Err("ATR calculation overflowed to non-finite values".into());
        }
        if i < period {
            sum += tr;
            if !sum.is_finite() {
                return Err("ATR calculation overflowed to non-finite values".into());
            }
        }
        let val = if i + 1 < period {
            None
        } else if !use_rma {
            if i >= period {
                sum += tr - true_range(bars, i - period);
                if !sum.is_finite() {
                    return Err("ATR calculation overflowed to non-finite values".into());
                }
            }
            let v = sum / p_f;
            if !v.is_finite() {
                return Err("ATR calculation overflowed to non-finite values".into());
            }
            Some(v)
        } else if i + 1 == period {
            rma = sum / p_f;
            if !rma.is_finite() {
                return Err("ATR calculation overflowed to non-finite values".into());
            }
            Some(rma)
        } else {
            rma = (rma * (p_f - 1.0) + tr) / p_f;
            if !rma.is_finite() {
                return Err("ATR calculation overflowed to non-finite values".into());
            }
            Some(rma)
        };
        out.push(empty_point(bar.time, val));
    }
    Ok(out)
}

fn compute_stoch(
    bars: &[OhlcvBar],
    period: usize,
    smooth_k: usize,
    smooth_d: usize,
) -> Result<Vec<IndicatorPoint>, String> {
    let mut out = Vec::with_capacity(bars.len());
    let mut k_win: VecDeque<f64> = VecDeque::with_capacity(smooth_k.min(bars.len()));
    let mut k_sum = 0.0;
    let mut d_win: VecDeque<f64> = VecDeque::with_capacity(smooth_d.min(bars.len()));
    let mut d_sum = 0.0;

    for (i, bar) in bars.iter().enumerate() {
        if i + 1 < period {
            out.push(empty_point(bar.time, None));
            continue;
        }
        let window = &bars[i + 1 - period..=i];
        let mut hi = f64::NEG_INFINITY;
        let mut lo = f64::INFINITY;
        for b in window {
            hi = hi.max(b.high);
            lo = lo.min(b.low);
        }
        let range = hi - lo;
        let close_offset = bar.close - lo;
        if !range.is_finite() || !close_offset.is_finite() {
            return Err("Stochastic calculation overflowed to non-finite values".into());
        }
        let raw_k = if range > 0.0 {
            (close_offset / range) * 100.0
        } else {
            50.0
        };
        if !raw_k.is_finite() {
            return Err("Stochastic calculation overflowed to non-finite values".into());
        }

        k_win.push_back(raw_k);
        k_sum += raw_k;
        if k_win.len() > smooth_k {
            if let Some(old) = k_win.pop_front() {
                k_sum -= old;
            }
        }
        if !k_sum.is_finite() {
            return Err("Stochastic calculation overflowed to non-finite values".into());
        }

        if k_win.len() < smooth_k {
            out.push(empty_point(bar.time, None));
            continue;
        }

        let k_val = k_sum / smooth_k as f64;
        if !k_val.is_finite() {
            return Err("Stochastic calculation overflowed to non-finite values".into());
        }
        d_win.push_back(k_val);
        d_sum += k_val;
        if d_win.len() > smooth_d {
            if let Some(old) = d_win.pop_front() {
                d_sum -= old;
            }
        }
        if !d_sum.is_finite() {
            return Err("Stochastic calculation overflowed to non-finite values".into());
        }

        let d_val = if d_win.len() == smooth_d {
            let d = d_sum / smooth_d as f64;
            if !d.is_finite() {
                return Err("Stochastic calculation overflowed to non-finite values".into());
            }
            Some(d)
        } else {
            None
        };

        out.push(IndicatorPoint {
            time: bar.time,
            value: Some(k_val),
            upper: None,
            lower: None,
            signal: d_val,
            histogram: None,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_bars() -> Vec<OhlcvBar> {
        vec![
            OhlcvBar {
                time: 1_767_225_600_000,
                open: 100.0,
                high: 105.0,
                low: 98.0,
                close: 102.0,
                volume: 10.0,
            },
            OhlcvBar {
                time: 1_767_268_800_000,
                open: 102.0,
                high: 106.0,
                low: 101.0,
                close: 104.0,
                volume: 20.0,
            },
            OhlcvBar {
                time: 1_767_308_400_000,
                open: 104.0,
                high: 108.0,
                low: 103.0,
                close: 106.0,
                volume: 30.0,
            },
            OhlcvBar {
                time: 1_767_312_000_000,
                open: 106.0,
                high: 110.0,
                low: 104.0,
                close: 108.0,
                volume: 15.0,
            },
            OhlcvBar {
                time: 1_767_355_200_000,
                open: 108.0,
                high: 109.0,
                low: 100.0,
                close: 101.0,
                volume: 25.0,
            },
            OhlcvBar {
                time: 1_767_394_800_000,
                open: 101.0,
                high: 103.0,
                low: 99.0,
                close: 100.0,
                volume: 0.0,
            },
        ]
    }

    fn assert_opt_vec_close(actual: &[Option<f64>], expected: &[Option<f64>], tol: f64) {
        assert_eq!(actual.len(), expected.len());
        for (idx, (a, e)) in actual.iter().zip(expected.iter()).enumerate() {
            match (a, e) {
                (None, None) => {}
                (Some(av), Some(ev)) => {
                    assert!(
                        (av - ev).abs() <= tol,
                        "mismatch at index {idx}: got {av}, expected {ev}"
                    );
                }
                _ => panic!("mismatch at index {idx}: got {a:?}, expected {e:?}"),
            }
        }
    }

    fn spec(id: &str, kind: IndicatorKind, period: usize) -> IndicatorSpec {
        IndicatorSpec {
            id: id.into(),
            kind,
            period,
            params: None,
        }
    }

    #[test]
    fn computes_sma_ema_wma_vwma_vwap_with_parity() {
        let bars = fixture_bars();
        let resp = compute_indicators(
            &bars,
            &[
                spec("sma3", IndicatorKind::Sma, 3),
                spec("ema3", IndicatorKind::Ema, 3),
                spec("wma3", IndicatorKind::Wma, 3),
                spec("vwma3", IndicatorKind::Vwma, 3),
                spec("vwap", IndicatorKind::Vwap, 1),
            ],
        )
        .unwrap();

        let vals = |idx: usize| -> Vec<Option<f64>> {
            resp.results[idx].points.iter().map(|p| p.value).collect()
        };

        assert_opt_vec_close(
            &vals(0),
            &[None, None, Some(104.0), Some(106.0), Some(105.0), Some(103.0)],
            1e-9,
        );
        assert_opt_vec_close(
            &vals(1),
            &[
                Some(102.0),
                Some(103.0),
                Some(104.5),
                Some(106.25),
                Some(103.625),
                Some(101.8125),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &vals(2),
            &[
                None,
                None,
                Some(104.666_666_666_666_67),
                Some(106.666_666_666_666_67),
                Some(104.166_666_666_666_67),
                Some(101.666_666_666_666_67),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &vals(3),
            &[
                None,
                None,
                Some(104.666_666_666_666_67),
                Some(105.846_153_846_153_84),
                Some(104.642_857_142_857_14),
                Some(103.625),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &vals(4),
            &[
                Some(101.666_666_666_666_67),
                Some(103.0),
                Some(104.333_333_333_333_33),
                Some(107.333_333_333_333_33),
                Some(104.833_333_333_333_33),
                Some(104.833_333_333_333_33),
            ],
            1e-9,
        );
    }

    #[test]
    fn computes_bollinger_donchian_rsi_macd_atr_stoch() {
        let bars = fixture_bars();
        let resp = compute_indicators(
            &bars,
            &[
                IndicatorSpec {
                    id: "bb".into(),
                    kind: IndicatorKind::Bollinger,
                    period: 3,
                    params: Some(IndicatorParams {
                        multiplier: Some(2.0),
                        ..Default::default()
                    }),
                },
                spec("donchian", IndicatorKind::Donchian, 3),
                spec("rsi", IndicatorKind::Rsi, 3),
                IndicatorSpec {
                    id: "macd".into(),
                    kind: IndicatorKind::Macd,
                    period: 12,
                    params: Some(IndicatorParams {
                        fast: Some(2),
                        slow: Some(3),
                        signal_period: Some(2),
                        ..Default::default()
                    }),
                },
                spec("atr", IndicatorKind::Atr, 3),
                IndicatorSpec {
                    id: "stoch".into(),
                    kind: IndicatorKind::Stoch,
                    period: 3,
                    params: Some(IndicatorParams {
                        smooth_k: Some(2),
                        smooth_d: Some(2),
                        ..Default::default()
                    }),
                },
            ],
        )
        .unwrap();

        let bb_mid: Vec<Option<f64>> = resp.results[0].points.iter().map(|p| p.value).collect();
        let bb_up: Vec<Option<f64>> = resp.results[0].points.iter().map(|p| p.upper).collect();
        let bb_lo: Vec<Option<f64>> = resp.results[0].points.iter().map(|p| p.lower).collect();
        assert_opt_vec_close(
            &bb_mid,
            &[None, None, Some(104.0), Some(106.0), Some(105.0), Some(103.0)],
            1e-9,
        );
        assert_opt_vec_close(
            &bb_up,
            &[
                None,
                None,
                Some(107.265_986_323_710_9),
                Some(109.265_986_323_710_9),
                Some(110.887_840_577_551_9),
                Some(110.118_052_168_020_88),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &bb_lo,
            &[
                None,
                None,
                Some(100.734_013_676_289_1),
                Some(102.734_013_676_289_1),
                Some(99.112_159_422_448_1),
                Some(95.881_947_831_979_12),
            ],
            1e-9,
        );

        let dc_up: Vec<Option<f64>> = resp.results[1].points.iter().map(|p| p.upper).collect();
        let dc_lo: Vec<Option<f64>> = resp.results[1].points.iter().map(|p| p.lower).collect();
        assert_opt_vec_close(
            &dc_up,
            &[None, None, Some(108.0), Some(110.0), Some(110.0), Some(110.0)],
            1e-9,
        );
        assert_opt_vec_close(
            &dc_lo,
            &[None, None, Some(98.0), Some(101.0), Some(100.0), Some(99.0)],
            1e-9,
        );

        let rsi: Vec<Option<f64>> = resp.results[2].points.iter().map(|p| p.value).collect();
        assert_opt_vec_close(
            &rsi,
            &[
                None,
                None,
                None,
                Some(100.0),
                Some(36.363_636_363_636_36),
                Some(32.0),
            ],
            1e-9,
        );

        let macd_v: Vec<Option<f64>> = resp.results[3].points.iter().map(|p| p.value).collect();
        let macd_s: Vec<Option<f64>> = resp.results[3].points.iter().map(|p| p.signal).collect();
        let macd_h: Vec<Option<f64>> = resp.results[3].points.iter().map(|p| p.histogram).collect();
        assert_opt_vec_close(
            &macd_v,
            &[
                Some(0.0),
                Some(0.333_333_333_333_342_8),
                Some(0.611_111_111_111_114_3),
                Some(0.787_037_037_037_038_1),
                Some(-0.612_654_320_987_644_5),
                Some(-0.808_384_773_662_552_9),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &macd_s,
            &[
                Some(0.0),
                Some(0.222_222_222_222_228_54),
                Some(0.481_481_481_481_485_7),
                Some(0.685_185_185_185_187_2),
                Some(-0.180_041_152_263_367_23),
                Some(-0.598_936_899_862_824_3),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &macd_h,
            &[
                Some(0.0),
                Some(0.111_111_111_111_114_27),
                Some(0.129_629_629_629_628_6),
                Some(0.101_851_851_851_850_86),
                Some(-0.432_613_168_724_277_24),
                Some(-0.209_447_873_799_728_62),
            ],
            1e-9,
        );

        let atr: Vec<Option<f64>> = resp.results[4].points.iter().map(|p| p.value).collect();
        assert_opt_vec_close(
            &atr,
            &[
                None,
                None,
                Some(5.666_666_666_666_667),
                Some(5.333_333_333_333_333),
                Some(6.666_666_666_666_667),
                Some(6.333_333_333_333_333),
            ],
            1e-9,
        );

        let stoch_k: Vec<Option<f64>> = resp.results[5].points.iter().map(|p| p.value).collect();
        let stoch_d: Vec<Option<f64>> = resp.results[5].points.iter().map(|p| p.signal).collect();
        assert_opt_vec_close(
            &stoch_k,
            &[
                None,
                None,
                None,
                Some(78.888_888_888_888_89),
                Some(43.888_888_888_888_886),
                Some(9.545_454_545_454_54),
            ],
            1e-9,
        );
        assert_opt_vec_close(
            &stoch_d,
            &[
                None,
                None,
                None,
                None,
                Some(61.388_888_888_888_886),
                Some(26.717_171_717_171_713),
            ],
            1e-9,
        );
    }

    #[test]
    fn handles_empty_zero_volume_and_invalid_inputs() {
        let empty = compute_indicators(&[], &[spec("sma", IndicatorKind::Sma, 3)]).unwrap();
        assert!(empty.results[0].points.is_empty());

        let zero_vol_bars = vec![
            OhlcvBar { time: 0, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 0.0 },
            OhlcvBar { time: 60_000, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 0.0 },
            OhlcvBar { time: 120_000, open: 10.0, high: 10.0, low: 10.0, close: 10.0, volume: 0.0 },
        ];
        let zero_res = compute_indicators(
            &zero_vol_bars,
            &[
                spec("vwap", IndicatorKind::Vwap, 1),
                spec("vwma", IndicatorKind::Vwma, 3),
                spec("rsi", IndicatorKind::Rsi, 2),
                IndicatorSpec {
                    id: "stoch".into(),
                    kind: IndicatorKind::Stoch,
                    period: 2,
                    params: Some(IndicatorParams {
                        smooth_k: Some(2),
                        smooth_d: Some(2),
                        ..Default::default()
                    }),
                },
                IndicatorSpec {
                    id: "atr_rma".into(),
                    kind: IndicatorKind::Atr,
                    period: 2,
                    params: Some(IndicatorParams {
                        smoothing: Some("rma".into()),
                        ..Default::default()
                    }),
                },
            ],
        )
        .unwrap();
        assert_eq!(zero_res.results[0].points[0].value, None);
        assert_eq!(zero_res.results[1].points[2].value, None);
        assert_eq!(zero_res.results[2].points[2].value, Some(50.0));
        assert_eq!(zero_res.results[3].points[2].value, Some(50.0));
        assert_eq!(zero_res.results[4].points[2].value, Some(0.0));

        // Verify camelCase JSON round-trip with omitted period defaulting to 14
        let parsed_spec: IndicatorSpec =
            serde_json::from_str(r#"{"id":"rsi14","kind":"rsi"}"#).unwrap();
        assert_eq!(parsed_spec.period, 14);

        let mut bad_bars = fixture_bars();
        bad_bars[1].close = f64::NAN;
        assert!(compute_indicators(&bad_bars, &[spec("sma", IndicatorKind::Sma, 3)]).is_err());

        assert!(compute_indicators(&fixture_bars(), &[spec("sma", IndicatorKind::Sma, 0)]).is_err());
    }

    #[test]
    fn wma_does_not_overflow_on_extreme_period() {
        let bars = fixture_bars();
        let resp = compute_indicators(
            &bars,
            &[
                spec("wma_max", IndicatorKind::Wma, usize::MAX),
                spec("wma_5b", IndicatorKind::Wma, 5_000_000_000),
            ],
        )
        .unwrap();
        assert_eq!(resp.results.len(), 2);
        assert!(resp.results[0].points.iter().all(|p| p.value.is_none()));
        assert!(resp.results[1].points.iter().all(|p| p.value.is_none()));
    }

    #[test]
    fn bollinger_rejects_overflow_to_non_finite() {
        let huge_bars = vec![
            OhlcvBar { time: 1, open: 1e308, high: 1e308, low: 1e308, close: 1e308, volume: 10.0 },
            OhlcvBar { time: 2, open: 1e308, high: 1e308, low: 1e308, close: 1e308, volume: 10.0 },
        ];
        assert!(compute_indicators(&huge_bars, &[spec("bb2", IndicatorKind::Bollinger, 2)]).is_err());
    }

    #[test]
    fn stoch_does_not_panic_on_extreme_smoothing_periods() {
        let bars = fixture_bars();
        for (smooth_k, smooth_d) in [
            (usize::MAX, 3),
            (3, usize::MAX),
            (1usize << 62, 2),
        ] {
            let resp = compute_indicators(
                &bars,
                &[IndicatorSpec {
                    id: "stoch_extreme".into(),
                    kind: IndicatorKind::Stoch,
                    period: 3,
                    params: Some(IndicatorParams {
                        smooth_k: Some(smooth_k),
                        smooth_d: Some(smooth_d),
                        ..Default::default()
                    }),
                }],
            )
            .unwrap();
            assert_eq!(resp.results[0].points.len(), bars.len());
            for pt in &resp.results[0].points {
                assert!(pt.signal.is_none());
                if smooth_k > bars.len() {
                    assert!(pt.value.is_none());
                } else if let Some(v) = pt.value {
                    assert!(v.is_finite());
                }
            }
        }
    }

    #[test]
    fn indicators_never_emit_non_finite_values_on_extreme_finite_bars() {
        let alternating = vec![
            OhlcvBar { time: 1, open: -1e308, high: -1e308, low: -1e308, close: -1e308, volume: 1e308 },
            OhlcvBar { time: 2, open: 1e308, high: 1e308, low: 1e308, close: 1e308, volume: 1e308 },
            OhlcvBar { time: 3, open: -1e308, high: 1e308, low: -1e308, close: -1e308, volume: 1e308 },
        ];
        let max_then_normal = vec![
            OhlcvBar { time: 1, open: f64::MAX, high: f64::MAX, low: f64::MAX, close: f64::MAX, volume: f64::MAX },
            OhlcvBar { time: 2, open: f64::MAX, high: f64::MAX, low: f64::MAX, close: f64::MAX, volume: f64::MAX },
            OhlcvBar { time: 3, open: 100.0, high: 100.0, low: 100.0, close: 100.0, volume: 100.0 },
        ];

        let all_specs = vec![
            spec("sma", IndicatorKind::Sma, 2),
            spec("ema", IndicatorKind::Ema, 2),
            spec("wma", IndicatorKind::Wma, 2),
            spec("vwma", IndicatorKind::Vwma, 2),
            spec("vwap", IndicatorKind::Vwap, 2),
            spec("rsi", IndicatorKind::Rsi, 2),
            IndicatorSpec {
                id: "macd".into(),
                kind: IndicatorKind::Macd,
                period: 12,
                params: Some(IndicatorParams {
                    fast: Some(2),
                    slow: Some(3),
                    signal_period: Some(2),
                    ..Default::default()
                }),
            },
            spec("bb", IndicatorKind::Bollinger, 2),
            spec("atr", IndicatorKind::Atr, 2),
            IndicatorSpec {
                id: "atr_rma".into(),
                kind: IndicatorKind::Atr,
                period: 2,
                params: Some(IndicatorParams {
                    smoothing: Some("rma".into()),
                    ..Default::default()
                }),
            },
            IndicatorSpec {
                id: "stoch".into(),
                kind: IndicatorKind::Stoch,
                period: 2,
                params: Some(IndicatorParams {
                    smooth_k: Some(2),
                    smooth_d: Some(2),
                    ..Default::default()
                }),
            },
            spec("donchian", IndicatorKind::Donchian, 2),
        ];

        for dataset in [&alternating, &max_then_normal] {
            for s in &all_specs {
                if let Ok(resp) = compute_indicators(dataset, std::slice::from_ref(s)) {
                    for pt in &resp.results[0].points {
                        for v in [pt.value, pt.upper, pt.lower, pt.signal, pt.histogram]
                            .into_iter()
                            .flatten()
                        {
                            assert!(
                                v.is_finite(),
                                "indicator {} produced non-finite value {v} on extreme bars",
                                s.id
                            );
                        }
                    }
                }
            }
        }
    }
}
