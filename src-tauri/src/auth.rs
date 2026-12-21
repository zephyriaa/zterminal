use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

use crate::calendar::parse_rfc3339_ms;
use crate::market_stream::ensure_rustls_provider;

pub const NATIVE_LINUX_CLIENT: &str = "zterminal-linux";
pub const DEFAULT_SITE_ORIGIN: &str = "https://zterminal.dpdns.org";

const KEYRING_SERVICE: &str = "com.zterminal.desktop";
const KEYRING_ACCOUNT: &str = "native-session-v1";
const REFRESH_LEEWAY_MS: i64 = 30_000;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeUserPublic {
    pub id: String,
    pub name: String,
    pub email: Option<String>,
    pub image: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSessionPublic {
    pub authenticated: bool,
    pub session_id: String,
    pub scope: String,
    pub expires_at: String,
    pub user: NativeUserPublic,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredNativeSession {
    session_id: String,
    scope: String,
    access_token: String,
    refresh_token: String,
    access_expires_at: String,
    expires_at: String,
    #[serde(default)]
    updated_at_ms: i64,
    user: NativeUserPublic,
}

impl StoredNativeSession {
    fn to_public(&self) -> NativeSessionPublic {
        NativeSessionPublic {
            authenticated: true,
            session_id: self.session_id.clone(),
            scope: self.scope.clone(),
            expires_at: self.expires_at.clone(),
            user: self.user.clone(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudApiResponse {
    pub status: u16,
    pub body: serde_json::Value,
}

#[derive(Default)]
pub struct AuthManager {
    lock: Mutex<()>,
    sign_in_lock: Mutex<()>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum CallbackOutcome {
    Approved(String),
    Denied,
}

#[derive(Deserialize)]
struct TokenExchangeResponse {
    scope: String,
    access_token: String,
    refresh_token: String,
    access_expires_at: String,
    expires_at: String,
    session_id: String,
    user: TokenExchangeUser,
}

#[derive(Deserialize)]
struct TokenExchangeUser {
    id: String,
    name: String,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn generate_opaque_43() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn pkce_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn is_valid_opaque_43(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn resolve_site_origin() -> String {
    if cfg!(debug_assertions) {
        if let Ok(raw) = std::env::var("ZTERMINAL_SITE_ORIGIN") {
            let trimmed = raw.trim().trim_end_matches('/');
            if let Ok(parsed) = url::Url::parse(trimmed) {
                let allowed_scheme = parsed.scheme() == "https"
                    || (parsed.scheme() == "http" && parsed.host_str() == Some("127.0.0.1"));
                if allowed_scheme
                    && parsed.username().is_empty()
                    && parsed.password().is_none()
                    && parsed.path() == "/"
                    && parsed.query().is_none()
                    && parsed.fragment().is_none()
                {
                    return parsed.origin().ascii_serialization();
                }
            }
        }
    }
    DEFAULT_SITE_ORIGIN.to_string()
}

pub fn validate_cloud_api_path(method: &str, path: &str) -> Result<(reqwest::Method, String), String> {
    let http_method = match method.trim().to_ascii_uppercase().as_str() {
        "GET" => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        "PATCH" => reqwest::Method::PATCH,
        "DELETE" => reqwest::Method::DELETE,
        other => return Err(format!("Unsupported cloud API method '{other}'")),
    };

    let trimmed = path.trim();
    if trimmed.is_empty()
        || !trimmed.starts_with('/')
        || trimmed.starts_with("//")
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('@')
        || trimmed.chars().any(char::is_control)
    {
        return Err("Invalid cloud API path".into());
    }

    let (pathname, _) = trimmed.split_once('?').unwrap_or((trimmed, ""));
    let allowed = pathname == "/api/cloud/workspaces"
        || pathname.starts_with("/api/cloud/workspaces/")
        || pathname == "/api/user/profile";
    if !allowed {
        return Err("Disallowed cloud API route".into());
    }

    Ok((http_method, trimmed.to_string()))
}

pub(crate) fn parse_callback_query(
    request_line: &str,
    expected_state: &str,
) -> Result<Option<CallbackOutcome>, String> {
    let mut parts = request_line.split_ascii_whitespace();
    let Some(method) = parts.next() else {
        return Ok(None);
    };
    let Some(target) = parts.next() else {
        return Ok(None);
    };
    if method != "GET" {
        return Err("Callback request must use GET".into());
    }

    let (pathname, query) = target.split_once('?').unwrap_or((target, ""));
    if pathname != "/native/callback" {
        return Ok(None);
    }

    let mut seen_keys = HashSet::new();
    let mut state: Option<String> = None;
    let mut code: Option<String> = None;
    let mut error: Option<String> = None;

    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        let key = k.into_owned();
        if !seen_keys.insert(key.clone()) {
            return Err("Duplicate callback query parameter".into());
        }
        match key.as_str() {
            "state" => state = Some(v.into_owned()),
            "code" => code = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            _ => {}
        }
    }

    if state.as_deref() != Some(expected_state) {
        return Err("OAuth callback state mismatch".into());
    }
    if let Some(err_val) = error {
        if err_val == "access_denied" {
            return Ok(Some(CallbackOutcome::Denied));
        }
        return Err(format!("Authorization returned error '{err_val}'"));
    }

    let auth_code = code.ok_or_else(|| "Missing authorization code in callback".to_string())?;
    if !is_valid_opaque_43(&auth_code) {
        return Err("Malformed authorization code".into());
    }

    Ok(Some(CallbackOutcome::Approved(auth_code)))
}

fn fallback_session_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join("native-session.json"))
}

fn validate_callback_host(header_text: &str, expected_port: u16) -> bool {
    let expected = format!("127.0.0.1:{expected_port}");
    let mut found: Option<&str> = None;
    for line in header_text.lines().skip(1) {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("host") {
                if found.is_some() {
                    return false;
                }
                found = Some(value.trim());
            }
        }
    }
    found == Some(expected.as_str())
}

async fn read_http_head(stream: &mut tokio::net::TcpStream) -> Result<Option<String>, String> {
    const MAX_HEAD_BYTES: usize = 8192;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err("Timed out reading OAuth callback request".into());
        }
        let read_len = tokio::time::timeout(remaining, stream.read(&mut chunk))
            .await
            .map_err(|_| "Timed out reading OAuth callback request".to_string())?
            .map_err(|e| format!("Failed reading OAuth callback: {e}"))?;
        if read_len == 0 {
            if buf.is_empty() {
                return Ok(None);
            }
            break;
        }
        if buf.len() + read_len > MAX_HEAD_BYTES {
            return Err("OAuth callback headers exceeded 8192 bytes".into());
        }
        buf.extend_from_slice(&chunk[..read_len]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.windows(2).any(|w| w == b"\n\n") {
            break;
        }
    }
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

fn select_freshest_session(
    keyring: Option<StoredNativeSession>,
    fallback: Option<StoredNativeSession>,
) -> Option<StoredNativeSession> {
    match (keyring, fallback) {
        (Some(a), Some(b)) => {
            if b.updated_at_ms > a.updated_at_ms {
                Some(b)
            } else {
                Some(a)
            }
        }
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn write_restricted_file(path: &Path, contents: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("session");
        let tmp_path = parent.join(format!(".{name}.{}.tmp", generate_opaque_43()));
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| e.to_string())?;
        let result = (|| -> Result<(), String> {
            file.write_all(contents).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
            drop(file);
            std::fs::rename(&tmp_path, path).map_err(|e| e.to_string())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&tmp_path);
        }
        return result;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, contents).map_err(|e| e.to_string())
    }
}

fn save_stored_session(app: &AppHandle, session: &StoredNativeSession) -> Result<(), String> {
    let encoded = serde_json::to_string(session).map_err(|e| e.to_string())?;
    let fallback = fallback_session_path(app);

    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
        if entry.set_password(&encoded).is_ok() {
            if let Some(path) = fallback {
                let _ = std::fs::remove_file(path);
            }
            return Ok(());
        }
        let _ = entry.delete_credential();
    }

    let path = fallback.ok_or_else(|| "Unable to resolve local session storage path".to_string())?;
    write_restricted_file(&path, encoded.as_bytes())
}

fn load_stored_session(app: &AppHandle) -> Option<StoredNativeSession> {
    let keyring_session = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .and_then(|raw| serde_json::from_str::<StoredNativeSession>(&raw).ok());

    let fallback_session = fallback_session_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|raw| serde_json::from_str::<StoredNativeSession>(&raw).ok());

    select_freshest_session(keyring_session, fallback_session)
}

fn clear_stored_session(app: &AppHandle) {
    if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
        let _ = entry.delete_credential();
    }
    if let Some(path) = fallback_session_path(app) {
        let _ = std::fs::remove_file(path);
    }
}

fn http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    ensure_rustls_provider();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Failed to initialize HTTPS client: {e}"))
}

