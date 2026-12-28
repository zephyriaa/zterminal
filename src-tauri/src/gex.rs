use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

const INV_SQRT_2PI: f64 = 0.3989422804014327;
const MS_PER_DAY: f64 = 86_400_000.0;
const MS_PER_YEAR: f64 = 365.25 * MS_PER_DAY;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum DealerConvention {
    #[default]
    #[serde(rename = "DEALER_LONG_CALLS_SHORT_PUTS")]
    LongCallsShortPuts,
    #[serde(rename = "DEALER_SHORT_ALL")]
    ShortAll,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OptionType {
    Call,
    Put,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OptionContractInput {
    pub strike: f64,
    pub option_type: OptionType,
    pub open_interest: f64,
    pub mark_iv: f64,
    pub time_to_expiry_years: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GexStrikeRow {
    pub strike: f64,
    pub call_gex: f64,
    pub put_gex: f64,
    pub net_gex: f64,
    pub call_oi: f64,
    pub put_oi: f64,
    #[serde(default)]
    pub call_dex: f64,
    #[serde(default)]
    pub put_dex: f64,
    #[serde(default)]
    pub net_dex: f64,
    #[serde(default)]
    pub avg_iv: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IvTermPoint {
    pub expiry_ms: u64,
    pub dte_days: f64,
    pub atm_iv: f64,
    pub total_oi: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZeroGammaZone {
    pub low: f64,
    pub high: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeribitGexProfile {
    pub currency: String,
    pub spot_price: f64,
    pub total_net_gex: f64,
    pub call_wall_strike: f64,
    pub put_wall_strike: f64,
    pub gamma_flip_price: Option<f64>,
    pub zero_gamma_zone: Option<ZeroGammaZone>,
    pub strikes: Vec<GexStrikeRow>,
    pub contract_count: usize,
    pub fetched_at_ms: u64,
    pub total_call_gex: f64,
    pub total_put_gex: f64,
    pub total_gross_gamma: f64,
    pub dealer_convention: DealerConvention,
    #[serde(default)]
    pub total_net_dex: f64,
    #[serde(default)]
    pub max_pain_strike: Option<f64>,
    #[serde(default)]
    pub iv_skew_25d: Option<f64>,
    #[serde(default)]
    pub term_structure: Vec<IvTermPoint>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParsedDeribitInstrument {
    pub currency: String,
    pub strike: f64,
    pub option_type: OptionType,
    pub expiry_ms: u64,
}

pub fn normal_pdf(x: f64) -> f64 {
    if !x.is_finite() || x.abs() > 40.0 {
        0.0
    } else {
        INV_SQRT_2PI * (-0.5 * x * x).exp()
    }
}

pub fn normal_cdf(x: f64) -> f64 {
    if !x.is_finite() {
        return if x.is_sign_positive() { 1.0 } else { 0.0 };
    }
    if x > 37.0 {
        return 1.0;
    }
    if x < -37.0 {
        return 0.0;
    }
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let abs_x = x.abs() / std::f64::consts::SQRT_2;
    let t = 1.0 / (1.0 + 0.327_591_1 * abs_x);
    let poly = ((((1.061_405_429 * t - 1.453_152_027) * t + 1.421_413_741) * t
        - 0.284_496_736)
        * t
        + 0.254_829_592)
        * t;
    let y = 1.0 - poly * (-abs_x * abs_x).exp();
    0.5 * (1.0 + sign * y)
}

pub fn calculate_d1(spot: f64, strike: f64, t: f64, sigma: f64, r: f64) -> f64 {
    if !spot.is_finite()
        || !strike.is_finite()
        || !t.is_finite()
        || !sigma.is_finite()
        || !r.is_finite()
        || spot <= 0.0
        || strike <= 0.0
        || t <= 1e-6
        || sigma <= 1e-4
    {
        return 0.0;
    }
    let denom = sigma * t.sqrt();
    if denom <= 1e-7 {
        return 0.0;
    }
    ((spot / strike).ln() + (r + 0.5 * sigma * sigma) * t) / denom
}

pub fn calculate_gamma(spot: f64, strike: f64, t: f64, sigma: f64, r: f64) -> f64 {
    if !spot.is_finite()
        || !strike.is_finite()
        || !t.is_finite()
        || !sigma.is_finite()
        || !r.is_finite()
        || spot <= 0.0
        || strike <= 0.0
        || t <= 1e-6
        || sigma <= 1e-4
    {
        return 0.0;
    }
    let denom = spot * sigma * t.sqrt();
    if denom <= 1e-7 {
        return 0.0;
    }
    let d1 = calculate_d1(spot, strike, t, sigma, r);
    normal_pdf(d1) / denom
}

#[allow(dead_code)]
pub fn calculate_delta(
    spot: f64,
    strike: f64,
    t: f64,
    sigma: f64,
    r: f64,
    option_type: OptionType,
) -> f64 {
    if !spot.is_finite()
        || !strike.is_finite()
        || !t.is_finite()
        || !sigma.is_finite()
        || spot <= 0.0
        || strike <= 0.0
    {
        return 0.0;
    }
    if t <= 1e-6 || sigma <= 1e-4 {
        return match option_type {
            OptionType::Call => {
                if spot >= strike {
                    1.0
                } else {
                    0.0
                }
            }
            OptionType::Put => {
                if spot <= strike {
                    -1.0
                } else {
                    0.0
                }
            }
        };
    }
    let d1 = calculate_d1(spot, strike, t, sigma, r);
    match option_type {
        OptionType::Call => normal_cdf(d1),
        OptionType::Put => normal_cdf(d1) - 1.0,
    }
}

fn calculate_dollar_gamma(gamma: f64, open_interest: f64, spot_price: f64) -> f64 {
    if !gamma.is_finite()
        || !open_interest.is_finite()
        || !spot_price.is_finite()
        || gamma <= 0.0
        || open_interest <= 0.0
        || spot_price <= 0.0
    {
        return 0.0;
    }
    gamma * open_interest * spot_price * spot_price * 0.01
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return None;
    }
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

pub fn parse_deribit_instrument(name: &str) -> Option<ParsedDeribitInstrument> {
    let mut parts = name.trim().split('-');
    let asset = parts.next()?;
    let date_str = parts.next()?;
    let strike_str = parts.next()?;
    let type_str = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let currency = match asset.to_ascii_uppercase().as_str() {
        "BTC" => "BTC".to_string(),
        "ETH" => "ETH".to_string(),
        _ => return None,
    };

    let option_type = match type_str.to_ascii_uppercase().as_str() {
        "C" => OptionType::Call,
        "P" => OptionType::Put,
        _ => return None,
    };

    let strike: f64 = strike_str.parse().ok()?;
    if !strike.is_finite() || strike <= 0.0 {
        return None;
    }

    if date_str.len() != 6 && date_str.len() != 7 {
        return None;
    }
    let split_day = date_str.len() - 5;
    let day_str = date_str.get(..split_day)?;
    let month_raw = date_str.get(split_day..split_day + 3)?;
    let year_str = date_str.get(split_day + 3..)?;
    if !day_str.bytes().all(|b| b.is_ascii_digit())
        || !year_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let day: u32 = day_str.parse().ok()?;
    let month_str = month_raw.to_ascii_uppercase();
    let short_year: i64 = year_str.parse().ok()?;
    let month = match month_str.as_str() {
        "JAN" => 1,
        "FEB" => 2,
        "MAR" => 3,
        "APR" => 4,
        "MAY" => 5,
        "JUN" => 6,
        "JUL" => 7,
        "AUG" => 8,
        "SEP" => 9,
        "OCT" => 10,
        "NOV" => 11,
        "DEC" => 12,
        _ => return None,
    };

    let year = 2000 + short_year;
    let days = days_from_civil(year, month, day)?;
    if days < 0 {
        return None;
    }
    let expiry_ms = (days as u64) * 86_400_000 + 8 * 3_600_000;

    Some(ParsedDeribitInstrument {
        currency,
        strike,
        option_type,
        expiry_ms,
    })
}

pub fn parse_deribit_book_summary(
    payload: &serde_json::Value,
    now_ms: u64,
    max_dte_days: Option<f64>,
) -> Result<(f64, Vec<OptionContractInput>), String> {
    if let Some(days) = max_dte_days {
        if !days.is_finite() || days <= 0.0 {
            return Err("maxDteDays must be finite and > 0".into());
        }
    }

    let items = payload
        .get("result")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| "Invalid Deribit book summary payload: missing result array".to_string())?;

    let mut index_price = 0.0;
    let mut contracts = Vec::new();

    for item in items {
        let underlying = item
            .get("underlying_price")
            .and_then(serde_json::Value::as_f64)
            .or_else(|| {
                item.get("estimated_delivery_price")
                    .and_then(serde_json::Value::as_f64)
            })
            .unwrap_or(0.0);

        if index_price <= 0.0 && underlying.is_finite() && underlying > 0.0 {
            index_price = underlying;
        }

        let Some(name) = item
            .get("instrument_name")
            .and_then(serde_json::Value::as_str)
        else {
            continue;
        };
        let Some(parsed) = parse_deribit_instrument(name) else {
            continue;
        };

        if let Some(max_days) = max_dte_days {
            if parsed.expiry_ms <= now_ms {
                continue;
            }
            let dte_days = (parsed.expiry_ms - now_ms) as f64 / MS_PER_DAY;
            if dte_days > max_days {
                continue;
            }
        }

        let open_interest = item
            .get("open_interest")
            .and_then(serde_json::Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(0.0);
        if open_interest <= 0.0 {
            continue;
        }

        let raw_iv = item
            .get("mark_iv")
            .and_then(serde_json::Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .or_else(|| {
                let bid = item.get("bid_iv").and_then(serde_json::Value::as_f64)?;
                let ask = item.get("ask_iv").and_then(serde_json::Value::as_f64)?;
                if bid.is_finite() && ask.is_finite() && bid > 0.0 && ask > 0.0 {
                    Some(0.5 * bid + 0.5 * ask)
                } else {
                    None
                }
            })
            .unwrap_or(0.0);

        let time_to_expiry_years = if parsed.expiry_ms > now_ms {
            (parsed.expiry_ms - now_ms) as f64 / MS_PER_YEAR
        } else {
            0.0
        };

        contracts.push(OptionContractInput {
            strike: parsed.strike,
            option_type: parsed.option_type,
            open_interest,
            mark_iv: raw_iv / 100.0,
            time_to_expiry_years,
        });
    }

    if index_price <= 0.0 {
        return Err("Deribit book summary did not contain a positive underlying price".into());
    }

    Ok((index_price, contracts))
}

fn net_gex_at_spot(
    spot: f64,
    contracts: &[OptionContractInput],
    convention: DealerConvention,
) -> f64 {
    let mut net = 0.0;
    for c in contracts {
        let gamma = calculate_gamma(spot, c.strike, c.time_to_expiry_years, c.mark_iv, 0.0);
        let dollar_gex = calculate_dollar_gamma(gamma, c.open_interest, spot);
        match (convention, c.option_type) {
            (DealerConvention::LongCallsShortPuts, OptionType::Call) => net += dollar_gex,
            (DealerConvention::LongCallsShortPuts, OptionType::Put) => net -= dollar_gex,
            (DealerConvention::ShortAll, _) => net -= dollar_gex,
        }
    }
    net
}

fn find_gamma_flip_price(
    spot_price: f64,
    contracts: &[OptionContractInput],
    convention: DealerConvention,
) -> Option<f64> {
    if contracts.is_empty() || !spot_price.is_finite() || spot_price <= 0.0 {
        return None;
    }

    let mut low = spot_price * 0.35;
    let mut high = spot_price * 2.5;
    if !low.is_finite() || !high.is_finite() {
        return None;
    }
    let mut f_low = net_gex_at_spot(low, contracts, convention);
    let f_high = net_gex_at_spot(high, contracts, convention);
    if !f_low.is_finite() || !f_high.is_finite() {
        return None;
    }

    let mut max_abs = f_low.abs().max(f_high.abs());
    if !(f_low * f_high < 0.0 && max_abs > 1e-9) {
        let steps = 10;
        let step = (high - low) / steps as f64;
        if !step.is_finite() {
            return None;
        }
        let mut found = false;
        let mut prev_x = low;
        let mut prev_f = f_low;
        for i in 1..=steps {
            let x = low + step * i as f64;
            let fx = net_gex_at_spot(x, contracts, convention);
            if !fx.is_finite() {
                return None;
            }
            max_abs = max_abs.max(fx.abs());
            if prev_f != 0.0 && fx != 0.0 && prev_f * fx < 0.0 {
                low = prev_x;
                high = x;
                f_low = prev_f;
                found = true;
                break;
            }
            if fx != 0.0 {
                prev_x = x;
                prev_f = fx;
            }
        }
        if !found || max_abs <= 1e-9 {
            return None;
        }
    }

    let tolerance = (spot_price * 0.0001).max(0.5);
    for _ in 0..35 {
        let mid = 0.5 * low + 0.5 * high;
        if !mid.is_finite() {
            return None;
        }
        if (high - low) < tolerance {
            let rounded = (mid * 100.0).round() / 100.0;
            return rounded.is_finite().then_some(rounded);
        }
        let f_mid = net_gex_at_spot(mid, contracts, convention);
        if !f_mid.is_finite() {
            return None;
        }
        if f_mid.abs() < 1e-5 {
            let rounded = (mid * 100.0).round() / 100.0;
            return rounded.is_finite().then_some(rounded);
        }
        if f_low * f_mid < 0.0 {
            high = mid;
        } else {
            low = mid;
            f_low = f_mid;
        }
    }

    let final_mid = 0.5 * low + 0.5 * high;
    let rounded = (final_mid * 100.0).round() / 100.0;
    rounded.is_finite().then_some(rounded)
}

#[derive(Clone, Copy, Debug)]
struct StrikeKey(f64);

impl StrikeKey {
    fn new(strike: f64) -> Self {
        Self(if strike == 0.0 { 0.0 } else { strike })
    }
}

impl PartialEq for StrikeKey {
    fn eq(&self, other: &Self) -> bool {
        self.0.total_cmp(&other.0) == std::cmp::Ordering::Equal
    }
}

impl Eq for StrikeKey {}

impl PartialOrd for StrikeKey {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for StrikeKey {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&other.0)
    }
}

pub(crate) fn validate_option_contracts(contracts: &[OptionContractInput]) -> Result<(), String> {
    for (idx, c) in contracts.iter().enumerate() {
        if !c.strike.is_finite()
            || c.strike <= 0.0
            || !c.open_interest.is_finite()
            || c.open_interest < 0.0
            || !c.mark_iv.is_finite()
            || c.mark_iv < 0.0
            || !c.time_to_expiry_years.is_finite()
            || c.time_to_expiry_years < 0.0
        {
            return Err(format!("Contract at index {idx} has invalid numeric fields"));
        }
    }
    Ok(())
}

pub fn compute_gex_profile(
    currency: &str,
    spot_price: f64,
    contracts: &[OptionContractInput],
    convention: DealerConvention,
    fetched_at_ms: u64,
) -> Result<DeribitGexProfile, String> {
    if !spot_price.is_finite() || spot_price <= 0.0 {
        return Err("Spot price must be finite and > 0".into());
    }
    validate_option_contracts(contracts)?;

    #[derive(Default)]
    struct StrikeAcc {
        call_gex: f64,
        put_gex: f64,
        call_oi: f64,
        put_oi: f64,
        call_dex: f64,
        put_dex: f64,
        iv_sum: f64,
        iv_weight: f64,
    }

    let mut by_strike: BTreeMap<StrikeKey, StrikeAcc> = BTreeMap::new();
    let mut total_call_gex = 0.0;
    let mut total_put_gex = 0.0;
    let mut total_call_dex = 0.0;
    let mut total_put_dex = 0.0;
    let mut best_call_25: Option<(f64, f64)> = None; // (dist_from_0.25, iv)
    let mut best_put_25: Option<(f64, f64)> = None;
    // Key by expiry rounded to nearest day (DTE days * 10) for term structure.
    let mut term_acc: BTreeMap<u64, (f64, f64, f64)> = BTreeMap::new(); // (atm_dist, atm_iv, total_oi)

    for c in contracts {
        let gamma = calculate_gamma(spot_price, c.strike, c.time_to_expiry_years, c.mark_iv, 0.0);
        let dollar_gex = calculate_dollar_gamma(gamma, c.open_interest, spot_price);
        let delta = calculate_delta(spot_price, c.strike, c.time_to_expiry_years, c.mark_iv, 0.0, c.option_type);
        let dollar_dex = delta * c.open_interest * spot_price;
        if !gamma.is_finite() || !dollar_gex.is_finite() {
            return Err("GEX calculation overflowed to non-finite values".into());
        }
        let acc = by_strike.entry(StrikeKey::new(c.strike)).or_default();
        if c.mark_iv > 0.0 && c.open_interest > 0.0 && dollar_dex.is_finite() {
            acc.iv_sum += c.mark_iv * c.open_interest;
            acc.iv_weight += c.open_interest;
            let dte_days = c.time_to_expiry_years * 365.25;
            if dte_days >= 0.05 {
                let key = dte_days.round() as u64;
                let atm_dist = (c.strike - spot_price).abs() / spot_price;
                let entry = term_acc.entry(key).or_insert((f64::INFINITY, c.mark_iv, 0.0));
                entry.2 += c.open_interest;
                if atm_dist < entry.0 {
                    entry.0 = atm_dist;
                    entry.1 = c.mark_iv;
                }
            }
        }

        match c.option_type {
            OptionType::Call => {
                acc.call_gex += dollar_gex;
                acc.call_oi += c.open_interest;
                if dollar_dex.is_finite() {
                    acc.call_dex += dollar_dex;
                    total_call_dex += dollar_dex;
                }
                total_call_gex += dollar_gex;
                if c.mark_iv > 0.0 && c.time_to_expiry_years > 1e-4 {
                    let dist = (delta - 0.25).abs();
                    if dist <= 0.15 && best_call_25.is_none_or(|(d, _)| dist < d) {
                        best_call_25 = Some((dist, c.mark_iv));
                    }
                }
            }
            OptionType::Put => {
                acc.put_gex += dollar_gex;
                acc.put_oi += c.open_interest;
                if dollar_dex.is_finite() {
                    acc.put_dex += dollar_dex;
                    total_put_dex += dollar_dex;
                }
                total_put_gex += dollar_gex;
                if c.mark_iv > 0.0 && c.time_to_expiry_years > 1e-4 {
                    let dist = (delta + 0.25).abs();
                    if dist <= 0.15 && best_put_25.is_none_or(|(d, _)| dist < d) {
                        best_put_25 = Some((dist, c.mark_iv));
                    }
                }
            }
        }
        if !acc.call_gex.is_finite()
            || !acc.put_gex.is_finite()
            || !acc.call_oi.is_finite()
            || !acc.put_oi.is_finite()
            || !total_call_gex.is_finite()
            || !total_put_gex.is_finite()
        {
            return Err("GEX aggregation overflowed to non-finite values".into());
        }
    }

    let mut strikes = Vec::with_capacity(by_strike.len());
    let mut max_call_oi = -1.0;
    let mut call_wall_strike = 0.0;
    let mut max_put_oi = -1.0;
    let mut put_wall_strike = 0.0;

    for (StrikeKey(strike), acc) in by_strike {
        if acc.call_oi > max_call_oi {
            max_call_oi = acc.call_oi;
            call_wall_strike = strike;
        }
        if acc.put_oi > max_put_oi {
            max_put_oi = acc.put_oi;
            put_wall_strike = strike;
        }
        let net_gex = match convention {
            DealerConvention::LongCallsShortPuts => acc.call_gex - acc.put_gex,
            DealerConvention::ShortAll => -(acc.call_gex + acc.put_gex),
        };
        if !net_gex.is_finite() {
            return Err("Strike GEX overflowed to non-finite values".into());
        }
        let net_dex = match convention {
            DealerConvention::LongCallsShortPuts => acc.call_dex - acc.put_dex,
            DealerConvention::ShortAll => -(acc.call_dex + acc.put_dex),
        };
        let avg_iv = if acc.iv_weight > 0.0 { acc.iv_sum / acc.iv_weight } else { 0.0 };
        strikes.push(GexStrikeRow {
            strike,
            call_gex: acc.call_gex,
            put_gex: acc.put_gex,
            net_gex,
            call_oi: acc.call_oi,
            put_oi: acc.put_oi,
            call_dex: acc.call_dex,
            put_dex: acc.put_dex,
            net_dex,
            avg_iv,
        });
    }

    let total_net_gex = match convention {
        DealerConvention::LongCallsShortPuts => total_call_gex - total_put_gex,
        DealerConvention::ShortAll => -(total_call_gex + total_put_gex),
    };
    let total_net_dex = match convention {
        DealerConvention::LongCallsShortPuts => total_call_dex - total_put_dex,
        DealerConvention::ShortAll => -(total_call_dex + total_put_dex),
    };
    let total_gross_gamma = total_call_gex + total_put_gex;
    if !total_net_gex.is_finite() || !total_gross_gamma.is_finite() {
        return Err("Total GEX overflowed to non-finite values".into());
    }

    let max_pain_strike = if strikes.is_empty() {
        None
    } else {
        let mut best: Option<(f64, f64)> = None;
        for cand in &strikes {
            let s = cand.strike;
            let pain: f64 = strikes
                .iter()
                .map(|row| {
                    row.call_oi * (s - row.strike).max(0.0)
                        + row.put_oi * (row.strike - s).max(0.0)
                })
                .sum();
            if pain.is_finite() && best.is_none_or(|(_, bp)| pain < bp) {
                best = Some((s, pain));
            }
        }
        best.map(|(s, _)| s)
    };

    let iv_skew_25d = match (best_put_25, best_call_25) {
        (Some((_, p_iv)), Some((_, c_iv))) => Some(p_iv - c_iv),
        _ => None,
    };

    let term_structure: Vec<IvTermPoint> = term_acc
        .into_iter()
        .map(|(dte, (_, atm_iv, total_oi))| IvTermPoint {
            expiry_ms: fetched_at_ms.saturating_add(dte.saturating_mul(86_400_000)),
            dte_days: dte as f64,
            atm_iv,
            total_oi,
        })
        .collect();

    let gamma_flip_price = find_gamma_flip_price(spot_price, contracts, convention);
    let zero_gamma_zone = gamma_flip_price.map(|flip| {
        let low = strikes
            .iter()
            .rev()
            .find(|row| row.strike <= flip)
            .map(|row| row.strike)
            .unwrap_or(flip);
        let high = strikes
            .iter()
            .find(|row| row.strike >= flip)
            .map(|row| row.strike)
            .unwrap_or(flip);
        ZeroGammaZone { low, high }
    });

    Ok(DeribitGexProfile {
        currency: currency.trim().to_ascii_uppercase(),
        spot_price,
        total_net_gex,
        call_wall_strike,
        put_wall_strike,
        gamma_flip_price,
        zero_gamma_zone,
        strikes,
        contract_count: contracts.len(),
        fetched_at_ms,
        total_call_gex,
        total_put_gex,
        total_gross_gamma,
        dealer_convention: convention,
        total_net_dex,
        max_pain_strike,
        iv_skew_25d,
        term_structure,
    })
}

pub fn current_epoch_ms_u64() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_black_scholes_pdf_cdf_gamma_delta_and_guards() {
        let d1 = calculate_d1(100.0, 100.0, 1.0, 0.2, 0.0);
        assert!((d1 - 0.1).abs() <= 1e-12);
        assert!((normal_pdf(0.1) - 0.3969525474770118).abs() <= 1e-9);
        assert!((normal_cdf(0.1) - 0.5398278943971697).abs() <= 1e-7);
        assert!((calculate_gamma(100.0, 100.0, 1.0, 0.2, 0.0) - 0.01984762737385059).abs() <= 1e-9);
        assert!(
            (calculate_delta(100.0, 100.0, 1.0, 0.2, 0.0, OptionType::Call) - 0.5398278943971697)
                .abs()
                <= 1e-7
        );
        assert!(
            (calculate_delta(100.0, 100.0, 1.0, 0.2, 0.0, OptionType::Put) - (-0.4601721056028303))
                .abs()
                <= 1e-7
        );

        assert_eq!(calculate_gamma(100.0, 100.0, 1e-7, 0.2, 0.0), 0.0);
        assert_eq!(calculate_gamma(100.0, 100.0, 1.0, 1e-5, 0.0), 0.0);
        assert_eq!(calculate_gamma(0.0, 100.0, 1.0, 0.2, 0.0), 0.0);
        assert_eq!(calculate_gamma(100.0, -5.0, 1.0, 0.2, 0.0), 0.0);
        assert_eq!(calculate_gamma(f64::NAN, 100.0, 1.0, 0.2, 0.0), 0.0);
        assert_eq!(calculate_gamma(100.0, 100.0, f64::INFINITY, 0.2, 0.0), 0.0);
    }

    #[test]
    fn parses_deribit_instrument_dates_and_rejects_invalid() {
        let parsed = parse_deribit_instrument("BTC-27SEP26-65000-C").unwrap();
        assert_eq!(parsed.currency, "BTC");
        assert_eq!(parsed.strike, 65_000.0);
        assert_eq!(parsed.option_type, OptionType::Call);
        assert_eq!(parsed.expiry_ms, 1_790_496_000_000);

        assert!(parse_deribit_instrument("BTC-PERPETUAL").is_none());
        assert!(parse_deribit_instrument("SOL-27SEP26-150-C").is_none());
        assert!(parse_deribit_instrument("BTC-31FEB26-65000-C").is_none());
        assert!(parse_deribit_instrument("BTC-27SEP26-0-C").is_none());
    }

    #[test]
    fn computes_gex_profile_walls_and_gamma_flip() {
        let contracts = vec![
            OptionContractInput {
                strike: 70_000.0,
                option_type: OptionType::Call,
                open_interest: 5_000.0,
                mark_iv: 0.60,
                time_to_expiry_years: 0.5,
            },
            OptionContractInput {
                strike: 50_000.0,
                option_type: OptionType::Put,
                open_interest: 4_000.0,
                mark_iv: 0.60,
                time_to_expiry_years: 0.5,
            },
            OptionContractInput {
                strike: 60_000.0,
                option_type: OptionType::Call,
                open_interest: 2_000.0,
                mark_iv: 0.55,
                time_to_expiry_years: 0.5,
            },
            OptionContractInput {
                strike: 60_000.0,
                option_type: OptionType::Put,
                open_interest: 1_500.0,
                mark_iv: 0.55,
                time_to_expiry_years: 0.5,
            },
        ];

        let profile = compute_gex_profile(
            "BTC",
            60_000.0,
            &contracts,
            DealerConvention::LongCallsShortPuts,
            1_700_000_000_000,
        )
        .unwrap();

        assert_eq!(profile.call_wall_strike, 70_000.0);
        assert_eq!(profile.put_wall_strike, 50_000.0);
        assert!((profile.total_call_gex - 3_996_788.997425732).abs() <= 1e-4);
        assert!((profile.total_put_gex - 2_742_558.193727816).abs() <= 1e-4);
        assert!((profile.total_net_gex - 1_254_230.8036979162).abs() <= 1e-4);
        assert!((profile.total_gross_gamma - 6_739_347.191153549).abs() <= 1e-4);
        assert_eq!(profile.gamma_flip_price, Some(44_890.27));
        assert_eq!(
            profile.zero_gamma_zone,
            Some(ZeroGammaZone {
                low: 44_890.27,
                high: 50_000.0
            })
        );

        let s60 = profile
            .strikes
            .iter()
            .find(|r| (r.strike - 60_000.0).abs() < 1e-6)
            .unwrap();
        assert!((s60.call_gex - 1_207_904.8919998084).abs() <= 1e-4);
        assert!((s60.put_gex - 905_928.6689998563).abs() <= 1e-4);
        assert!((s60.net_gex - 301_976.22299995204).abs() <= 1e-4);
    }

    #[test]
    fn filters_book_summary_by_max_dte_days() {
        let now_ms = 1_790_064_000_000_u64; // 2026-09-22T08:00:00Z
        // +5 days = 2026-09-27T08:00Z (27SEP26), +40 days = 2026-11-01T08:00Z (01NOV26)
        let payload = serde_json::json!({
            "result": [
                {
                    "instrument_name": "BTC-27SEP26-65000-C",
                    "open_interest": 100.0,
                    "mark_iv": 55.0,
                    "underlying_price": 62000.0
                },
                {
                    "instrument_name": "BTC-01NOV26-70000-P",
                    "open_interest": 200.0,
                    "mark_iv": 60.0,
                    "underlying_price": 62000.0
                }
            ]
        });

        let (spot, contracts) =
            parse_deribit_book_summary(&payload, now_ms, Some(30.0)).unwrap();
        assert_eq!(spot, 62_000.0);
        assert_eq!(contracts.len(), 1);
        assert_eq!(contracts[0].strike, 65_000.0);
    }

    #[test]
    fn supports_short_all_convention_and_camel_case_serde() {
        let contracts = vec![
            OptionContractInput {
                strike: 60_000.0,
                option_type: OptionType::Call,
                open_interest: 1_000.0,
                mark_iv: 0.50,
                time_to_expiry_years: 0.25,
            },
            OptionContractInput {
                strike: 60_000.0,
                option_type: OptionType::Put,
                open_interest: 1_000.0,
                mark_iv: 0.50,
                time_to_expiry_years: 0.25,
            },
        ];
        let profile = compute_gex_profile(
            "ETH",
            60_000.0,
            &contracts,
            DealerConvention::ShortAll,
            1_700_000_000_000,
        )
        .unwrap();
        assert!(profile.total_net_gex < 0.0);
        assert_eq!(profile.gamma_flip_price, None);
        assert_eq!(profile.zero_gamma_zone, None);

        let val = serde_json::to_value(&profile).unwrap();
        assert!(val.get("spotPrice").is_some());
        assert!(val.get("totalNetGex").is_some());
        assert!(val.get("callWallStrike").is_some());
        assert!(val.get("putWallStrike").is_some());
        assert!(val.get("contractCount").is_some());
        assert!(val.get("fetchedAtMs").is_some());
        assert_eq!(val["dealerConvention"], "DEALER_SHORT_ALL");
    }

    #[test]
    fn zero_gamma_chain_returns_none_gamma_flip() {
        let contracts = vec![OptionContractInput {
            strike: 60_000.0,
            option_type: OptionType::Call,
            open_interest: 1_000.0,
            mark_iv: 50.0,
            time_to_expiry_years: 100.0,
        }];
        let profile = compute_gex_profile(
            "BTC",
            60_000.0,
            &contracts,
            DealerConvention::LongCallsShortPuts,
            1_700_000_000_000,
        )
        .unwrap();
        assert_eq!(profile.total_net_gex, 0.0);
        assert_eq!(profile.gamma_flip_price, None);
        assert_eq!(profile.zero_gamma_zone, None);
    }

    #[test]
    fn distinct_tiny_and_huge_strikes_do_not_collide() {
        let tiny = vec![
            OptionContractInput {
                strike: 1e-5,
                option_type: OptionType::Call,
                open_interest: 100.0,
                mark_iv: 0.5,
                time_to_expiry_years: 0.25,
            },
            OptionContractInput {
                strike: 2e-5,
                option_type: OptionType::Put,
                open_interest: 200.0,
                mark_iv: 0.5,
                time_to_expiry_years: 0.25,
            },
        ];
        let tiny_profile = compute_gex_profile(
            "BTC",
            1.5e-5,
            &tiny,
            DealerConvention::LongCallsShortPuts,
            1_700_000_000_000,
        )
        .unwrap();
        assert_eq!(tiny_profile.strikes.len(), 2);

        let huge = vec![
            OptionContractInput {
                strike: 1e17,
                option_type: OptionType::Call,
                open_interest: 100.0,
                mark_iv: 0.5,
                time_to_expiry_years: 0.25,
            },
            OptionContractInput {
                strike: 2e17,
                option_type: OptionType::Put,
                open_interest: 200.0,
                mark_iv: 0.5,
                time_to_expiry_years: 0.25,
            },
        ];
        let huge_profile = compute_gex_profile(
            "BTC",
            1.5e17,
            &huge,
            DealerConvention::LongCallsShortPuts,
            1_700_000_000_000,
        )
        .unwrap();
        assert_eq!(huge_profile.strikes.len(), 2);
    }

    #[test]
    fn aligns_atm_delta_near_expiry_and_rejects_plus_in_instrument_date() {
        assert_eq!(
            calculate_delta(100.0, 100.0, 0.0, 0.2, 0.0, OptionType::Call),
            1.0
        );
        assert_eq!(
            calculate_delta(100.0, 100.0, 0.0, 0.2, 0.0, OptionType::Put),
            -1.0
        );
        assert!(parse_deribit_instrument("BTC-+2SEP26-65000-C").is_none());
        assert!(parse_deribit_instrument("BTC-27SEP+6-65000-C").is_none());
    }

    #[test]
    fn rejects_gex_overflow_and_avoids_bid_ask_iv_midpoint_overflow() {
        let oi_overflow = vec![
            OptionContractInput {
                strike: 50_000.0,
                option_type: OptionType::Call,
                open_interest: 1e308,
                mark_iv: 0.5,
                time_to_expiry_years: 0.25,
            },
            OptionContractInput {
                strike: 70_000.0,
                option_type: OptionType::Put,
                open_interest: 1e308,
                mark_iv: 0.5,
                time_to_expiry_years: 0.25,
            },
        ];
        assert!(
            compute_gex_profile(
                "BTC",
                60_000.0,
                &oi_overflow,
                DealerConvention::LongCallsShortPuts,
                1_700_000_000_000,
            )
            .is_err()
        );

        let spot_overflow = vec![OptionContractInput {
            strike: 1e308,
            option_type: OptionType::Call,
            open_interest: 100.0,
            mark_iv: 0.5,
            time_to_expiry_years: 0.25,
        }];
        assert!(
            compute_gex_profile(
                "BTC",
                1e308,
                &spot_overflow,
                DealerConvention::LongCallsShortPuts,
                1_700_000_000_000,
            )
            .is_err()
        );

        let payload = serde_json::json!({
            "result": [{
                "instrument_name": "BTC-27SEP26-65000-C",
                "open_interest": 100.0,
                "bid_iv": 1e308,
                "ask_iv": 1e308,
                "underlying_price": 62000.0
            }]
        });
        let (spot, parsed) = parse_deribit_book_summary(&payload, 1_790_064_000_000, None).unwrap();
        assert_eq!(spot, 62_000.0);
        assert_eq!(parsed.len(), 1);
        assert!(parsed[0].mark_iv.is_finite());
    }

    #[test]
    fn computes_dex_max_pain_iv_skew_and_term_structure() {
        let contracts = vec![
            OptionContractInput { strike: 90_000.0, option_type: OptionType::Put, open_interest: 200.0, mark_iv: 0.65, time_to_expiry_years: 30.0 / 365.25 },
            OptionContractInput { strike: 100_000.0, option_type: OptionType::Call, open_interest: 500.0, mark_iv: 0.55, time_to_expiry_years: 30.0 / 365.25 },
            OptionContractInput { strike: 100_000.0, option_type: OptionType::Put, open_interest: 500.0, mark_iv: 0.55, time_to_expiry_years: 30.0 / 365.25 },
            OptionContractInput { strike: 110_000.0, option_type: OptionType::Call, open_interest: 200.0, mark_iv: 0.50, time_to_expiry_years: 30.0 / 365.25 },
            OptionContractInput { strike: 100_000.0, option_type: OptionType::Call, open_interest: 100.0, mark_iv: 0.60, time_to_expiry_years: 7.0 / 365.25 },
        ];
        let profile = compute_gex_profile("BTC", 100_000.0, &contracts, DealerConvention::LongCallsShortPuts, 1_760_000_000_000).unwrap();
        assert_eq!(profile.max_pain_strike, Some(100_000.0));
        assert!(profile.total_net_dex.is_finite() && profile.total_net_dex > 0.0);
        assert!(profile.iv_skew_25d.is_some());
        assert!(profile.iv_skew_25d.unwrap() > 0.0); // put skew (0.65 - 0.50 > 0)
        assert_eq!(profile.term_structure.len(), 2);
        assert!((profile.term_structure[0].dte_days - 7.0).abs() < 0.5);
        assert!((profile.term_structure[1].dte_days - 30.0).abs() < 0.5);
    }
}
