use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::commands::{format_timestamp_iso, now_iso, LocalState};
use crate::market_stream::ensure_rustls_provider;
use zt_workstation_local::MAX_CALENDAR_CACHE_BYTES;

const BLS_FEED_URL: &str = "https://www.bls.gov/schedule/news_release/bls.ics";
const BEA_FEED_URL: &str = "https://apps.bea.gov/API/signup/release_dates.json";
const TREASURY_AUCTIONS_BASE_URL: &str =
    "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query";
const FRANKFURTER_LATEST_URL: &str =
    "https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,JPY,CHF,CAD,AUD";
const BLS_USER_AGENT: &str =
    "Mozilla/5.0 (compatible; ZTerminalCalendar/1.0; +https://zterminal.dpdns.org)";

const CALENDAR_CACHE_TTL_MS: i64 = 6 * 3_600_000;
const MANUAL_REFRESH_COOLDOWN_MS: i64 = 300_000;
const MAX_WINDOW_MS: i64 = 31 * 86_400_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EconomicCalendarEvent {
    pub id: String,
    pub title: String,
    pub country: Option<String>,
    pub currency: String,
    pub scheduled_at: String,
    pub actual: Option<String>,
    pub forecast: Option<String>,
    pub previous: Option<String>,
    pub revised: Option<String>,
    pub impact: String,
    pub status: String,
    pub source: String,
    pub source_url: Option<String>,
    pub provider_event_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMetadata {
    pub id: String,
    pub label: String,
    pub status: String,
    pub message: Option<String>,
    pub last_updated: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EconomicCalendarResponse {
    pub events: Vec<EconomicCalendarEvent>,
    pub providers: Vec<ProviderMetadata>,
    pub from: String,
    pub to: String,
    pub cached_at: String,
    pub is_stale: bool,
}

fn append_bounded_chunk(buf: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<(), String> {
    if buf.len().saturating_add(chunk.len()) > limit {
        return Err(format!("Calendar response exceeded {limit}-byte limit"));
    }
    buf.extend_from_slice(chunk);
    Ok(())
}

async fn read_bounded_text(mut resp: reqwest::Response, limit: usize) -> Result<String, String> {
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        append_bounded_chunk(&mut buf, &chunk, limit)?;
    }
    String::from_utf8(buf).map_err(|e| format!("Invalid UTF-8 in calendar response: {e}"))
}

fn current_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn ms_to_iso(ms: i64) -> String {
    let clamped = ms.max(0) as u64;
    format_timestamp_iso(clamped / 1000, (clamped % 1000) as u32)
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

/// Howard Hinnant's civil-from-days inverse: days since 1970-01-01.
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

/// 0 = Sunday .. 6 = Saturday (`1970-01-01` was Thursday = 4).
fn weekday_sunday0(year: i64, month: u32, day: u32) -> Option<u32> {
    days_from_civil(year, month, day).map(|d| (d + 4).rem_euclid(7) as u32)
}

fn first_sunday_day(year: i64, month: u32) -> Option<u32> {
    let w = weekday_sunday0(year, month, 1)?;
    Some(1 + (7 - w) % 7)
}

fn is_us_eastern_dst(year: i64, month: u32, day: u32, hour: u32) -> Option<bool> {
    if !(3..=11).contains(&month) {
        return Some(false);
    }
    if (4..=10).contains(&month) {
        return Some(true);
    }
    if month == 3 {
        let second_sun = first_sunday_day(year, 3)? + 7;
        return Some(day > second_sun || (day == second_sun && hour >= 2));
    }
    let first_sun = first_sunday_day(year, 11)?;
    Some(day < first_sun || (day == first_sun && hour < 2))
}

fn parse_ascii_uint<T: std::str::FromStr>(raw: &str) -> Option<T> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse().ok()
}

/// Parses RFC 3339 timestamps (`YYYY-MM-DDTHH:MM:SS(.fff)(Z|+HH:MM|-HH:MM)`) into Unix ms.
pub(crate) fn parse_rfc3339_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 20 || s.as_bytes().get(10) != Some(&b'T') {
        return None;
    }
    let year: i64 = parse_ascii_uint(s.get(0..4)?)?;
    if s.as_bytes().get(4) != Some(&b'-') || s.as_bytes().get(7) != Some(&b'-') {
        return None;
    }
    let month: u32 = parse_ascii_uint(s.get(5..7)?)?;
    let day: u32 = parse_ascii_uint(s.get(8..10)?)?;
    let hour: u32 = parse_ascii_uint(s.get(11..13)?)?;
    let minute: u32 = parse_ascii_uint(s.get(14..16)?)?;
    let second: u32 = parse_ascii_uint(s.get(17..19)?)?;
    if s.as_bytes().get(13) != Some(&b':') || s.as_bytes().get(16) != Some(&b':') {
        return None;
    }
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }

    let mut rest = s.get(19..)?;
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot
            .bytes()
            .take_while(|b| b.is_ascii_digit())
            .count();
        if digits_len == 0 {
            return None;
        }
        let frac = &after_dot[..digits_len];
        let mut ms_chars = [b'0'; 3];
        for (idx, byte) in frac.bytes().take(3).enumerate() {
            ms_chars[idx] = byte;
        }
        let ms_str = std::str::from_utf8(&ms_chars).ok()?;
        millis = ms_str.parse::<i64>().ok()?;
        rest = &after_dot[digits_len..];
    }

    let tz_offset_ms: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && rest.as_bytes().get(3) == Some(&b':') {
        let sign = match rest.as_bytes().first()? {
            b'+' => 1_i64,
            b'-' => -1_i64,
            _ => return None,
        };
        let off_h: i64 = rest.get(1..3)?.parse().ok()?;
        let off_m: i64 = rest.get(4..6)?.parse().ok()?;
        if off_h > 23 || off_m > 59 {
            return None;
        }
        sign * (off_h * 3_600_000 + off_m * 60_000)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day)?;
    let utc_ms = days * 86_400_000
        + i64::from(hour) * 3_600_000
        + i64::from(minute) * 60_000
        + i64::from(second) * 1_000
        + millis
        - tz_offset_ms;
    Some(utc_ms)
}

fn parse_date_param_ms(raw: &str, end_of_day: bool) -> Option<i64> {
    let s = raw.trim();
    if let Some(ms) = parse_rfc3339_ms(s) {
        return Some(ms);
    }
    if s.len() == 10 && s.as_bytes().get(4) == Some(&b'-') && s.as_bytes().get(7) == Some(&b'-') {
        let year: i64 = parse_ascii_uint(s.get(0..4)?)?;
        let month: u32 = parse_ascii_uint(s.get(5..7)?)?;
        let day: u32 = parse_ascii_uint(s.get(8..10)?)?;
        let days = days_from_civil(year, month, day)?;
        let base = days * 86_400_000;
        return Some(if end_of_day {
            base + 86_399_999
        } else {
            base
        });
    }
    None
}

fn eastern_ics_datetime_to_ms(value: &str) -> Option<i64> {
    let trimmed = value.trim();
    let is_utc = trimmed.ends_with('Z');
    let core = trimmed.strip_suffix('Z').unwrap_or(trimmed);
    if core.len() != 15 || core.as_bytes().get(8) != Some(&b'T') {
        return None;
    }
    let year: i64 = parse_ascii_uint(core.get(0..4)?)?;
    let month: u32 = parse_ascii_uint(core.get(4..6)?)?;
    let day: u32 = parse_ascii_uint(core.get(6..8)?)?;
    let hour: u32 = parse_ascii_uint(core.get(9..11)?)?;
    let minute: u32 = parse_ascii_uint(core.get(11..13)?)?;
    let second: u32 = parse_ascii_uint(core.get(13..15)?)?;
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }

    let days = days_from_civil(year, month, day)?;
    let local_ms = days * 86_400_000
        + i64::from(hour) * 3_600_000
        + i64::from(minute) * 60_000
        + i64::from(second) * 1_000;
    if is_utc {
        return Some(local_ms);
    }
    let offset_hours = if is_us_eastern_dst(year, month, day, hour)? {
        4
    } else {
        5
    };
    Some(local_ms + offset_hours * 3_600_000)
}