pub(crate) fn check_native_auth_preflight_status(status: u16, origin: &str) -> Result<(), String> {
    if status == 200 {
        return Ok(());
    }
    if status == 503 {
        return Err(format!(
            "Desktop sign-in is disabled on {origin} (HTTP 503). Deploy the updated server with ZTERMINAL_NATIVE_AUTH_ENABLED=1 and prisma/native-auth.postgresql.sql, or continue offline."
        ));
    }
    Err(format!(
        "Desktop sign-in service on {origin} returned HTTP {status}. Try again later or continue offline."
    ))
}

async fn write_callback_http_response(
    stream: &mut tokio::net::TcpStream,
    status_line: &str,
    title: &str,
    body_text: &str,
) {
    let html = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{background:#090a10;color:#f0eff5;font:16px/1.6 system-ui;padding:48px;text-align:center}}</style>\
         <main><h1>{title}</h1><p>{body_text}</p></main></html>"
    );
    let response = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

impl AuthManager {
    async fn refresh_stored_session(
        &self,
        app: &AppHandle,
        stored: &StoredNativeSession,
    ) -> Result<StoredNativeSession, (bool, String)> {
        let expires_ms = parse_rfc3339_ms(&stored.expires_at).unwrap_or(0);
        if expires_ms <= now_epoch_ms() {
            clear_stored_session(app);
            return Err((true, "Desktop session expired".into()));
        }

        let origin = resolve_site_origin();
        let client = http_client(20).map_err(|e| (false, e))?;
        let resp = client
            .post(format!("{origin}/api/native/auth/token"))
            .json(&serde_json::json!({
                "grant_type": "refresh_token",
                "client_id": NATIVE_LINUX_CLIENT,
                "refresh_token": stored.refresh_token,
            }))
            .send()
            .await
            .map_err(|e| (false, format!("Session refresh failed: {e}")))?;

        let status = resp.status();
        if status == reqwest::StatusCode::BAD_REQUEST || status == reqwest::StatusCode::UNAUTHORIZED {
            clear_stored_session(app);
            return Err((true, "Desktop sign-in session was revoked or expired".into()));
        }
        if !status.is_success() {
            return Err((false, format!("Session refresh returned HTTP {}", status.as_u16())));
        }

        let exchanged: TokenExchangeResponse = resp
            .json()
            .await
            .map_err(|e| (false, format!("Invalid refresh response: {e}")))?;

        let mut next = StoredNativeSession {
            session_id: exchanged.session_id,
            scope: exchanged.scope,
            access_token: exchanged.access_token,
            refresh_token: exchanged.refresh_token,
            access_expires_at: exchanged.access_expires_at,
            expires_at: exchanged.expires_at,
            updated_at_ms: now_epoch_ms(),
            user: NativeUserPublic {
                id: exchanged.user.id,
                name: exchanged.user.name,
                email: stored.user.email.clone(),
                image: stored.user.image.clone(),
            },
        };

        if let Ok(profile_resp) = client
            .get(format!("{origin}/api/user/profile"))
            .bearer_auth(&next.access_token)
            .send()
            .await
        {
            if profile_resp.status().is_success() {
                if let Ok(json) = profile_resp.json::<serde_json::Value>().await {
                    if let Some(p) = json.get("profile") {
                        if let Some(name) = p.get("name").and_then(serde_json::Value::as_str) {
                            if !name.is_empty() {
                                next.user.name = name.to_string();
                            }
                        }
                        if let Some(email) = p.get("email").and_then(serde_json::Value::as_str) {
                            next.user.email = Some(email.to_string());
                        }
                        if let Some(image) = p.get("image").and_then(serde_json::Value::as_str) {
                            next.user.image = Some(image.to_string());
                        }
                    }
                }
            }
        }

        save_stored_session(app, &next).map_err(|e| (false, e))?;
        Ok(next)
    }

    async fn ensure_valid_session(&self, app: &AppHandle) -> Result<Option<StoredNativeSession>, String> {
        let Some(stored) = load_stored_session(app) else {
            return Ok(None);
        };
        let now_ms = now_epoch_ms();
        let session_exp = parse_rfc3339_ms(&stored.expires_at).unwrap_or(0);
        if session_exp <= now_ms {
            clear_stored_session(app);
            return Ok(None);
        }
        let access_exp = parse_rfc3339_ms(&stored.access_expires_at).unwrap_or(0);
        if access_exp > now_ms + REFRESH_LEEWAY_MS {
            return Ok(Some(stored));
        }

        match self.refresh_stored_session(app, &stored).await {
            Ok(refreshed) => Ok(Some(refreshed)),
            Err((revoked, err)) => {
                if revoked {
                    Ok(None)
                } else {
                    Err(err)
                }
            }
        }
    }

    pub async fn get_session(&self, app: &AppHandle) -> Result<Option<NativeSessionPublic>, String> {
        let _guard = self.lock.lock().await;
        Ok(self.ensure_valid_session(app).await?.map(|s| s.to_public()))
    }

    pub async fn start_sign_in(&self, app: &AppHandle) -> Result<NativeSessionPublic, String> {
        let _sign_in_guard = self.sign_in_lock.lock().await;

        let origin = resolve_site_origin();
        let preflight_client = http_client(8)?;
        let preflight = preflight_client
            .get(format!("{origin}/api/native/auth"))
            .send()
            .await
            .map_err(|e| {
                format!("Cannot reach {origin} for sign-in: {e}. Check your connection or continue offline.")
            })?;
        check_native_auth_preflight_status(preflight.status().as_u16(), &origin)?;

        let verifier = generate_opaque_43();
        let challenge = pkce_s256_challenge(&verifier);
        let state = generate_opaque_43();

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to bind local OAuth callback listener: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        if port < 1024 {
            return Err("Invalid ephemeral loopback callback port".into());
        }
        let redirect_uri = format!("http://127.0.0.1:{port}/native/callback");

        let mut authorize_url = url::Url::parse(&format!("{origin}/api/native/auth/authorize"))
            .map_err(|e| format!("Invalid site origin URL: {e}"))?;
        authorize_url
            .query_pairs_mut()
            .append_pair("client_id", NATIVE_LINUX_CLIENT)
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", &challenge)
            .append_pair("state", &state)
            .append_pair("redirect_uri", &redirect_uri);

        app.opener()
            .open_url(authorize_url.as_str(), None::<&str>)
            .map_err(|e| format!("Failed to open system browser for sign-in: {e}"))?;

        let deadline = tokio::time::Instant::now() + SIGN_IN_TIMEOUT;
        let auth_code = loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err("Timed out waiting for browser sign-in completion".into());
            }

            let accepted = tokio::time::timeout(remaining, listener.accept())
                .await
                .map_err(|_| "Timed out waiting for browser sign-in completion".to_string())?
                .map_err(|e| format!("Callback listener failed: {e}"))?;

            let (mut stream, _) = accepted;
            let req_text = match read_http_head(&mut stream).await {
                Ok(Some(text)) => text,
                Ok(None) => continue,
                Err(_) => {
                    write_callback_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "Sign-in Error",
                        "Invalid callback request.",
                    )
                    .await;
                    continue;
                }
            };
            if !validate_callback_host(&req_text, port) {
                write_callback_http_response(
                    &mut stream,
                    "400 Bad Request",
                    "Sign-in Error",
                    "Invalid callback Host header.",
                )
                .await;
                continue;
            }
            let first_line = req_text.lines().next().unwrap_or("");

            match parse_callback_query(first_line, &state) {
                Ok(Some(CallbackOutcome::Approved(code))) => {
                    write_callback_http_response(
                        &mut stream,
                        "200 OK",
                        "ZTerminal Connected",
                        "Sign-in complete. You can close this browser tab and return to ZTerminal.",
                    )
                    .await;
                    break code;
                }
                Ok(Some(CallbackOutcome::Denied)) => {
                    write_callback_http_response(
                        &mut stream,
                        "200 OK",
                        "Sign-in Cancelled",
                        "Authorization was cancelled. You can close this tab and continue offline in ZTerminal.",
                    )
                    .await;
                    return Err("Google sign-in was cancelled".into());
                }
                Ok(None) => {
                    write_callback_http_response(
                        &mut stream,
                        "404 Not Found",
                        "Not Found",
                        "Expected /native/callback",
                    )
                    .await;
                    continue;
                }
                Err(_) => {
                    write_callback_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "Sign-in Error",
                        "Sign-in verification failed. Waiting for the valid browser callback.",
                    )
                    .await;
                    continue;
                }
            }
        };

        let client = http_client(20)?;
        let resp = client
            .post(format!("{origin}/api/native/auth/token"))
            .json(&serde_json::json!({
                "grant_type": "authorization_code",
                "client_id": NATIVE_LINUX_CLIENT,
                "code": auth_code,
                "code_verifier": verifier,
                "redirect_uri": redirect_uri,
            }))
            .send()
            .await
            .map_err(|e| format!("Failed to complete sign-in token exchange: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "Sign-in token exchange failed (HTTP {})",
                resp.status().as_u16()
            ));
        }

        let exchanged: TokenExchangeResponse = resp
            .json()
            .await
            .map_err(|e| format!("Invalid token exchange response: {e}"))?;

        let mut stored = StoredNativeSession {
            session_id: exchanged.session_id,
            scope: exchanged.scope,
            access_token: exchanged.access_token,
            refresh_token: exchanged.refresh_token,
            access_expires_at: exchanged.access_expires_at,
            expires_at: exchanged.expires_at,
            updated_at_ms: now_epoch_ms(),
            user: NativeUserPublic {
                id: exchanged.user.id,
                name: exchanged.user.name,
                email: None,
                image: None,
            },
        };

        if let Ok(profile_resp) = client
            .get(format!("{origin}/api/user/profile"))
            .bearer_auth(&stored.access_token)
            .send()
            .await
        {
            if profile_resp.status().is_success() {
                if let Ok(json) = profile_resp.json::<serde_json::Value>().await {
                    if let Some(p) = json.get("profile") {
                        if let Some(name) = p.get("name").and_then(serde_json::Value::as_str) {
                            if !name.is_empty() {
                                stored.user.name = name.to_string();
                            }
                        }
                        if let Some(email) = p.get("email").and_then(serde_json::Value::as_str) {
                            stored.user.email = Some(email.to_string());
                        }
                        if let Some(image) = p.get("image").and_then(serde_json::Value::as_str) {
                            stored.user.image = Some(image.to_string());
                        }
                    }
                }
            }
        }

        let _guard = self.lock.lock().await;
        save_stored_session(app, &stored)?;
        Ok(stored.to_public())
    }

    pub async fn sign_out(&self, app: &AppHandle) -> Result<(), String> {
        let _guard = self.lock.lock().await;
        if let Some(stored) = load_stored_session(app) {
            if let Ok(client) = http_client(10) {
                let origin = resolve_site_origin();
                let _ = client
                    .post(format!("{origin}/api/native/auth/revoke"))
                    .json(&serde_json::json!({ "refresh_token": stored.refresh_token }))
                    .send()
                    .await;
            }
        }
        clear_stored_session(app);
        Ok(())
    }

    pub async fn cloud_api_request(
        &self,
        app: &AppHandle,
        method: &str,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<CloudApiResponse, String> {
        let _guard = self.lock.lock().await;
        let (http_method, validated_path) = validate_cloud_api_path(method, path)?;
        let Some(mut session) = self.ensure_valid_session(app).await? else {
            return Ok(CloudApiResponse {
                status: 401,
                body: serde_json::json!({
                    "code": "AUTH_REQUIRED",
                    "message": "Sign in with Google to synchronize cloud workspaces."
                }),
            });
        };

        let origin = resolve_site_origin();
        let client = http_client(20)?;
        let url = format!("{origin}{validated_path}");

        for attempt in 0..2 {
            let mut req = client
                .request(http_method.clone(), &url)
                .bearer_auth(&session.access_token)
                .header(reqwest::header::ACCEPT, "application/json");
            if let Some(payload) = body.as_ref() {
                req = req.json(payload);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format!("Cloud sync request failed: {e}"))?;
            let status = resp.status().as_u16();
            if status == 401 && attempt == 0 {
                if let Ok(refreshed) = self.refresh_stored_session(app, &session).await {
                    session = refreshed;
                    continue;
                }
            }
            let parsed_body = resp
                .json::<serde_json::Value>()
                .await
                .unwrap_or_else(|_| serde_json::json!({}));
            return Ok(CloudApiResponse {
                status,
                body: parsed_body,
            });
        }

        Err("Cloud sync request exhausted retry budget".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_pkce_verifier_and_s256_challenge() {
        // RFC 7636 Appendix B test vector matching tests/native-auth.test.ts:24
        assert_eq!(
            pkce_s256_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let opaque = generate_opaque_43();
        assert!(is_valid_opaque_43(&opaque));
        assert_ne!(opaque, generate_opaque_43());
    }

    #[test]
    fn parses_callback_queries_strictly() {
        let state = "s".repeat(43);
        let code = "c".repeat(43);

        let ok_line = format!("GET /native/callback?state={state}&code={code} HTTP/1.1");
        assert_eq!(
            parse_callback_query(&ok_line, &state).unwrap(),
            Some(CallbackOutcome::Approved(code.clone()))
        );

        let deny_line = format!("GET /native/callback?state={state}&error=access_denied HTTP/1.1");
        assert_eq!(
            parse_callback_query(&deny_line, &state).unwrap(),
            Some(CallbackOutcome::Denied)
        );

        let favicon_line = "GET /favicon.ico HTTP/1.1";
        assert_eq!(parse_callback_query(favicon_line, &state).unwrap(), None);

        let dup_line = format!("GET /native/callback?state={state}&state={state}&code={code} HTTP/1.1");
        assert!(parse_callback_query(&dup_line, &state).is_err());

        let bad_state = format!("GET /native/callback?state={}&code={code} HTTP/1.1", "x".repeat(43));
        assert!(parse_callback_query(&bad_state, &state).is_err());
    }

    #[test]
    fn allowlists_cloud_api_paths_and_rejects_traversal() {
        assert!(validate_cloud_api_path("GET", "/api/cloud/workspaces?summary=1").is_ok());
        assert!(validate_cloud_api_path("POST", "/api/cloud/workspaces").is_ok());
        assert!(validate_cloud_api_path("DELETE", "/api/cloud/workspaces?id=abc").is_ok());
        assert!(validate_cloud_api_path("PATCH", "/api/user/profile").is_ok());

        assert!(validate_cloud_api_path("TRACE", "/api/cloud/workspaces").is_err());
        assert!(validate_cloud_api_path("GET", "/api/native/auth/token").is_err());
        assert!(validate_cloud_api_path("GET", "https://evil.test/api/cloud/workspaces").is_err());
        assert!(validate_cloud_api_path("GET", "/api/cloud/workspaces/../auth").is_err());
        assert!(validate_cloud_api_path("GET", "//evil.test/api/cloud/workspaces").is_err());
    }

    #[test]
    fn validates_callback_host_header() {
        assert!(validate_callback_host(
            "GET /native/callback?state=a HTTP/1.1\r\nHost: 127.0.0.1:45123\r\n\r\n",
            45123
        ));
        assert!(validate_callback_host(
            "GET /native/callback HTTP/1.1\r\nhost: 127.0.0.1:45123\r\n\r\n",
            45123
        ));
        assert!(!validate_callback_host(
            "GET /native/callback HTTP/1.1\r\n\r\n",
            45123
        ));
        assert!(!validate_callback_host(
            "GET /native/callback HTTP/1.1\r\nHost: 127.0.0.1:9999\r\n\r\n",
            45123
        ));
        assert!(!validate_callback_host(
            "GET /native/callback HTTP/1.1\r\nHost: localhost:45123\r\n\r\n",
            45123
        ));
        assert!(!validate_callback_host(
            "GET /native/callback HTTP/1.1\r\nHost: evil.test:45123\r\n\r\n",
            45123
        ));
        assert!(!validate_callback_host(
            "GET /native/callback HTTP/1.1\r\nHost: 127.0.0.1:45123\r\nHost: evil.test:45123\r\n\r\n",
            45123
        ));
    }

    #[cfg(unix)]
    #[test]
    fn writes_restricted_file_atomically_with_0600_and_rejects_symlink_overwrite() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("native-session.json");
        std::fs::write(&file_path, b"old").unwrap();
        std::fs::set_permissions(&file_path, std::fs::Permissions::from_mode(0o644)).unwrap();

        write_restricted_file(&file_path, b"new-secret").unwrap();
        let mode = std::fs::metadata(&file_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(std::fs::read(&file_path).unwrap(), b"new-secret");

        let target = dir.path().join("target.txt");
        std::fs::write(&target, b"untouched").unwrap();
        let link = dir.path().join("link-session.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();

        write_restricted_file(&link, b"replaced").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"untouched");
        let meta = std::fs::symlink_metadata(&link).unwrap();
        assert!(meta.file_type().is_file());
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read(&link).unwrap(), b"replaced");
    }

    #[test]
    fn selects_freshest_session_between_keyring_and_fallback() {
        let make = |id: &str, updated_at_ms: i64| StoredNativeSession {
            session_id: id.into(),
            scope: "native:identity workspaces:sync".into(),
            access_token: "a".repeat(43),
            refresh_token: "r".repeat(43),
            access_expires_at: "2099-01-01T00:00:00.000Z".into(),
            expires_at: "2099-01-01T00:00:00.000Z".into(),
            updated_at_ms,
            user: NativeUserPublic {
                id: "u1".into(),
                name: "Test".into(),
                email: None,
                image: None,
            },
        };
        let older = make("older", 1_000);
        let newer = make("newer", 2_000);
        assert_eq!(
            select_freshest_session(Some(older.clone()), Some(newer.clone()))
                .unwrap()
                .session_id,
            "newer"
        );
        assert_eq!(
            select_freshest_session(Some(newer.clone()), Some(older.clone()))
                .unwrap()
                .session_id,
            "newer"
        );
        assert_eq!(
            select_freshest_session(None, Some(older.clone()))
                .unwrap()
                .session_id,
            "older"
        );
        assert_eq!(select_freshest_session(None, None), None);
    }

    #[test]
    fn validates_native_auth_preflight_status() {
        let origin = "https://zterminal.dpdns.org";
        assert!(check_native_auth_preflight_status(200, origin).is_ok());

        let err_503 = check_native_auth_preflight_status(503, origin).unwrap_err();
        assert!(err_503.contains("503"));
        assert!(err_503.contains("ZTERMINAL_NATIVE_AUTH_ENABLED=1"));

        let err_500 = check_native_auth_preflight_status(500, origin).unwrap_err();
        assert!(err_500.contains("HTTP 500"));
    }
}
