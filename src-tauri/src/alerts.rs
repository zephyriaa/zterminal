//! Local alert rule persistence, background evaluation, and native OS notifications.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use zt_core::alerts::{AlertEngine, AlertTriggerEvent, PriceAlertRule};

const MAX_ALERT_HISTORY: usize = 100;
const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_CHARS: usize = 300;
const ALERTS_FILE_NAME: &str = "alerts.json";

#[derive(serde::Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedAlerts {
    #[serde(default)]
    rules: Vec<PriceAlertRule>,
    #[serde(default)]
    history: Vec<AlertTriggerEvent>,
}

struct AlertState {
    engine: AlertEngine,
    history: VecDeque<AlertTriggerEvent>,
    storage_path: Option<PathBuf>,
}

impl AlertState {
    fn persist(&self) -> Result<(), String> {
        let Some(path) = self.storage_path.as_ref() else {
            return Ok(());
        };
        let payload = PersistedAlerts {
            rules: self.engine.list_rules(),
            history: self.history.iter().cloned().collect(),
        };
        let bytes = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
        write_atomic_private(path, &bytes)
    }

    fn push_history(&mut self, events: &[AlertTriggerEvent]) {
        for event in events {
            self.history.push_front(event.clone());
        }
        while self.history.len() > MAX_ALERT_HISTORY {
            self.history.pop_back();
        }
    }
}

/// Thread-safe manager for persisted price/line-cross alerts and native Linux notifications.
#[derive(Clone, Default)]
pub struct AlertManager {
    inner: Arc<Mutex<AlertState>>,
}

impl Default for AlertState {
    fn default() -> Self {
        Self {
            engine: AlertEngine::new(),
            history: VecDeque::new(),
            storage_path: None,
        }
    }
}

impl AlertManager {
    /// Opens an alert manager backed by `<app_data_dir>/alerts.json`.
    /// Missing or corrupt files gracefully fall back to an empty store.
    pub fn open(app_data_dir: Option<PathBuf>) -> Self {
        let storage_path = app_data_dir.map(|dir| dir.join(ALERTS_FILE_NAME));
        let mut state = AlertState {
            engine: AlertEngine::new(),
            history: VecDeque::new(),
            storage_path: storage_path.clone(),
        };
        if let Some(path) = storage_path {
            if let Ok(bytes) = std::fs::read(&path) {
                if let Ok(parsed) = serde_json::from_slice::<PersistedAlerts>(&bytes) {
                    state.engine.set_rules(parsed.rules);
                    let mut history: VecDeque<AlertTriggerEvent> =
                        parsed.history.into_iter().take(MAX_ALERT_HISTORY).collect();
                    while history.len() > MAX_ALERT_HISTORY {
                        history.pop_back();
                    }
                    state.history = history;
                }
            }
        }
        Self {
            inner: Arc::new(Mutex::new(state)),
        }
    }

    pub fn list_rules(&self) -> Result<Vec<PriceAlertRule>, String> {
        let guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        Ok(guard.engine.list_rules())
    }

    pub fn upsert_rule(&self, rule: PriceAlertRule) -> Result<PriceAlertRule, String> {
        let mut guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        let saved = guard.engine.upsert_rule(rule)?;
        guard.persist()?;
        Ok(saved)
    }

    pub fn delete_rule(&self, id: &str) -> Result<bool, String> {
        let mut guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        let removed = guard.engine.delete_rule(id);
        if removed {
            guard.persist()?;
        }
        Ok(removed)
    }

    pub fn list_history(&self) -> Result<Vec<AlertTriggerEvent>, String> {
        let guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        Ok(guard.history.iter().cloned().collect())
    }

    pub fn clear_history(&self) -> Result<(), String> {
        let mut guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        guard.history.clear();
        guard.persist()
    }

    /// Evaluates one tick, persists any fired state changes, emits Tauri events,
    /// and dispatches native OS notifications off the stream thread.
    pub fn on_price_tick(
        &self,
        app: Option<&AppHandle>,
        symbol: &str,
        price: f64,
        ts_ms: u64,
    ) -> Vec<AlertTriggerEvent> {
        let events = {
            let Ok(mut guard) = self.inner.lock() else {
                return Vec::new();
            };
            let triggered = guard.engine.evaluate_tick(symbol, price, ts_ms);
            if !triggered.is_empty() {
                guard.push_history(&triggered);
                let _ = guard.persist();
            }
            triggered
        };

        if !events.is_empty() {
            for event in &events {
                if let Some(app_handle) = app {
                    let _ = app_handle.emit("price-alert-triggered", event);
                }
                let title = format!("ZTerminal Alert · {}", event.symbol);
                let body = event.message.clone();
                std::thread::spawn(move || {
                    let _ = send_os_notification(&title, &body);
                });
            }
        }
        events
    }
}