fn bls_impact(title: &str) -> &'static str {
    let lower = title.to_ascii_lowercase();
    if [
        "employment situation",
        "consumer price index",
        "producer price index",
        "job openings and labor turnover",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return "high";
    }
    if [
        "employment cost index",
        "productivity and costs",
        "import and export price indexes",
        "state employment and unemployment",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return "medium";
    }
    "low"
}

fn bea_impact(title: &str) -> &'static str {
    let lower = title.to_ascii_lowercase();
    if lower.ends_with("gross domestic product")
        || lower.contains("personal income and outlays")
        || lower.contains("international trade in goods and services")
    {
        return "high";
    }
    if [
        "corporate profits",
        "international transactions",
        "investment position",
        "personal income by state",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
    {
        return "medium";
    }
    "low"
}

fn unescape_ics_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n' | 'N') => out.push(' '),
                Some(esc @ (',' | ';' | '\\')) => out.push(esc),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

pub fn parse_bls_ics(ics: &str, from_ms: i64, to_ms: i64, now_ms: i64) -> Vec<EconomicCalendarEvent> {
    let mut unfolded = String::with_capacity(ics.len());
    for raw_line in ics.lines() {
        let line = raw_line.trim_end_matches('\r');
        if let Some(cont) = line.strip_prefix(' ').or_else(|| line.strip_prefix('\t')) {
            unfolded.push_str(cont);
        } else {
            if !unfolded.is_empty() {
                unfolded.push('\n');
            }
            unfolded.push_str(line);
        }
    }

    let mut events = Vec::new();
    let mut in_event = false;
    let mut raw_date: Option<String> = None;
    let mut summary: Option<String> = None;
    let mut uid: Option<String> = None;

    for line in unfolded.lines() {
        if line == "BEGIN:VEVENT" {
            in_event = true;
            raw_date = None;
            summary = None;
            uid = None;
            continue;
        }
        if line == "END:VEVENT" {
            if in_event {
                if let (Some(dt), Some(title_raw)) = (raw_date.take(), summary.take()) {
                    let title = unescape_ics_text(title_raw.trim());
                    if !title.is_empty() {
                        if let Some(ts) = eastern_ics_datetime_to_ms(&dt) {
                            if ts >= from_ms && ts <= to_ms {
                                let scheduled_at = ms_to_iso(ts);
                                let uid_val = uid
                                    .take()
                                    .unwrap_or_else(|| format!("{title}:{scheduled_at}"));
                                let source_url = Some(format!(
                                    "https://www.bls.gov/schedule/{}/{}_sched.htm",
                                    &scheduled_at[0..4],
                                    &scheduled_at[5..7]
                                ));
                                events.push(EconomicCalendarEvent {
                                    id: format!("bls:{uid_val}:{scheduled_at}"),
                                    title: title.clone(),
                                    country: Some("US".into()),
                                    currency: "USD".into(),
                                    scheduled_at,
                                    actual: None,
                                    forecast: None,
                                    previous: None,
                                    revised: None,
                                    impact: bls_impact(&title).into(),
                                    status: if ts <= now_ms {
                                        "released".into()
                                    } else {
                                        "scheduled".into()
                                    },
                                    source: "U.S. Bureau of Labor Statistics".into(),
                                    source_url,
                                    provider_event_id: Some(uid_val),
                                });
                            }
                        }
                    }
                }
            }
            in_event = false;
            continue;
        }
        if !in_event {
            continue;
        }
        if let Some((_, val)) = line.split_once(':') {
            if line.starts_with("DTSTART:") || line.starts_with("DTSTART;") {
                raw_date = Some(val.trim().to_string());
            } else if line.starts_with("SUMMARY:") || line.starts_with("SUMMARY;") {
                summary = Some(val.to_string());
            } else if line.starts_with("UID:") || line.starts_with("UID;") {
                uid = Some(val.trim().to_string());
            }
        }
    }

    events
}

fn slugify_bea_title(title: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = true;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            slug.push('-');
            last_dash = true;
        }
    }
    slug.trim_matches('-').to_string()
}

pub fn parse_bea_json(
    payload: &serde_json::Value,
    from_ms: i64,
    to_ms: i64,
    now_ms: i64,
) -> Result<Vec<EconomicCalendarEvent>, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| "Invalid BEA calendar payload".to_string())?;

    let mut seen = HashSet::new();
    let mut events = Vec::new();

    for (title, item) in obj {
        let Some(dates) = item.get("release_dates").and_then(serde_json::Value::as_array) else {
            continue;
        };
        let slug = slugify_bea_title(title);
        let impact = bea_impact(title);
        for raw in dates {
            let Some(val) = raw.as_str() else {
                continue;
            };
            let Some(ts) = parse_rfc3339_ms(val) else {
                continue;
            };
            if ts < from_ms || ts > to_ms {
                continue;
            }
            let scheduled_at = ms_to_iso(ts);
            let id = format!("bea:{slug}:{scheduled_at}");
            if seen.insert(id.clone()) {
                events.push(EconomicCalendarEvent {
                    id,
                    title: title.clone(),
                    country: Some("US".into()),
                    currency: "USD".into(),
                    scheduled_at,
                    actual: None,
                    forecast: None,
                    previous: None,
                    revised: None,
                    impact: impact.into(),
                    status: if ts <= now_ms {
                        "released".into()
                    } else {
                        "scheduled".into()
                    },
                    source: "U.S. Bureau of Economic Analysis".into(),
                    source_url: Some("https://www.bea.gov/news/schedule".into()),
                    provider_event_id: None,
                });
            }
        }
    }

    Ok(events)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TreasuryCacheEnvelope {
    from_ms: i64,
    to_ms: i64,
    payload: String,
}

fn parse_ymd_parts(ymd: &str) -> Option<(i64, u32, u32)> {
    let s = ymd.trim();
    if s.len() != 10 || s.as_bytes().get(4) != Some(&b'-') || s.as_bytes().get(7) != Some(&b'-') {
        return None;
    }
    let year: i64 = parse_ascii_uint(s.get(0..4)?)?;
    let month: u32 = parse_ascii_uint(s.get(5..7)?)?;
    let day: u32 = parse_ascii_uint(s.get(8..10)?)?;
    Some((year, month, day))
}

fn ymd_hms_to_utc_ms(ymd: &str, hour: u32, minute: u32, second: u32) -> Option<i64> {
    let (year, month, day) = parse_ymd_parts(ymd)?;
    let days = days_from_civil(year, month, day)?;
    Some(
        days * 86_400_000
            + i64::from(hour) * 3_600_000
            + i64::from(minute) * 60_000
            + i64::from(second) * 1_000,
    )
}

fn eastern_ymd_hms_to_ms(ymd: &str, hour: u32, minute: u32, second: u32) -> Option<i64> {
    let (year, month, day) = parse_ymd_parts(ymd)?;
    let days = days_from_civil(year, month, day)?;
    let local_ms = days * 86_400_000
        + i64::from(hour) * 3_600_000
        + i64::from(minute) * 60_000
        + i64::from(second) * 1_000;
    let offset_hours = if is_us_eastern_dst(year, month, day, hour)? {
        4
    } else {
        5
    };
    Some(local_ms + offset_hours * 3_600_000)
}

fn clean_treasury_field(val: Option<&serde_json::Value>) -> Option<String> {
    let s = match val? {
        serde_json::Value::String(s) => s.trim().to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        _ => return None,
    };
    if s.is_empty() || s.eq_ignore_ascii_case("null") {
        None
    } else {
        Some(s)
    }
}

