use crate::auth::{AuthManager, CloudApiResponse, NativeSessionPublic};
use crate::calendar::{fetch_local_calendar, EconomicCalendarResponse};
use crate::helper::{HelperPairingInfo, HelperStatus, HelperSupervisor};
use crate::market_stream::{ensure_rustls_provider, MarketStreamManager};
use std::collections::HashMap;
use std::sync::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use zt_workstation_local::{
    ChartBar, Import, MirroredWorkspaceInput, MirroredWorkspaceRow, Store, Summary, Workspace,
};

pub struct LocalState(pub Mutex<Result<Store, String>>);

pub struct SyncRegistry {
    pub item_status: HashMap<String, (SyncStatus, String)>,
}

impl Default for SyncRegistry {
    fn default() -> Self {
        let mut item_status = HashMap::new();
        let now = now_iso();
        item_status.insert("study-ema-20".into(), (SyncStatus::Local, now.clone()));
        item_status.insert("study-vwap".into(), (SyncStatus::Synced, now.clone()));
        item_status.insert("study-bollinger-20".into(), (SyncStatus::Local, now.clone()));
        item_status.insert("study-donchian-20".into(), (SyncStatus::Local, now));
        Self { item_status }
    }
}

pub fn format_timestamp_iso(secs: u64, millis: u32) -> String {
    let mut days = (secs / 86400) as i64;
    let mut day_secs = (secs % 86400) as u32;

    let hours = day_secs / 3600;
    day_secs %= 3600;
    let minutes = day_secs / 60;
    let seconds = day_secs % 60;

    days += 719468;
    let era = (if days >= 0 { days } else { days - 146096 }) / 146097;
    let doe = (days - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        y, m, d, hours, minutes, seconds, millis
    )
}