/// Replaces ASCII control chars and newlines with spaces and truncates cleanly.
pub fn sanitize_notification_text(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Sends a native desktop notification without invoking a shell.
pub fn send_os_notification(title: &str, body: &str) -> Result<String, String> {
    let safe_title = sanitize_notification_text(title, MAX_TITLE_CHARS);
    let safe_body = sanitize_notification_text(body, MAX_BODY_CHARS);
    if safe_title.is_empty() && safe_body.is_empty() {
        return Err("Notification message cannot be empty".into());
    }

    #[cfg(target_os = "linux")]
    {
        use std::process::Command;
        if let Ok(output) = Command::new("gdbus")
            .args([
                "call",
                "--session",
                "--dest",
                "org.freedesktop.Notifications",
                "--object-path",
                "/org/freedesktop/Notifications",
                "--method",
                "org.freedesktop.Notifications.Notify",
                "ZTerminal - Linux",
                "0",
                "zterminal",
                &safe_title,
                &safe_body,
                "[]",
                "{}",
                "6000",
            ])
            .output()
        {
            if output.status.success() {
                return Ok("gdbus".to_string());
            }
        }

        if let Ok(output) = Command::new("notify-send")
            .args(["--app-name=ZTerminal - Linux", &safe_title, &safe_body])
            .output()
        {
            if output.status.success() {
                return Ok("notify-send".to_string());
            }
        }

        return Err("No desktop notification daemon accepted the notification".into());
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (safe_title, safe_body);
        Err("Native OS notifications are configured for Linux in this build".into())
    }
}

fn write_atomic_private(path: &Path, contents: &[u8]) -> Result<(), String> {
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
            .unwrap_or("alerts");
        let tmp_path = parent.join(format!(".{name}.{}.tmp", rand::random::<u64>()));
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

#[cfg(test)]
mod tests {
    use super::*;
    use zt_core::alerts::{AlertCondition, CrossDirection};

    #[test]
    fn persists_rules_and_caps_history_at_100() {
        let dir = tempfile::tempdir().unwrap();
        let manager = AlertManager::open(Some(dir.path().to_path_buf()));
        manager
            .upsert_rule(PriceAlertRule {
                id: "r1".into(),
                symbol: "BTCUSDT".into(),
                name: "Breakout".into(),
                drawing_id: Some("d1".into()),
                condition: AlertCondition::HorizontalCross {
                    level: 100.0,
                    direction: CrossDirection::Either,
                },
                once: false,
                enabled: true,
                cooldown_ms: 0,
                last_triggered_ms: None,
                created_at_ms: 1,
            })
            .unwrap();

        let mut price = 99.0;
        let _ = manager.on_price_tick(None, "BTCUSDT", price, 1_000);
        for step in 1..=120_u64 {
            price = if step % 2 == 1 { 101.0 } else { 99.0 };
            let _ = manager.on_price_tick(None, "BTCUSDT", price, 1_000 + step * 1_000);
        }
        assert_eq!(manager.list_history().unwrap().len(), MAX_ALERT_HISTORY);

        // Reopen from disk and confirm persistence.
        let reopened = AlertManager::open(Some(dir.path().to_path_buf()));
        assert_eq!(reopened.list_rules().unwrap().len(), 1);
        assert_eq!(reopened.list_rules().unwrap()[0].drawing_id.as_deref(), Some("d1"));
        assert_eq!(reopened.list_history().unwrap().len(), MAX_ALERT_HISTORY);
    }

    #[test]
    fn sanitizes_control_characters_and_truncates_notifications() {
        let dirty = "Line1\nLine2\r\t\x07Alert!";
        assert_eq!(sanitize_notification_text(dirty, 120), "Line1 Line2   Alert!");
        let long = "x".repeat(400);
        assert_eq!(sanitize_notification_text(&long, MAX_TITLE_CHARS).len(), MAX_TITLE_CHARS);
    }
}