pub fn parse_treasury_json(
    payload: &serde_json::Value,
    from_ms: i64,
    to_ms: i64,
    now_ms: i64,
) -> Result<Vec<EconomicCalendarEvent>, String> {
    let rows = payload
        .get("data")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| "Invalid Treasury Fiscal Data calendar payload".to_string())?;

    let mut seen = HashSet::new();
    let mut events = Vec::new();

    for row in rows {
        let Some(date_str) = clean_treasury_field(row.get("auction_date"))
            .or_else(|| clean_treasury_field(row.get("record_date")))
        else {
            continue;
        };
        let Some(ts) = eastern_ymd_hms_to_ms(&date_str, 13, 0, 0) else {
            continue;
        };
        if ts < from_ms || ts > to_ms {
            continue;
        }
        let Some(sec_term) = clean_treasury_field(row.get("security_term")) else {
            continue;
        };
        let Some(sec_type) = clean_treasury_field(row.get("security_type")) else {
            continue;
        };

        let term_lower = sec_term.to_ascii_lowercase();
        let impact = if term_lower.contains("10-year")
            || term_lower.contains("30-year")
            || term_lower.contains("2-year")
        {
            "medium"
        } else {
            "low"
        };

        let actual = clean_treasury_field(row.get("high_yield")).map(|v| {
            if v.ends_with('%') {
                v
            } else {
                format!("{v}%")
            }
        });
        let status = if ts <= now_ms && actual.is_some() {
            "released"
        } else {
            "scheduled"
        };

        let slug = slugify_bea_title(&format!("{sec_term}-{sec_type}"));
        let id = format!("ust:{slug}:{date_str}");
        if seen.insert(id.clone()) {
            events.push(EconomicCalendarEvent {
                id,
                title: format!("U.S. Treasury {sec_term} {sec_type} Auction"),
                country: Some("US".into()),
                currency: "USD".into(),
                scheduled_at: ms_to_iso(ts),
                actual,
                forecast: None,
                previous: None,
                revised: None,
                impact: impact.into(),
                status: status.into(),
                source: "U.S. Treasury".into(),
                source_url: Some("https://fiscaldata.treasury.gov/datasets/auctions-query/".into()),
                provider_event_id: clean_treasury_field(row.get("cusip")),
            });
        }
    }

    Ok(events)
}

fn currency_country(ccy: &str) -> Option<&'static str> {
    match ccy.to_ascii_uppercase().as_str() {
        "EUR" => Some("EU"),
        "GBP" => Some("GB"),
        "JPY" => Some("JP"),
        "CHF" => Some("CH"),
        "CAD" => Some("CA"),
        "AUD" => Some("AU"),
        "USD" => Some("US"),
        _ => None,
    }
}

pub fn parse_frankfurter_json(
    payload: &serde_json::Value,
    from_ms: i64,
    to_ms: i64,
) -> Result<Vec<EconomicCalendarEvent>, String> {
    let base = payload
        .get("base")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Invalid Frankfurter FX payload: missing base".to_string())?;
    let date = payload
        .get("date")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .ok_or_else(|| "Invalid Frankfurter FX payload: missing date".to_string())?;
    let rates = payload
        .get("rates")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(|| "Invalid Frankfurter FX payload: missing rates".to_string())?;

    let ts = ymd_hms_to_utc_ms(date, 15, 0, 0)
        .ok_or_else(|| "Invalid Frankfurter FX payload: invalid date".to_string())?;
    if ts < from_ms || ts > to_ms {
        return Ok(Vec::new());
    }

    let scheduled_at = ms_to_iso(ts);
    let mut keys: Vec<&String> = rates.keys().collect();
    keys.sort();

    let mut events = Vec::new();
    for ccy in keys {
        let Some(rate) = rates.get(ccy).and_then(serde_json::Value::as_f64) else {
            continue;
        };
        if !rate.is_finite() || rate <= 0.0 {
            continue;
        }
        let upper_ccy = ccy.to_ascii_uppercase();
        events.push(EconomicCalendarEvent {
            id: format!(
                "frankfurter:{}-{}:{}",
                base.to_ascii_lowercase(),
                ccy.to_ascii_lowercase(),
                date
            ),
            title: format!("ECB FX Reference Rate ({base}/{upper_ccy})"),
            country: currency_country(&upper_ccy).map(str::to_string),
            currency: upper_ccy.clone(),
            scheduled_at: scheduled_at.clone(),
            actual: Some(format!("{rate:.4}")),
            forecast: None,
            previous: None,
            revised: None,
            impact: "low".into(),
            status: "released".into(),
            source: "European Central Bank (Frankfurter)".into(),
            source_url: Some("https://www.frankfurter.dev/".into()),
            provider_event_id: Some(format!("ecb-fx-{base}-{upper_ccy}-{date}")),
        });
    }

    Ok(events)
}

#[derive(Clone, Copy)]
pub struct CalendarEndpoints<'a> {
    pub bls_url: &'a str,
    pub bea_url: &'a str,
    pub treasury_base_url: &'a str,
    pub frankfurter_url: &'a str,
}

pub async fn fetch_local_calendar(
    state: &LocalState,
    from_raw: &str,
    to_raw: &str,
    refresh: bool,
) -> Result<EconomicCalendarResponse, String> {
    fetch_local_calendar_with_endpoints(
        state,
        from_raw,
        to_raw,
        refresh,
        CalendarEndpoints {
            bls_url: BLS_FEED_URL,
            bea_url: BEA_FEED_URL,
            treasury_base_url: TREASURY_AUCTIONS_BASE_URL,
            frankfurter_url: FRANKFURTER_LATEST_URL,
        },
    )
    .await
}

