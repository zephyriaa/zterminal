use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::commands::{format_timestamp_iso, now_iso, LocalState};
use crate::market_stream::ensure_rustls_provider;
use zt_workstation_local::MAX_CALENDAR_CACHE_BYTES;

const BLS_FEED_URL: &str = "https://www.bls.gov/schedule/news_release/bls.ics";
const BEA_FEED_URL: &str = "https://apps.bea.gov/API/signup/release_dates.json";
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

/// Howard Hinnant's civil-from-days inverse: days since 1970-01-01.
fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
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
    if month < 3 || month > 11 {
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

/// Parses RFC 3339 timestamps (`YYYY-MM-DDTHH:MM:SS(.fff)(Z|+HH:MM|-HH:MM)`) into Unix ms.
pub(crate) fn parse_rfc3339_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 20 || s.as_bytes().get(10) != Some(&b'T') {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    if s.as_bytes().get(4) != Some(&b'-') || s.as_bytes().get(7) != Some(&b'-') {
        return None;
    }
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: u32 = s.get(11..13)?.parse().ok()?;
    let minute: u32 = s.get(14..16)?.parse().ok()?;
    let second: u32 = s.get(17..19)?.parse().ok()?;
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
        let year: i64 = s.get(0..4)?.parse().ok()?;
        let month: u32 = s.get(5..7)?.parse().ok()?;
        let day: u32 = s.get(8..10)?.parse().ok()?;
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
    let year: i64 = core.get(0..4)?.parse().ok()?;
    let month: u32 = core.get(4..6)?.parse().ok()?;
    let day: u32 = core.get(6..8)?.parse().ok()?;
    let hour: u32 = core.get(9..11)?.parse().ok()?;
    let minute: u32 = core.get(11..13)?.parse().ok()?;
    let second: u32 = core.get(13..15)?.parse().ok()?;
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

pub async fn fetch_local_calendar(
    state: &LocalState,
    from_raw: &str,
    to_raw: &str,
    refresh: bool,
) -> Result<EconomicCalendarResponse, String> {
    let from_ms = parse_date_param_ms(from_raw, false)
        .ok_or_else(|| "Invalid 'from' calendar timestamp".to_string())?;
    let to_ms = parse_date_param_ms(to_raw, true)
        .ok_or_else(|| "Invalid 'to' calendar timestamp".to_string())?;
    if from_ms > to_ms {
        return Err("'from' date must be before or equal to 'to' date".into());
    }
    if to_ms - from_ms > MAX_WINDOW_MS {
        return Err("Requested calendar range exceeds maximum 31-day window".into());
    }

    let now_ms = current_epoch_ms();
    let cached: HashMap<&'static str, zt_workstation_local::CalendarCacheEntry> = {
        let guard = state.0.lock().map_err(|e| e.to_string())?;
        let store = guard.as_ref().map_err(|e| e.clone())?;
        let mut map = HashMap::new();
        for provider_id in ["bls", "bea"] {
            if let Ok(Some(entry)) = store.get_calendar_cache(provider_id) {
                map.insert(provider_id, entry);
            }
        }
        map
    };

    let should_fetch = |provider_id: &'static str| -> bool {
        let Some(entry) = cached.get(provider_id) else {
            return true;
        };
        let age = now_ms.saturating_sub(entry.fetched_at_ms);
        if refresh {
            return age >= MANUAL_REFRESH_COOLDOWN_MS;
        }
        age >= CALENDAR_CACHE_TTL_MS
    };

    let fetch_bls = should_fetch("bls");
    let fetch_bea = should_fetch("bea");

    let client = if fetch_bls || fetch_bea {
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

    let mut fresh_payloads: Vec<(&'static str, i64, String)> = Vec::new();
    let mut events = Vec::new();
    let mut providers = Vec::new();
    let mut any_stale = false;
    let mut latest_fetched_ms = 0_i64;

    // 1. BLS feed
    if fetch_bls {
        let cli = client.as_ref().expect("client built when fetching");
        let fetched = async {
            let resp = cli
                .get(BLS_FEED_URL)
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
    if fetch_bea {
        let cli = client.as_ref().expect("client built when fetching");
        let fetched = async {
            let resp = cli
                .get(BEA_FEED_URL)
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

    if !fresh_payloads.is_empty() {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let store = guard.as_mut().map_err(|e| e.clone())?;
        for (provider_id, fetched_at_ms, payload) in fresh_payloads {
            store.put_calendar_cache(provider_id, fetched_at_ms, &payload)?;
        }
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
}