pub fn now_iso() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_timestamp_iso(duration.as_secs(), duration.subsec_millis())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SyncStatus {
    Local,
    Cloud,
    Synced,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntity {
    pub id: String,
    pub name: String,
    pub sync_status: SyncStatus,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyEntity {
    pub id: String,
    pub name: String,
    pub description: String,
    pub sync_status: SyncStatus,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardData {
    pub workspaces: Vec<WorkspaceEntity>,
    pub studies: Vec<StudyEntity>,
}

fn ensure_local_window(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    if !local_window(window.label(), &url, cfg!(debug_assertions)) {
        return Err("Local workstation commands require a bundled ZTerminal window".into());
    }
    Ok(())
}

fn with_store<T>(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    action: impl FnOnce(&mut Store) -> Result<T, String>,
) -> Result<T, String> {
    ensure_local_window(&window)?;
    // ponytail: one connection for a single-user window; move work off-thread if measured latency warrants it.
    let mut state = state.0.lock().map_err(|e| e.to_string())?;
    let store = state.as_mut().map_err(|e| e.clone())?;
    action(store)
}

fn local_window(label: &str, url: &tauri::Url, development: bool) -> bool {
    (label == "main" || label.starts_with("workspace-"))
        && (url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
            || url.scheme() == "http"
                && url.host_str() == Some("tauri.localhost")
                && url.port().is_none()
            || development
                && url.scheme() == "http"
                && url.host_str() == Some("127.0.0.1")
                && url.port() == Some(3000))
}

fn is_valid_uuid(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    bytes.iter().enumerate().all(|(idx, byte)| match idx {
        8 | 13 | 18 | 23 => *byte == b'-',
        _ => byte.is_ascii_hexdigit(),
    })
}

fn sanitize_export_filename(filename: &str) -> String {
    let base = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .replace("..", "");
    let cleaned: String = base
        .chars()
        .filter(|ch| !ch.is_control() && !matches!(ch, '/' | '\\' | '\0'))
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "zterminal-export.json".into()
    } else {
        trimmed.into()
    }
}

#[tauri::command]
pub fn list_workspaces(
    window: WebviewWindow,
    state: State<'_, LocalState>,
) -> Result<Vec<Summary>, String> {
    with_store(window, state, |s| s.list())
}

#[tauri::command]
pub fn restore_workspace(
    window: WebviewWindow,
    state: State<'_, LocalState>,
) -> Result<Option<Workspace>, String> {
    with_store(window, state, |s| s.restore())
}

#[tauri::command]
pub fn open_workspace(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    id: String,
) -> Result<Workspace, String> {
    with_store(window, state, |s| s.select(&id))
}

#[tauri::command]
pub fn create_workspace(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    id: String,
    name: String,
) -> Result<Workspace, String> {
    with_store(window, state, |s| s.create(id, name))
}

#[tauri::command]
pub fn save_workspace(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    id: String,
    revision: u64,
    name: String,
    from: Option<i64>,
    to: Option<i64>,
) -> Result<Workspace, String> {
    with_store(window, state, |s| s.save(&id, revision, name, from, to))
}

#[tauri::command]
pub fn import_history(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    id: String,
    revision: u64,
    input: Import,
) -> Result<Workspace, String> {
    with_store(window, state, |s| s.import(&id, revision, input))
}

#[tauri::command]
pub fn load_scene(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    id: String,
    first: usize,
    count: usize,
) -> Result<Vec<ChartBar>, String> {
    with_store(window, state, |s| s.scene(&id, first, count))
}

#[tauri::command]
pub fn resize_window(window: WebviewWindow, width: u32, height: u32) -> Result<(), String> {
    ensure_local_window(&window)?;
    if width == 0 || height == 0 {
        return Err("Window dimensions must be positive integers".into());
    }
    let clamped_w = width.max(320);
    let clamped_h = height.max(240);
    window
        .set_size(tauri::Size::Logical(tauri::LogicalSize {
            width: clamped_w as f64,
            height: clamped_h as f64,
        }))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn minimize_window(window: WebviewWindow) -> Result<(), String> {
    ensure_local_window(&window)?;
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn maximize_window(window: WebviewWindow) -> Result<(), String> {
    ensure_local_window(&window)?;
    let is_maximized = window.is_maximized().map_err(|e| e.to_string())?;
    if is_maximized {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn close_window(window: WebviewWindow) -> Result<(), String> {
    ensure_local_window(&window)?;
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_workspace_window(
    app: tauri::AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<String, String> {
    ensure_local_window(&window)?;
    if !is_valid_uuid(&id) {
        return Err("Invalid workspace UUID".into());
    }
    let normalized = id.to_ascii_lowercase();
    let label = format!("workspace-{normalized}");
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let created = WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(format!("workspaces/session?id={normalized}").into()),
    )
    .title("ZTerminal — Workspace")
    .inner_size(1440.0, 900.0)
    .min_inner_size(1024.0, 680.0)
    .decorations(false)
    .build()
    .map_err(|e| e.to_string())?;
    let _ = created.show();
    let _ = created.set_focus();
    Ok(label)
}

#[tauri::command]
pub fn focus_main_window(app: tauri::AppHandle, window: WebviewWindow) -> Result<bool, String> {
    ensure_local_window(&window)?;
    if window.label() == "main" {
        return Ok(false);
    }
    if let Some(main_window) = app.get_webview_window("main") {
        let _ = main_window.show();
        let _ = main_window.unminimize();
        let _ = main_window.set_focus();
        return Ok(true);
    }
    let main_window =
        WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("workspaces".into()))
            .title("ZTerminal — Quantitative Workstation")
            .inner_size(1440.0, 900.0)
            .min_inner_size(1024.0, 680.0)
            .decorations(false)
            .build()
            .map_err(|e| e.to_string())?;
    let _ = main_window.show();
    let _ = main_window.set_focus();
    Ok(true)
}

#[tauri::command]
pub fn open_external_url(
    app: tauri::AppHandle,
    window: WebviewWindow,
    url: String,
) -> Result<(), String> {
    ensure_local_window(&window)?;
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("Only http/https external URLs are permitted".into());
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

const MAX_EXPORT_BYTES: usize = 32 * 1024 * 1024;

fn decode_export_base64(input: &str) -> Result<Vec<u8>, String> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    let trimmed = input.trim();
    let payload = if trimmed.starts_with("data:") {
        let (_, encoded) = trimmed
            .split_once(";base64,")
            .ok_or_else(|| "Export data URL must use base64 encoding".to_string())?;
        encoded.trim()
    } else {
        trimmed
    };

    if payload.is_empty() {
        return Err("Export payload cannot be empty".into());
    }
    let max_encoded_len = (MAX_EXPORT_BYTES / 3 + 2) * 4;
    if payload.len() > max_encoded_len {
        return Err("Export exceeds 32 MB size limit".into());
    }

    let bytes = STANDARD
        .decode(payload)
        .map_err(|e| format!("Invalid base64 export payload: {e}"))?;
    if bytes.is_empty() {
        return Err("Export payload cannot be empty".into());
    }
    if bytes.len() > MAX_EXPORT_BYTES {
        return Err("Export exceeds 32 MB size limit".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn save_export_file(
    app: tauri::AppHandle,
    window: WebviewWindow,
    filename: String,
    contents: String,
) -> Result<bool, String> {
    ensure_local_window(&window)?;
    if contents.len() > MAX_EXPORT_BYTES {
        return Err("Export exceeds 32 MB size limit".into());
    }
    let safe_name = sanitize_export_filename(&filename);
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .blocking_save_file();
        let Some(file_path) = picked else {
            return Ok(false);
        };
        let path = file_path.into_path().map_err(|e| e.to_string())?;
        std::fs::write(path, contents.as_bytes()).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_binary_export_file(
    app: tauri::AppHandle,
    window: WebviewWindow,
    filename: String,
    base64_data: String,
) -> Result<bool, String> {
    ensure_local_window(&window)?;
    let bytes = decode_export_base64(&base64_data)?;
    let safe_name = sanitize_export_filename(&filename);
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .blocking_save_file();
        let Some(file_path) = picked else {
            return Ok(false);
        };
        let path = file_path.into_path().map_err(|e| e.to_string())?;
        std::fs::write(path, &bytes).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn fetch_dashboard_data(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    sync_state: State<'_, Mutex<SyncRegistry>>,
) -> Result<DashboardData, String> {
    ensure_local_window(&window)?;
    let mut sync_guard = sync_state.lock().map_err(|e| e.to_string())?;
    let mut workspaces = Vec::new();

    if let Ok(mut store_guard) = state.0.lock() {
        if let Ok(store) = store_guard.as_mut() {
            if let Ok(summaries) = store.list() {
                for summary in summaries {
                    let (status, updated_at) = sync_guard
                        .item_status
                        .entry(summary.id.clone())
                        .or_insert_with(|| {
                            let ts = summary
                                .updated_at_ms
                                .map(|ms| format_timestamp_iso(ms / 1000, (ms % 1000) as u32))
                                .unwrap_or_else(now_iso);
                            (SyncStatus::Local, ts)
                        });
                    workspaces.push(WorkspaceEntity {
                        id: summary.id,
                        name: summary.name,
                        sync_status: *status,
                        updated_at: updated_at.clone(),
                    });
                }
            }
        }
    }

    if workspaces.is_empty() {
        let (status, updated_at) = sync_guard
            .item_status
            .entry("workspace-default".into())
            .or_insert_with(|| (SyncStatus::Local, now_iso()));
        workspaces.push(WorkspaceEntity {
            id: "workspace-default".into(),
            name: "Default Quantitative Desk".into(),
            sync_status: *status,
            updated_at: updated_at.clone(),
        });
    }

    let default_studies = [
        ("study-ema-20", "EMA (20)", "Exponential Moving Average trend indicator"),
        ("study-vwap", "VWAP", "Volume Weighted Average Price session benchmark"),
        ("study-bollinger-20", "Bollinger Bands", "Volatility bands with 2.0 standard deviation"),
        ("study-donchian-20", "Donchian Channels", "Highest high and lowest low price channels"),
    ];

    let mut studies = Vec::new();
    for (id, name, desc) in default_studies {
        let (status, updated_at) = sync_guard
            .item_status
            .entry(id.into())
            .or_insert_with(|| (SyncStatus::Local, now_iso()));
        studies.push(StudyEntity {
            id: id.into(),
            name: name.into(),
            description: desc.into(),
            sync_status: *status,
            updated_at: updated_at.clone(),
        });
    }

    Ok(DashboardData {
        workspaces,
        studies,
    })
}

#[tauri::command]
pub fn trigger_sync(
    window: WebviewWindow,
    id: String,
    sync_state: State<'_, Mutex<SyncRegistry>>,
) -> Result<SyncStatus, String> {
    ensure_local_window(&window)?;
    if id.trim().is_empty() {
        return Err("Sync ID cannot be empty".into());
    }

    let mut sync_guard = sync_state.lock().map_err(|e| e.to_string())?;
    let now = now_iso();
    sync_guard.item_status.insert(id, (SyncStatus::Synced, now));
    Ok(SyncStatus::Synced)
}

#[tauri::command]
pub async fn ensure_local_helper(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<HelperStatus, String> {
    ensure_local_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<HelperSupervisor>().ensure_running(&app)
    })
    .await
    .map_err(|e| format!("Helper startup task failed: {e}"))?
}

#[tauri::command]
pub async fn get_helper_pairing_code(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<Option<HelperPairingInfo>, String> {
    ensure_local_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<HelperSupervisor>().read_pairing_code(&app)
    })
    .await
    .map_err(|e| format!("Pairing lookup task failed: {e}"))?
}

#[tauri::command]
pub fn mirror_workspace_snapshot(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    record: MirroredWorkspaceInput,
) -> Result<String, String> {
    with_store(window, state, |s| s.mirror_workspace_snapshot(record))
}

#[tauri::command]
pub fn list_mirrored_workspaces(
    window: WebviewWindow,
    state: State<'_, LocalState>,
) -> Result<Vec<MirroredWorkspaceRow>, String> {
    with_store(window, state, |s| s.list_mirrored_workspaces())
}

#[tauri::command]
pub fn delete_mirrored_workspace(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    id: String,
) -> Result<bool, String> {
    with_store(window, state, |s| s.delete_mirrored_workspace(&id))
}

fn validate_deribit_currency(currency: &str) -> Result<&'static str, String> {
    match currency.trim().to_ascii_uppercase().as_str() {
        "BTC" => Ok("BTC"),
        "ETH" => Ok("ETH"),
        other => Err(format!(
            "Unsupported Deribit currency '{other}'. Allowed: BTC, ETH"
        )),
    }
}

#[tauri::command]
pub async fn fetch_deribit_gex(
    window: WebviewWindow,
    currency: String,
) -> Result<serde_json::Value, String> {
    ensure_local_window(&window)?;
    let normalized = validate_deribit_currency(&currency)?;
    ensure_rustls_provider();

    let url = format!(
        "https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency={normalized}&kind=option"
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|e| format!("Deribit request failed: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Deribit API error: HTTP {}",
            response.status().as_u16()
        ));
    }

    let json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Invalid Deribit response payload: {e}"))?;

    if !json.get("result").is_some_and(serde_json::Value::is_array) {
        return Err("Invalid response format from Deribit API".into());
    }

    Ok(json)
}

#[tauri::command]
pub fn stop_market_stream(
    window: WebviewWindow,
    manager: State<'_, MarketStreamManager>,
    provider: Option<String>,
    symbol: Option<String>,
) -> Result<usize, String> {
    ensure_local_window(&window)?;
    manager.stop_stream(provider.as_deref(), symbol.as_deref())
}

#[tauri::command]
pub async fn start_native_sign_in(
    app: tauri::AppHandle,
    window: WebviewWindow,
    auth: State<'_, AuthManager>,
) -> Result<NativeSessionPublic, String> {
    ensure_local_window(&window)?;
    auth.start_sign_in(&app).await
}

#[tauri::command]
pub async fn get_native_session(
    app: tauri::AppHandle,
    window: WebviewWindow,
    auth: State<'_, AuthManager>,
) -> Result<Option<NativeSessionPublic>, String> {
    ensure_local_window(&window)?;
    auth.get_session(&app).await
}

#[tauri::command]
pub async fn sign_out_native(
    app: tauri::AppHandle,
    window: WebviewWindow,
    auth: State<'_, AuthManager>,
) -> Result<(), String> {
    ensure_local_window(&window)?;
    auth.sign_out(&app).await
}

#[tauri::command]
pub async fn cloud_api_request(
    app: tauri::AppHandle,
    window: WebviewWindow,
    auth: State<'_, AuthManager>,
    method: String,
    path: String,
    body: Option<serde_json::Value>,
) -> Result<CloudApiResponse, String> {
    ensure_local_window(&window)?;
    auth.cloud_api_request(&app, &method, &path, body).await
}

#[tauri::command]
pub async fn fetch_local_economic_calendar(
    window: WebviewWindow,
    state: State<'_, LocalState>,
    from: String,
    to: String,
    refresh: Option<bool>,
) -> Result<EconomicCalendarResponse, String> {
    ensure_local_window(&window)?;
    fetch_local_calendar(&state, &from, &to, refresh.unwrap_or(false)).await
}

#[tauri::command]
pub fn stream_market_data(
    app: tauri::AppHandle,
    window: WebviewWindow,
    manager: State<'_, MarketStreamManager>,
    symbol: String,
    provider: String,
    on_event: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<(), String> {
    ensure_local_window(&window)?;

    if symbol.trim().is_empty() {
        return Err("Market symbol cannot be empty".into());
    }
    if provider.trim().is_empty() {
        return Err("Provider identifier cannot be empty".into());
    }

    let normalized_provider = provider.to_lowercase();
    let supported_providers = ["binance", "gateio", "gate", "bybit", "okx", "coinbase"];
    if !supported_providers.contains(&normalized_provider.as_str()) {
        return Err(format!(
            "Unsupported provider '{}'. Supported: {}",
            provider,
            supported_providers.join(", ")
        ));
    }
    if normalized_provider == "coinbase" {
        return Err("Coinbase direct market streams are disabled in desktop mode.".into());
    }

    let normalized_symbol = symbol.to_uppercase();
    let channel = on_event.map(|id| id.channel_on(AsRef::<tauri::Webview<_>>::as_ref(&window).clone()));
    manager.start_stream(app, &normalized_provider, &normalized_symbol, channel)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_local_main_window_can_use_storage() {
        for (url, development, allowed) in [
            ("http://tauri.localhost/", false, true),
            ("tauri://localhost/", false, true),
            ("https://zterminal.dpdns.org/terminal", true, false),
            ("http://tauri.localhost:8000/", false, false),
            ("http://127.0.0.1:3000/", false, false),
            ("http://127.0.0.1:3000/", true, true),
            ("http://127.0.0.1:1420/", true, false),
            ("http://localhost:3000/", true, false),
            ("file:///C:/workspace.html", true, false),
        ] {
            let url = tauri::Url::parse(url).unwrap();
            assert_eq!(local_window("main", &url, development), allowed);
            assert_eq!(
                local_window("workspace-123e4567-e89b-12d3-a456-426614174000", &url, development),
                allowed
            );
            assert!(!local_window("other", &url, development));
        }
    }

    #[test]
    fn validates_workspace_uuids() {
        assert!(is_valid_uuid("123e4567-e89b-12d3-a456-426614174000"));
        assert!(is_valid_uuid("ABCDEF01-2345-6789-ABCD-EF0123456789"));
        assert!(!is_valid_uuid("not-a-uuid"));
        assert!(!is_valid_uuid("123e4567e89b12d3a456426614174000"));
        assert!(!is_valid_uuid("123e4567-e89b-12d3-a456-42661417400g"));
    }

    #[test]
    fn sanitizes_export_filenames() {
        assert_eq!(
            sanitize_export_filename("../../etc/passwd"),
            "passwd"
        );
        assert_eq!(
            sanitize_export_filename("dir\\sub/workspace-backup.json"),
            "workspace-backup.json"
        );
        assert_eq!(sanitize_export_filename(".."), "zterminal-export.json");
        assert_eq!(sanitize_export_filename("   "), "zterminal-export.json");
    }

    #[test]
    fn decodes_and_bounds_binary_export_base64() {
        let png_magic = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        assert_eq!(decode_export_base64("iVBORw0KGgo=").unwrap(), png_magic);
        assert_eq!(
            decode_export_base64("data:image/png;base64,iVBORw0KGgo=").unwrap(),
            png_magic
        );
        assert!(decode_export_base64("").is_err());
        assert!(decode_export_base64("data:image/png,raw").is_err());
        assert!(decode_export_base64("not@valid!").is_err());
        let oversized = "A".repeat((MAX_EXPORT_BYTES / 3 + 3) * 4);
        assert!(decode_export_base64(&oversized).is_err());
    }

    #[test]
    fn test_sync_status_serde_contract() {
        assert_eq!(serde_json::to_string(&SyncStatus::Local).unwrap(), "\"Local\"");
        assert_eq!(serde_json::to_string(&SyncStatus::Cloud).unwrap(), "\"Cloud\"");
        assert_eq!(serde_json::to_string(&SyncStatus::Synced).unwrap(), "\"Synced\"");

        let deserialized: SyncStatus = serde_json::from_str("\"Synced\"").unwrap();
        assert_eq!(deserialized, SyncStatus::Synced);
    }

    #[test]
    fn test_dashboard_data_serde_camel_case() {
        let dashboard = DashboardData {
            workspaces: vec![WorkspaceEntity {
                id: "ws-1".into(),
                name: "Primary Desk".into(),
                sync_status: SyncStatus::Synced,
                updated_at: "2026-11-08T15:00:00.000Z".into(),
            }],
            studies: vec![StudyEntity {
                id: "st-1".into(),
                name: "EMA".into(),
                description: "Trend".into(),
                sync_status: SyncStatus::Local,
                updated_at: "2026-11-08T15:00:00.000Z".into(),
            }],
        };

        let json = serde_json::to_string(&dashboard).unwrap();
        assert!(json.contains("\"syncStatus\":\"Synced\""));
        assert!(json.contains("\"updatedAt\":\"2026-11-08T15:00:00.000Z\""));
        assert!(json.contains("\"workspaces\":["));
        assert!(json.contains("\"studies\":["));
    }

    #[test]
    fn test_timestamp_formatting() {
        assert_eq!(format_timestamp_iso(0, 0), "1970-01-01T00:00:00.000Z");
        assert_eq!(format_timestamp_iso(1767225600, 500), "2026-01-01T00:00:00.500Z");
    }

    #[test]
    fn test_sync_registry_transitions() {
        let mut registry = SyncRegistry::default();
        let test_id = "test-workspace-99";
        assert!(!registry.item_status.contains_key(test_id));

        registry.item_status.insert(test_id.into(), (SyncStatus::Synced, now_iso()));
        assert_eq!(registry.item_status.get(test_id).unwrap().0, SyncStatus::Synced);
    }

    #[test]
    fn validates_deribit_gex_currencies() {
        assert_eq!(validate_deribit_currency("btc").unwrap(), "BTC");
        assert_eq!(validate_deribit_currency(" ETH ").unwrap(), "ETH");
        assert!(validate_deribit_currency("SOL").is_err());
        assert!(validate_deribit_currency("BTC&evil=1").is_err());
    }
}