pub async fn fetch_local_calendar_with_endpoints(
    state: &LocalState,
    from_raw: &str,
    to_raw: &str,
    refresh: bool,
    endpoints: CalendarEndpoints<'_>,
) -> Result<EconomicCalendarResponse, String> {
    let from_ms = parse_date_param_ms(from_raw, false)
        .ok_or_else(|| "Invalid 'from' calendar timestamp".to_string())?;
    let to_ms = parse_date_param_ms(to_raw, true)
        .ok_or_else(|| "Invalid 'to' calendar timestamp".to_string())?;
    if from_ms < 0 || to_ms < 0 {
        return Err("Calendar queries before 1970-01-01 are not supported".into());
    }
    if from_ms > to_ms {
        return Err("'from' date must be before or equal to 'to' date".into());
    }
    if to_ms - from_ms > MAX_WINDOW_MS {
        return Err("Requested calendar range exceeds maximum 31-day window".into());
    }

    let now_ms = current_epoch_ms();
    let cached: HashMap<&'static str, zt_workstation_local::CalendarCacheEntry> =
        crate::commands::run_store_blocking(state.clone(), |store| {
            let mut map = HashMap::new();
            for provider_id in ["bls", "bea", "treasury", "frankfurter"] {
                if let Ok(Some(entry)) = store.get_calendar_cache(provider_id) {
                    map.insert(provider_id, entry);
                }
            }
            Ok(map)
        })
        .await?;

    let is_stale_age = |entry: &zt_workstation_local::CalendarCacheEntry| -> bool {
        let age = now_ms.saturating_sub(entry.fetched_at_ms);
        if refresh {
            age >= MANUAL_REFRESH_COOLDOWN_MS
        } else {
            age >= CALENDAR_CACHE_TTL_MS
        }
    };

    let fetch_bls = cached.get("bls").is_none_or(is_stale_age);
    let fetch_bea = cached.get("bea").is_none_or(is_stale_age);
    let fetch_fx = cached.get("frankfurter").is_none_or(is_stale_age);

    let treasury_cached_env = cached.get("treasury").and_then(|entry| {
        serde_json::from_str::<TreasuryCacheEnvelope>(&entry.payload)
            .ok()
            .map(|env| (entry, env))
    });
    let fetch_treasury = match treasury_cached_env {
        Some((entry, ref env)) => {
            env.from_ms > from_ms || env.to_ms < to_ms || is_stale_age(entry)
        }
        None => true,
    };

    let client = if fetch_bls || fetch_bea || fetch_treasury || fetch_fx {
        ensure_rustls_provider();
        Some(
            reqwest::Client::builder()
                .timeout(Duration::from_secs(8))
                .build()
                .map_err(|e| format!("Failed to build calendar HTTP client: {e}"))?,
        )
    } else {
        None
    };

    let bls_fut = async {
        if !fetch_bls {
            return None;
        }
        let cli = client.as_ref().expect("client built when fetching");
        let res = async {
            let resp = cli
                .get(endpoints.bls_url)
                .header(reqwest::header::USER_AGENT, BLS_USER_AGENT)
                .header(reqwest::header::ACCEPT, "text/calendar")
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!("BLS calendar returned HTTP {}", resp.status().as_u16()));
            }
            let text = read_bounded_text(resp, MAX_CALENDAR_CACHE_BYTES).await?;
            if !text.contains("BEGIN:VCALENDAR") || !text.contains("BEGIN:VEVENT") {
                return Err("BLS returned an invalid calendar feed".into());
            }
            Ok(text)
        }
        .await;
        Some(res)
    };

    let bea_fut = async {
        if !fetch_bea {
            return None;
        }
        let cli = client.as_ref().expect("client built when fetching");
        let res = async {
            let resp = cli
                .get(endpoints.bea_url)
                .header(reqwest::header::ACCEPT, "application/json")
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!("BEA calendar returned HTTP {}", resp.status().as_u16()));
            }
            let text = read_bounded_text(resp, MAX_CALENDAR_CACHE_BYTES).await?;
            let json: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| format!("Invalid BEA JSON: {e}"))?;
            let parsed = parse_bea_json(&json, from_ms, to_ms, now_ms)?;
            Ok((text, parsed))
        }
        .await;
        Some(res)
    };

    let overlaps_now = to_ms >= now_ms.saturating_sub(MAX_WINDOW_MS)
        && from_ms <= now_ms.saturating_add(MAX_WINDOW_MS);
    let (wide_from_ms, wide_to_ms) = if overlaps_now {
        (
            from_ms.min(now_ms.saturating_sub(MAX_WINDOW_MS)).max(0),
            to_ms.max(now_ms.saturating_add(MAX_WINDOW_MS)),
        )
    } else {
        (from_ms, to_ms)
    };
    let treasury_fut = async {
        if !fetch_treasury {
            return None;
        }
        let cli = client.as_ref().expect("client built when fetching");
        let fetch_range = |range_from_ms: i64, range_to_ms: i64| async move {
            let from_ymd = &ms_to_iso(range_from_ms)[0..10];
            let to_ymd = &ms_to_iso(range_to_ms)[0..10];
            let url = format!(
                "{}?fields=record_date,auction_date,issue_date,security_type,security_term,high_yield,bid_to_cover_ratio,cusip&filter=auction_date:gte:{from_ymd},auction_date:lte:{to_ymd}&sort=-auction_date&page[size]=100",
                endpoints.treasury_base_url
            );
            let resp = cli
                .get(&url)
                .header(reqwest::header::USER_AGENT, BLS_USER_AGENT)
                .header(reqwest::header::ACCEPT, "application/json")
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!(
                    "Treasury Fiscal Data returned HTTP {}",
                    resp.status().as_u16()
                ));
            }
            let text = read_bounded_text(resp, MAX_CALENDAR_CACHE_BYTES).await?;
            let json: serde_json::Value =
                serde_json::from_str(&text).map_err(|e| format!("Invalid Treasury JSON: {e}"))?;
            let row_count = json
                .get("data")
                .and_then(serde_json::Value::as_array)
                .map_or(0, Vec::len);
            Ok((text, json, row_count))
        };

        let res = async {
            let (mut text, mut json, row_count) = fetch_range(wide_from_ms, wide_to_ms).await?;
            let (cov_from_ms, cov_to_ms) = if row_count >= 100 {
                if wide_from_ms < from_ms || wide_to_ms > to_ms {
                    let (strict_text, strict_json, _) = fetch_range(from_ms, to_ms).await?;
                    text = strict_text;
                    json = strict_json;
                }
                (from_ms, to_ms)
            } else {
                (wide_from_ms, wide_to_ms)
            };
            let parsed = parse_treasury_json(&json, from_ms, to_ms, now_ms)?;
            let env = serde_json::to_string(&TreasuryCacheEnvelope {
                from_ms: cov_from_ms,
                to_ms: cov_to_ms,
                payload: text,
            })
            .map_err(|e| e.to_string())?;
            Ok((env, parsed))
        }
        .await;
        Some(res)
    };

    let fx_fut = async {
        if !fetch_fx {
            return None;
        }
        let cli = client.as_ref().expect("client built when fetching");
        let res = async {
            let resp = cli
                .get(endpoints.frankfurter_url)
                .header(reqwest::header::ACCEPT, "application/json")
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!(
                    "Frankfurter FX returned HTTP {}",
                    resp.status().as_u16()
                ));
            }
            let text = read_bounded_text(resp, MAX_CALENDAR_CACHE_BYTES).await?;
            let json: serde_json::Value = serde_json::from_str(&text)
                .map_err(|e| format!("Invalid Frankfurter JSON: {e}"))?;
            let parsed = parse_frankfurter_json(&json, from_ms, to_ms)?;
            Ok((text, parsed))
        }
        .await;
        Some(res)
    };

    let (bls_res, bea_res, treasury_res, fx_res) =
        tokio::join!(bls_fut, bea_fut, treasury_fut, fx_fut);

    let mut fresh_payloads: Vec<(&'static str, i64, String)> = Vec::new();
    let mut events = Vec::new();
    let mut providers = Vec::new();
    let mut any_stale = false;
    let mut latest_fetched_ms = 0_i64;

    // 1. BLS feed
    if let Some(fetched) = bls_res {
        match fetched {
            Ok(ics) => {
                let parsed = parse_bls_ics(&ics, from_ms, to_ms, now_ms);
                let count = parsed.len();
                events.extend(parsed);
                let ts_ms = current_epoch_ms();
                latest_fetched_ms = latest_fetched_ms.max(ts_ms);
                fresh_payloads.push(("bls", ts_ms, ics));
                providers.push(ProviderMetadata {
                    id: "bls".into(),
                    label: "U.S. Bureau of Labor Statistics".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} official BLS release dates.")),
                    last_updated: Some(ms_to_iso(ts_ms)),
                });
            }
            Err(err_msg) => {
                if let Some(entry) = cached.get("bls") {
                    any_stale = true;
                    latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                    events.extend(parse_bls_ics(&entry.payload, from_ms, to_ms, now_ms));
                    providers.push(ProviderMetadata {
                        id: "bls".into(),
                        label: "U.S. Bureau of Labor Statistics".into(),
                        status: "degraded".into(),
                        message: Some(format!("Serving cached BLS releases ({err_msg}).")),
                        last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                    });
                } else {
                    providers.push(ProviderMetadata {
                        id: "bls".into(),
                        label: "U.S. Bureau of Labor Statistics".into(),
                        status: "failed".into(),
                        message: Some(err_msg),
                        last_updated: None,
                    });
                }
            }
        }
    } else if let Some(entry) = cached.get("bls") {
        let parsed = parse_bls_ics(&entry.payload, from_ms, to_ms, now_ms);
        let count = parsed.len();
        latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
        events.extend(parsed);
        providers.push(ProviderMetadata {
            id: "bls".into(),
            label: "U.S. Bureau of Labor Statistics".into(),
            status: "healthy".into(),
            message: Some(format!("Loaded {count} cached BLS release dates.")),
            last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
        });
    }

    // 2. BEA feed
    if let Some(fetched) = bea_res {
        match fetched {
            Ok((raw_json, parsed)) => {
                let count = parsed.len();
                events.extend(parsed);
                let ts_ms = current_epoch_ms();
                latest_fetched_ms = latest_fetched_ms.max(ts_ms);
                fresh_payloads.push(("bea", ts_ms, raw_json));
                providers.push(ProviderMetadata {
                    id: "bea".into(),
                    label: "U.S. Bureau of Economic Analysis".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} official BEA release dates.")),
                    last_updated: Some(ms_to_iso(ts_ms)),
                });
            }
            Err(err_msg) => {
                if let Some(entry) = cached.get("bea") {
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&entry.payload) {
                        if let Ok(parsed) = parse_bea_json(&json, from_ms, to_ms, now_ms) {
                            any_stale = true;
                            latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                            events.extend(parsed);
                            providers.push(ProviderMetadata {
                                id: "bea".into(),
                                label: "U.S. Bureau of Economic Analysis".into(),
                                status: "degraded".into(),
                                message: Some(format!("Serving cached BEA releases ({err_msg}).")),
                                last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                            });
                        } else {
                            providers.push(ProviderMetadata {
                                id: "bea".into(),
                                label: "U.S. Bureau of Economic Analysis".into(),
                                status: "failed".into(),
                                message: Some("Cached BEA calendar payload is corrupt.".into()),
                                last_updated: None,
                            });
                        }
                    } else {
                        providers.push(ProviderMetadata {
                            id: "bea".into(),
                            label: "U.S. Bureau of Economic Analysis".into(),
                            status: "failed".into(),
                            message: Some("Cached BEA calendar payload is corrupt.".into()),
                            last_updated: None,
                        });
                    }
                } else {
                    providers.push(ProviderMetadata {
                        id: "bea".into(),
                        label: "U.S. Bureau of Economic Analysis".into(),
                        status: "failed".into(),
                        message: Some(err_msg),
                        last_updated: None,
                    });
                }
            }
        }
    } else if let Some(entry) = cached.get("bea") {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&entry.payload) {
            if let Ok(parsed) = parse_bea_json(&json, from_ms, to_ms, now_ms) {
                let count = parsed.len();
                latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                events.extend(parsed);
                providers.push(ProviderMetadata {
                    id: "bea".into(),
                    label: "U.S. Bureau of Economic Analysis".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} cached BEA release dates.")),
                    last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                });
            } else {
                providers.push(ProviderMetadata {
                    id: "bea".into(),
                    label: "U.S. Bureau of Economic Analysis".into(),
                    status: "failed".into(),
                    message: Some("Cached BEA calendar payload is corrupt.".into()),
                    last_updated: None,
                });
            }
        } else {
            providers.push(ProviderMetadata {
                id: "bea".into(),
                label: "U.S. Bureau of Economic Analysis".into(),
                status: "failed".into(),
                message: Some("Cached BEA calendar payload is corrupt.".into()),
                last_updated: None,
            });
        }
    }

    // 3. US Treasury Fiscal Data feed
    if let Some(fetched) = treasury_res {
        match fetched {
            Ok((env_json, parsed)) => {
                let count = parsed.len();
                events.extend(parsed);
                let ts_ms = current_epoch_ms();
                latest_fetched_ms = latest_fetched_ms.max(ts_ms);
                if env_json.len() <= MAX_CALENDAR_CACHE_BYTES {
                    fresh_payloads.push(("treasury", ts_ms, env_json));
                }
                providers.push(ProviderMetadata {
                    id: "treasury".into(),
                    label: "U.S. Treasury Fiscal Data".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} official Treasury auctions.")),
                    last_updated: Some(ms_to_iso(ts_ms)),
                });
            }
            Err(err_msg) => {
                if let Some((entry, env)) = treasury_cached_env.as_ref() {
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&env.payload) {
                        if let Ok(parsed) = parse_treasury_json(&json, from_ms, to_ms, now_ms) {
                            any_stale = true;
                            latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                            events.extend(parsed);
                            providers.push(ProviderMetadata {
                                id: "treasury".into(),
                                label: "U.S. Treasury Fiscal Data".into(),
                                status: "degraded".into(),
                                message: Some(format!(
                                    "Serving cached Treasury auctions ({err_msg})."
                                )),
                                last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                            });
                        } else {
                            providers.push(ProviderMetadata {
                                id: "treasury".into(),
                                label: "U.S. Treasury Fiscal Data".into(),
                                status: "failed".into(),
                                message: Some("Cached Treasury payload is corrupt.".into()),
                                last_updated: None,
                            });
                        }
                    } else {
                        providers.push(ProviderMetadata {
                            id: "treasury".into(),
                            label: "U.S. Treasury Fiscal Data".into(),
                            status: "failed".into(),
                            message: Some("Cached Treasury payload is corrupt.".into()),
                            last_updated: None,
                        });
                    }
                } else {
                    providers.push(ProviderMetadata {
                        id: "treasury".into(),
                        label: "U.S. Treasury Fiscal Data".into(),
                        status: "failed".into(),
                        message: Some(err_msg),
                        last_updated: None,
                    });
                }
            }
        }
    } else if let Some((entry, env)) = treasury_cached_env.as_ref() {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&env.payload) {
            if let Ok(parsed) = parse_treasury_json(&json, from_ms, to_ms, now_ms) {
                let count = parsed.len();
                latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                events.extend(parsed);
                providers.push(ProviderMetadata {
                    id: "treasury".into(),
                    label: "U.S. Treasury Fiscal Data".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} cached Treasury auctions.")),
                    last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                });
            } else {
                providers.push(ProviderMetadata {
                    id: "treasury".into(),
                    label: "U.S. Treasury Fiscal Data".into(),
                    status: "failed".into(),
                    message: Some("Cached Treasury payload is corrupt.".into()),
                    last_updated: None,
                });
            }
        } else {
            providers.push(ProviderMetadata {
                id: "treasury".into(),
                label: "U.S. Treasury Fiscal Data".into(),
                status: "failed".into(),
                message: Some("Cached Treasury payload is corrupt.".into()),
                last_updated: None,
            });
        }
    }

    // 4. Frankfurter / ECB FX feed
    if let Some(fetched) = fx_res {
        match fetched {
            Ok((raw_json, parsed)) => {
                let count = parsed.len();
                events.extend(parsed);
                let ts_ms = current_epoch_ms();
                latest_fetched_ms = latest_fetched_ms.max(ts_ms);
                fresh_payloads.push(("frankfurter", ts_ms, raw_json));
                providers.push(ProviderMetadata {
                    id: "frankfurter".into(),
                    label: "European Central Bank (Frankfurter)".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} ECB FX reference rates.")),
                    last_updated: Some(ms_to_iso(ts_ms)),
                });
            }
            Err(err_msg) => {
                if let Some(entry) = cached.get("frankfurter") {
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&entry.payload) {
                        if let Ok(parsed) = parse_frankfurter_json(&json, from_ms, to_ms) {
                            any_stale = true;
                            latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                            events.extend(parsed);
                            providers.push(ProviderMetadata {
                                id: "frankfurter".into(),
                                label: "European Central Bank (Frankfurter)".into(),
                                status: "degraded".into(),
                                message: Some(format!("Serving cached ECB FX rates ({err_msg}).")),
                                last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                            });
                        } else {
                            providers.push(ProviderMetadata {
                                id: "frankfurter".into(),
                                label: "European Central Bank (Frankfurter)".into(),
                                status: "failed".into(),
                                message: Some("Cached Frankfurter payload is corrupt.".into()),
                                last_updated: None,
                            });
                        }
                    } else {
                        providers.push(ProviderMetadata {
                            id: "frankfurter".into(),
                            label: "European Central Bank (Frankfurter)".into(),
                            status: "failed".into(),
                            message: Some("Cached Frankfurter payload is corrupt.".into()),
                            last_updated: None,
                        });
                    }
                } else {
                    providers.push(ProviderMetadata {
                        id: "frankfurter".into(),
                        label: "European Central Bank (Frankfurter)".into(),
                        status: "failed".into(),
                        message: Some(err_msg),
                        last_updated: None,
                    });
                }
            }
        }
    } else if let Some(entry) = cached.get("frankfurter") {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&entry.payload) {
            if let Ok(parsed) = parse_frankfurter_json(&json, from_ms, to_ms) {
                let count = parsed.len();
                latest_fetched_ms = latest_fetched_ms.max(entry.fetched_at_ms);
                events.extend(parsed);
                providers.push(ProviderMetadata {
                    id: "frankfurter".into(),
                    label: "European Central Bank (Frankfurter)".into(),
                    status: "healthy".into(),
                    message: Some(format!("Loaded {count} cached ECB FX reference rates.")),
                    last_updated: Some(ms_to_iso(entry.fetched_at_ms)),
                });
            } else {
                providers.push(ProviderMetadata {
                    id: "frankfurter".into(),
                    label: "European Central Bank (Frankfurter)".into(),
                    status: "failed".into(),
                    message: Some("Cached Frankfurter payload is corrupt.".into()),
                    last_updated: None,
                });
            }
        } else {
            providers.push(ProviderMetadata {
                id: "frankfurter".into(),
                label: "European Central Bank (Frankfurter)".into(),
                status: "failed".into(),
                message: Some("Cached Frankfurter payload is corrupt.".into()),
                last_updated: None,
            });
        }
    }

    if !fresh_payloads.is_empty() {
        let _ = crate::commands::run_store_blocking(state.clone(), move |store| {
            for (provider_id, fetched_at_ms, payload) in fresh_payloads {
                let _ = store.put_calendar_cache(provider_id, fetched_at_ms, &payload);
            }
            Ok(())
        })
        .await;
    }

    events.sort_by(|a, b| a.scheduled_at.cmp(&b.scheduled_at).then(a.id.cmp(&b.id)));

    Ok(EconomicCalendarResponse {
        events,
        providers,
        from: ms_to_iso(from_ms),
        to: ms_to_iso(to_ms),
        cached_at: if latest_fetched_ms > 0 {
            ms_to_iso(latest_fetched_ms)
        } else {
            now_iso()
        },
        is_stale: any_stale,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rfc3339_offsets_and_dst_for_bls_ics() {
        assert_eq!(parse_rfc3339_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(
            parse_rfc3339_ms("2026-01-01T00:00:00.500Z"),
            Some(1_767_225_600_500)
        );
        assert_eq!(
            parse_rfc3339_ms("2026-06-15T08:30:00-04:00"),
            parse_rfc3339_ms("2026-06-15T12:30:00Z")
        );

        let sample_ics = "\
BEGIN:VCALENDAR\r
BEGIN:VEVENT\r
UID:bls-cpi-jul\r
DTSTART;TZID=America/New_York:20260714T083000\r
SUMMARY:Consumer Price Index\\, June \r
 2026\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:bls-payroll-jan\r
DTSTART;TZID=America/New_York:20260109T083000\r
SUMMARY:Employment Situation\r
END:VEVENT\r
END:VCALENDAR\r
";
        let from_ms = parse_date_param_ms("2026-01-01", false).unwrap();
        let to_ms = parse_date_param_ms("2026-12-31", true).unwrap();
        let events = parse_bls_ics(sample_ics, from_ms, to_ms, from_ms);
        assert_eq!(events.len(), 2);

        // July -> EDT (UTC-4) -> 12:30:00Z
        assert_eq!(events[0].title, "Consumer Price Index, June 2026");
        assert_eq!(events[0].scheduled_at, "2026-07-14T12:30:00.000Z");
        assert_eq!(events[0].impact, "high");
        assert_eq!(events[0].status, "scheduled");
        assert_eq!(
            events[0].source_url.as_deref(),
            Some("https://www.bls.gov/schedule/2026/07_sched.htm")
        );

        // January -> EST (UTC-5) -> 13:30:00Z
        assert_eq!(events[1].scheduled_at, "2026-01-09T13:30:00.000Z");
        assert_eq!(events[1].impact, "high");
    }

    #[test]
    fn parses_and_deduplicates_bea_json() {
        let json = serde_json::json!({
            "Personal Income and Outlays": {
                "release_dates": [
                    "2026-11-27T08:30:00-05:00",
                    "2026-11-27T13:30:00.000Z",
                    "2027-02-01T13:30:00Z"
                ]
            },
            "Corporate Profits": {
                "release_dates": ["2026-11-25T13:30:00Z"]
            }
        });
        let from_ms = parse_date_param_ms("2026-11-20", false).unwrap();
        let to_ms = parse_date_param_ms("2026-11-30", true).unwrap();
        let events = parse_bea_json(&json, from_ms, to_ms, from_ms + 86_400_000).unwrap();
        assert_eq!(events.len(), 2);
        let pce = events.iter().find(|e| e.title.contains("Personal Income")).unwrap();
        assert_eq!(pce.scheduled_at, "2026-11-27T13:30:00.000Z");
        assert_eq!(pce.impact, "high");
        let profits = events.iter().find(|e| e.title == "Corporate Profits").unwrap();
        assert_eq!(profits.impact, "medium");
    }

    #[test]
    fn rejects_oversized_calendar_response_bytes() {
        let mut buf = Vec::new();
        assert!(append_bounded_chunk(&mut buf, b"hello", 8).is_ok());
        assert!(append_bounded_chunk(&mut buf, b"123", 8).is_ok());
        assert_eq!(buf, b"hello123");
        assert!(append_bounded_chunk(&mut buf, b"x", 8).is_err());
    }

    #[test]
    fn parses_and_deduplicates_treasury_auctions_json() {
        let payload = serde_json::json!({
            "data": [
                {
                    "record_date": "2026-07-08",
                    "auction_date": "2026-07-08",
                    "security_type": "Note",
                    "security_term": "10-Year",
                    "high_yield": "4.125",
                    "cusip": "91282C001"
                },
                {
                    "record_date": "2026-07-08",
                    "auction_date": "2026-07-08",
                    "security_type": "Note",
                    "security_term": "10-Year",
                    "high_yield": "4.125",
                    "cusip": "91282C001"
                },
                {
                    "record_date": "2026-01-15",
                    "auction_date": "2026-01-15",
                    "security_type": "Bill",
                    "security_term": "13-Week",
                    "high_yield": "null",
                    "cusip": "912797002"
                }
            ]
        });
        let from_ms = parse_date_param_ms("2026-01-01", false).unwrap();
        let to_ms = parse_date_param_ms("2026-12-31", true).unwrap();
        let now_ms = parse_date_param_ms("2026-08-01", false).unwrap();
        let events = parse_treasury_json(&payload, from_ms, to_ms, now_ms).unwrap();
        assert_eq!(events.len(), 2);

        let ten_yr = events.iter().find(|e| e.title.contains("10-Year")).unwrap();
        assert_eq!(ten_yr.scheduled_at, "2026-07-08T17:00:00.000Z"); // EDT 13:00
        assert_eq!(ten_yr.impact, "medium");
        assert_eq!(ten_yr.status, "released");
        assert_eq!(ten_yr.actual.as_deref(), Some("4.125%"));

        let bill = events.iter().find(|e| e.title.contains("13-Week")).unwrap();
        assert_eq!(bill.scheduled_at, "2026-01-15T18:00:00.000Z"); // EST 13:00
        assert_eq!(bill.impact, "low");
        assert_eq!(bill.status, "scheduled");
        assert_eq!(bill.actual, None);
    }

    #[test]
    fn parses_frankfurter_fx_rates_deterministically() {
        let payload = serde_json::json!({
            "amount": 1.0,
            "base": "USD",
            "date": "2026-12-22",
            "rates": {
                "JPY": 161.68,
                "EUR": 0.93545,
                "BAD": -1.0
            }
        });
        let from_ms = parse_date_param_ms("2026-12-20", false).unwrap();
        let to_ms = parse_date_param_ms("2026-12-25", true).unwrap();
        let events = parse_frankfurter_json(&payload, from_ms, to_ms).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].currency, "EUR");
        assert_eq!(events[0].country.as_deref(), Some("EU"));
        assert_eq!(events[0].scheduled_at, "2026-12-22T15:00:00.000Z");
        assert_eq!(events[0].actual.as_deref(), Some("0.9355"));
        assert_eq!(events[1].currency, "JPY");
        assert_eq!(events[1].country.as_deref(), Some("JP"));

        assert!(parse_frankfurter_json(&serde_json::json!({"base":"USD"}), from_ms, to_ms).is_err());
    }

    #[tokio::test]
    async fn caches_and_isolates_partial_provider_failures_offline() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::{Arc, Mutex};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let bls_hits = Arc::new(AtomicUsize::new(0));
        let bea_hits = Arc::new(AtomicUsize::new(0));
        let treasury_hits = Arc::new(AtomicUsize::new(0));
        let fx_hits = Arc::new(AtomicUsize::new(0));
        let fail_treasury = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let fail_fx = Arc::new(std::sync::atomic::AtomicBool::new(false));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let b_hits = Arc::clone(&bls_hits);
        let e_hits = Arc::clone(&bea_hits);
        let t_hits = Arc::clone(&treasury_hits);
        let f_hits = Arc::clone(&fx_hits);
        let f_treasury = Arc::clone(&fail_treasury);
        let f_fx = Arc::clone(&fail_fx);

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let b_hits = Arc::clone(&b_hits);
                let e_hits = Arc::clone(&e_hits);
                let t_hits = Arc::clone(&t_hits);
                let f_hits = Arc::clone(&f_hits);
                let f_treasury = Arc::clone(&f_treasury);
                let f_fx = Arc::clone(&f_fx);

                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/");

                    let (status, ctype, body) = if path.starts_with("/bls") {
                        b_hits.fetch_add(1, Ordering::Relaxed);
                        (
                            "200 OK",
                            "text/calendar",
                            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;TZID=America/New_York:20261222T083000\r\nSUMMARY:Consumer Price Index\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n".to_string(),
                        )
                    } else if path.starts_with("/bea") {
                        e_hits.fetch_add(1, Ordering::Relaxed);
                        (
                            "200 OK",
                            "application/json",
                            r#"{"Gross Domestic Product":{"release_dates":["2026-12-22T13:30:00Z"]}}"#.to_string(),
                        )
                    } else if path.starts_with("/treasury") {
                        t_hits.fetch_add(1, Ordering::Relaxed);
                        if f_treasury.load(Ordering::Relaxed) {
                            ("503 Service Unavailable", "text/plain", "down".into())
                        } else {
                            (
                                "200 OK",
                                "application/json",
                                r#"{"data":[{"record_date":"2026-12-22","auction_date":"2026-12-22","security_type":"Note","security_term":"10-Year","high_yield":"4.20","cusip":"91282C999"}]}"#.to_string(),
                            )
                        }
                    } else if path.starts_with("/fx") {
                        f_hits.fetch_add(1, Ordering::Relaxed);
                        if f_fx.load(Ordering::Relaxed) {
                            ("500 Internal Server Error", "text/plain", "err".into())
                        } else {
                            (
                                "200 OK",
                                "application/json",
                                r#"{"amount":1.0,"base":"USD","date":"2026-12-22","rates":{"EUR":0.935}}"#.to_string(),
                            )
                        }
                    } else {
                        ("404 Not Found", "text/plain", "not found".into())
                    };

                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = zt_workstation_local::Store::open(dir.path()).unwrap();
        let state = LocalState(Arc::new(Mutex::new(Ok(store))));

        let bls_url = format!("http://{addr}/bls");
        let bea_url = format!("http://{addr}/bea");
        let treasury_url = format!("http://{addr}/treasury");
        let fx_url = format!("http://{addr}/fx");
        let endpoints = CalendarEndpoints {
            bls_url: &bls_url,
            bea_url: &bea_url,
            treasury_base_url: &treasury_url,
            frankfurter_url: &fx_url,
        };

        // 1. Cold fetch populates all 4 providers
        let r1 = fetch_local_calendar_with_endpoints(
            &state,
            "2026-12-21",
            "2026-12-23",
            false,
            endpoints,
        )
        .await
        .unwrap();
        assert!(!r1.is_stale);
        assert_eq!(r1.providers.len(), 4);
        assert_eq!(r1.events.len(), 4);
        assert_eq!(treasury_hits.load(Ordering::Relaxed), 1);

        // 2. Warm fetch uses cache with 0 extra HTTP requests
        let r2 = fetch_local_calendar_with_endpoints(
            &state,
            "2026-12-21",
            "2026-12-23",
            false,
            endpoints,
        )
        .await
        .unwrap();
        assert_eq!(r2.events.len(), 4);
        assert_eq!(treasury_hits.load(Ordering::Relaxed), 1);
        assert_eq!(fx_hits.load(Ordering::Relaxed), 1);

        // 2b. Narrow cached Treasury envelope -> wider query triggers Treasury refetch
        {
            let mut guard = state.0.lock().unwrap();
            let s = guard.as_mut().unwrap();
            let narrow_env = serde_json::json!({
                "fromMs": parse_date_param_ms("2026-12-22", false).unwrap(),
                "toMs": parse_date_param_ms("2026-12-22", true).unwrap(),
                "payload": r#"{"data":[]}"#
            });
            s.put_calendar_cache("treasury", current_epoch_ms(), &narrow_env.to_string())
                .unwrap();
        }
        let r2b = fetch_local_calendar_with_endpoints(
            &state,
            "2026-12-21",
            "2026-12-23",
            false,
            endpoints,
        )
        .await
        .unwrap();
        assert_eq!(treasury_hits.load(Ordering::Relaxed), 2);
        assert_eq!(r2b.events.len(), 4);

        // 3. Wider window triggers Treasury refetch when uncovered, then fail_treasury+fail_fx
        // Simulate aged treasury cache + missing frankfurter cache, with both failing HTTP
        fail_treasury.store(true, Ordering::Relaxed);
        fail_fx.store(true, Ordering::Relaxed);
        {
            let mut guard = state.0.lock().unwrap();
            let s = guard.as_mut().unwrap();
            let old_ms = current_epoch_ms() - CALENDAR_CACHE_TTL_MS - 10_000;
            let env = serde_json::json!({
                "fromMs": parse_date_param_ms("2026-12-21", false).unwrap(),
                "toMs": parse_date_param_ms("2026-12-23", true).unwrap(),
                "payload": r#"{"data":[{"record_date":"2026-12-22","auction_date":"2026-12-22","security_type":"Note","security_term":"10-Year","high_yield":"4.20","cusip":"91282C999"}]}"#
            });
            s.put_calendar_cache("treasury", old_ms, &env.to_string()).unwrap();
            // Age frankfurter cache too, wait - let's test cold-failed frankfurter by writing an invalid/empty or deleting?
            // Actually, if frankfurter cache is aged and fails HTTP -> degraded, OR if we use a fresh store with only treasury cached -> frankfurter is "failed"!
        }
        let r3 = fetch_local_calendar_with_endpoints(
            &state,
            "2026-12-21",
            "2026-12-23",
            false,
            endpoints,
        )
        .await
        .unwrap();
        assert!(r3.is_stale);
        let t_meta = r3.providers.iter().find(|p| p.id == "treasury").unwrap();
        assert_eq!(t_meta.status, "degraded");

        // Fresh store with BLS/BEA/Treasury cached (treasury stale) and NO frankfurter cache -> frankfurter "failed"
        let dir2 = tempfile::tempdir().unwrap();
        let mut store2 = zt_workstation_local::Store::open(dir2.path()).unwrap();
        let fresh_ms = current_epoch_ms();
        store2
            .put_calendar_cache(
                "bls",
                fresh_ms,
                "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;TZID=America/New_York:20261222T083000\r\nSUMMARY:Consumer Price Index\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
            )
            .unwrap();
        let state2 = LocalState(Arc::new(Mutex::new(Ok(store2))));
        let r4 = fetch_local_calendar_with_endpoints(
            &state2,
            "2026-12-21",
            "2026-12-23",
            false,
            endpoints,
        )
        .await
        .unwrap();
        let fx_meta = r4.providers.iter().find(|p| p.id == "frankfurter").unwrap();
        assert_eq!(fx_meta.status, "failed");
        assert!(r4.providers.iter().any(|p| p.id == "bls" && p.status == "healthy"));

        server.abort();
    }

    #[tokio::test]
    async fn rejects_invalid_calendar_dates_and_pre_1970_queries() {
        assert!(parse_rfc3339_ms("2026-02-31T00:00:00Z").is_none());
        assert!(parse_date_param_ms("2026-02-30", false).is_none());
        assert!(parse_frankfurter_json(
            &serde_json::json!({"base": "USD", "date": "2026-02-30", "rates": {"EUR": 0.9}}),
            0,
            i64::MAX
        )
        .is_err());

        let t_events = parse_treasury_json(
            &serde_json::json!({
                "data": [{
                    "auction_date": "2026-02-31",
                    "security_type": "Note",
                    "security_term": "10-Year",
                    "high_yield": "4.2"
                }]
            }),
            0,
            i64::MAX,
            0,
        )
        .unwrap();
        assert!(t_events.is_empty());

        let dir = tempfile::tempdir().unwrap();
        let store = zt_workstation_local::Store::open(dir.path()).unwrap();
        let state = LocalState(std::sync::Arc::new(std::sync::Mutex::new(Ok(store))));
        let endpoints = CalendarEndpoints {
            bls_url: "http://127.0.0.1:9/bls",
            bea_url: "http://127.0.0.1:9/bea",
            treasury_base_url: "http://127.0.0.1:9/treasury",
            frankfurter_url: "http://127.0.0.1:9/fx",
        };
        assert!(
            fetch_local_calendar_with_endpoints(&state, "1960-01-01", "1960-01-05", false, endpoints)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn historical_treasury_query_is_not_truncated_by_now_ms_widening() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/");
                    let (status, ctype, body) = if path.starts_with("/bls") {
                        ("200 OK", "text/calendar", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;TZID=America/New_York:20260115T083000\r\nSUMMARY:CPI\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n".to_string())
                    } else if path.starts_with("/bea") {
                        ("200 OK", "application/json", r#"{"GDP":{"release_dates":[]}}"#.to_string())
                    } else if path.starts_with("/fx") {
                        ("200 OK", "application/json", r#"{"base":"USD","date":"2026-01-15","rates":{"EUR":0.9}}"#.to_string())
                    } else if path.starts_with("/treasury") {
                        // Simulate Fiscal Data sort=-auction_date&page[size]=100:
                        // If filter spans through late 2026, newest 100 rows are all 2026-08..2026-12 and Jan 2026 is truncated!
                        let spans_late_2026 = path.contains("auction_date:lte:2027") || path.contains("auction_date:lte:2026-12");
                        let body = if spans_late_2026 {
                            let rows: Vec<serde_json::Value> = (0..100)
                                .map(|i| {
                                    serde_json::json!({
                                        "auction_date": "2026-12-01",
                                        "security_type": "Bill",
                                        "security_term": format!("Term-{i}"),
                                        "high_yield": "4.0",
                                        "cusip": format!("C{i:03}")
                                    })
                                })
                                .collect();
                            serde_json::json!({ "data": rows }).to_string()
                        } else {
                            serde_json::json!({
                                "data": [{
                                    "auction_date": "2026-01-15",
                                    "security_type": "Note",
                                    "security_term": "10-Year",
                                    "high_yield": "4.10",
                                    "cusip": "91282C115"
                                }]
                            })
                            .to_string()
                        };
                        ("200 OK", "application/json", body)
                    } else {
                        ("404 Not Found", "text/plain", "nf".into())
                    };
                    let resp = format!("HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = zt_workstation_local::Store::open(dir.path()).unwrap();
        let state = LocalState(std::sync::Arc::new(std::sync::Mutex::new(Ok(store))));
        let endpoints = CalendarEndpoints {
            bls_url: &format!("http://{addr}/bls"),
            bea_url: &format!("http://{addr}/bea"),
            treasury_base_url: &format!("http://{addr}/treasury"),
            frankfurter_url: &format!("http://{addr}/fx"),
        };

        let res = fetch_local_calendar_with_endpoints(&state, "2026-01-01", "2026-01-31", false, endpoints)
            .await
            .unwrap();
        assert!(
            res.events.iter().any(|e| e.id.starts_with("ust:") && e.scheduled_at.starts_with("2026-01-15")),
            "expected Jan 2026 Treasury auction, got: {:?}",
            res.events
        );

        server.abort();
    }

    #[tokio::test]
    async fn treasury_envelope_near_limit_does_not_fail_calendar_rpc() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0_u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/");
                    let (status, ctype, body) = if path.starts_with("/bls") {
                        ("200 OK", "text/calendar", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART;TZID=America/New_York:20261222T083000\r\nSUMMARY:CPI\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n".to_string())
                    } else if path.starts_with("/bea") {
                        ("200 OK", "application/json", r#"{"GDP":{"release_dates":["2026-12-22T13:30:00Z"]}}"#.to_string())
                    } else if path.starts_with("/fx") {
                        ("200 OK", "application/json", r#"{"base":"USD","date":"2026-12-22","rates":{"EUR":0.93}}"#.to_string())
                    } else if path.starts_with("/treasury") {
                        // Raw JSON under 4 MiB, but full of quotes so JSON-escaping in TreasuryCacheEnvelope exceeds 4 MiB!
                        let prefix = r#"{"data":[{"auction_date":"2026-12-22","security_type":"Note","security_term":"10-Year","high_yield":"4.2","cusip":"91282C999","pad":""#;
                        let pad_len = MAX_CALENDAR_CACHE_BYTES - prefix.len() - 10;
                        let mut body = String::with_capacity(MAX_CALENDAR_CACHE_BYTES);
                        body.push_str(prefix);
                        for _ in 0..(pad_len / 2) {
                            body.push_str("\\\"");
                        }
                        body.push_str(r#""}]}"#);
                        assert!(body.len() <= MAX_CALENDAR_CACHE_BYTES);
                        ("200 OK", "application/json", body)
                    } else {
                        ("404 Not Found", "text/plain", "nf".into())
                    };
                    let resp = format!("HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = zt_workstation_local::Store::open(dir.path()).unwrap();
        let state = LocalState(std::sync::Arc::new(std::sync::Mutex::new(Ok(store))));
        let endpoints = CalendarEndpoints {
            bls_url: &format!("http://{addr}/bls"),
            bea_url: &format!("http://{addr}/bea"),
            treasury_base_url: &format!("http://{addr}/treasury"),
            frankfurter_url: &format!("http://{addr}/fx"),
        };

        let res = fetch_local_calendar_with_endpoints(&state, "2026-12-21", "2026-12-23", false, endpoints)
            .await
            .expect("Oversized TreasuryCacheEnvelope must not fail calendar RPC");
        assert!(res.events.iter().any(|e| e.id.starts_with("ust:")));
        assert!(res.providers.iter().any(|p| p.id == "treasury" && p.status == "healthy"));

        server.abort();
    }

    #[tokio::test]
    async fn emits_failed_metadata_for_corrupt_cached_treasury_and_frankfurter() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = zt_workstation_local::Store::open(dir.path()).unwrap();
        let now_ms = current_epoch_ms();
        let from_ms = parse_date_param_ms("2026-12-21", false).unwrap();
        let to_ms = parse_date_param_ms("2026-12-23", true).unwrap();

        store.put_calendar_cache("bls", now_ms, "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n").unwrap();
        store.put_calendar_cache("bea", now_ms, "{bad").unwrap();
        let bad_treasury_env = serde_json::json!({
            "fromMs": from_ms,
            "toMs": to_ms,
            "payload": "{bad"
        });
        store.put_calendar_cache("treasury", now_ms, &bad_treasury_env.to_string()).unwrap();
        store.put_calendar_cache("frankfurter", now_ms, "{bad").unwrap();

        let state = LocalState(std::sync::Arc::new(std::sync::Mutex::new(Ok(store))));
        let endpoints = CalendarEndpoints {
            bls_url: "http://127.0.0.1:9/bls",
            bea_url: "http://127.0.0.1:9/bea",
            treasury_base_url: "http://127.0.0.1:9/treasury",
            frankfurter_url: "http://127.0.0.1:9/fx",
        };
        let res = fetch_local_calendar_with_endpoints(&state, "2026-12-21", "2026-12-23", false, endpoints)
            .await
            .unwrap();
        assert!(res.providers.iter().any(|p| p.id == "treasury" && p.status == "failed"));
        assert!(res.providers.iter().any(|p| p.id == "frankfurter" && p.status == "failed"));
    }
}
