//! Local alert rule persistence (SQLite WAL), background evaluation, and native OS notifications.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use zt_core::alerts::{
    AlertDaemonState, AlertDaemonStatus, AlertEngine, AlertTriggerEvent, PriceAlertRule,
};
use zt_workstation_local::alerts_store::AlertSqliteStore;

const MAX_ALERT_HISTORY: usize = 100;
const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_CHARS: usize = 300;
const LEGACY_ALERTS_FILE_NAME: &str = "alerts.json";

struct AlertState {
    engine: AlertEngine,
    history: VecDeque<AlertTriggerEvent>,
    sqlite: Option<AlertSqliteStore>,
    feed_connected: bool,
    last_event_ms: Option<u64>,
    last_catch_up_ms: Option<u64>,
    catch_up_complete: bool,
    detail: Option<String>,
}

impl Default for AlertState {
    fn default() -> Self {
        Self {
            engine: AlertEngine::new(),
            history: VecDeque::new(),
            sqlite: None,
            feed_connected: false,
            last_event_ms: None,
            last_catch_up_ms: None,
            catch_up_complete: false,
            detail: None,
        }
    }
}

impl AlertState {
    fn push_history(&mut self, events: &[AlertTriggerEvent]) {
        for event in events {
            self.history.push_front(event.clone());
        }
        while self.history.len() > MAX_ALERT_HISTORY {
            self.history.pop_back();
        }
    }

    fn persist_triggers(&mut self, events: Vec<AlertTriggerEvent>) -> Vec<AlertTriggerEvent> {
        if events.is_empty() {
            return Vec::new();
        }
        let accepted = if let Some(store) = self.sqlite.as_mut() {
            store.record_triggers(&events).unwrap_or(events)
        } else {
            events
        };
        if !accepted.is_empty() {
            self.push_history(&accepted);
        }
        accepted
    }

    fn persist_fired_rules(&mut self, accepted: &[AlertTriggerEvent]) {
        if accepted.is_empty() {
            return;
        }
        let Some(store) = self.sqlite.as_mut() else {
            return;
        };
        for rule in self.engine.list_rules() {
            if accepted.iter().any(|ev| ev.rule_id == rule.id) {
                let _ = store.upsert_rule(&rule);
            }
        }
    }

    fn daemon_status(&self) -> AlertDaemonStatus {
        let armed_rule_count = self
            .engine
            .list_rules()
            .into_iter()
            .filter(|rule| rule.enabled)
            .count();
        let state = if armed_rule_count == 0 {
            AlertDaemonState::Sleeping
        } else if !self.feed_connected {
            AlertDaemonState::Disconnected
        } else if self.catch_up_complete {
            AlertDaemonState::CatchUpComplete
        } else {
            AlertDaemonState::Armed
        };
        AlertDaemonStatus {
            state,
            armed_rule_count,
            feed_connected: self.feed_connected,
            last_event_ms: self.last_event_ms,
            last_catch_up_ms: self.last_catch_up_ms,
            detail: self.detail.clone(),
        }
    }
}

/// Thread-safe manager for SQLite WAL-persisted alerts and native Linux notifications.
#[derive(Clone, Default)]
pub struct AlertManager {
    inner: Arc<Mutex<AlertState>>,
}

impl AlertManager {
    /// Opens an alert manager backed by `<app_data_dir>/alerts.sqlite3` (WAL mode).
    /// Performs a one-time migration from legacy `alerts.json` when SQLite is empty.
    pub fn open(app_data_dir: Option<PathBuf>) -> Self {
        let mut state = AlertState::default();
        if let Some(dir) = app_data_dir {
            if let Ok(mut store) = AlertSqliteStore::open(&dir) {
                let legacy_path = dir.join(LEGACY_ALERTS_FILE_NAME);
                let _ = store.migrate_legacy_json_if_empty(&legacy_path);
                if let Ok(rules) = store.list_rules() {
                    state.engine.set_rules(rules);
                }
                if let Ok(history) = store.list_history(MAX_ALERT_HISTORY) {
                    state.history = history.into_iter().collect();
                }
                if let Ok(Some(raw_ts)) = store.get_meta("last_catch_up_ms") {
                    state.last_catch_up_ms = raw_ts.parse::<u64>().ok();
                }
                state.sqlite = Some(store);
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
        if let Some(store) = guard.sqlite.as_mut() {
            store.upsert_rule(&saved)?;
        }
        Ok(saved)
    }

    pub fn delete_rule(&self, id: &str) -> Result<bool, String> {
        let mut guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        let removed = guard.engine.delete_rule(id);
        if removed {
            if let Some(store) = guard.sqlite.as_mut() {
                store.delete_rule(id)?;
            }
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
        if let Some(store) = guard.sqlite.as_mut() {
            store.clear_history()?;
        }
        Ok(())
    }

    pub fn daemon_status(&self) -> Result<AlertDaemonStatus, String> {
        let guard = self.inner.lock().map_err(|_| "Alert store lock poisoned".to_string())?;
        Ok(guard.daemon_status())
    }

    pub fn set_feed_connected(&self, connected: bool, detail: Option<&str>) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.feed_connected = connected;
            guard.detail = detail.map(str::to_string);
            if !connected {
                guard.catch_up_complete = false;
            }
        }
    }

    #[allow(dead_code)]
    pub fn mark_catch_up_complete(&self, ts_ms: u64) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.catch_up_complete = true;
            guard.last_catch_up_ms = Some(ts_ms);
            if let Some(store) = guard.sqlite.as_mut() {
                let _ = store.set_meta("last_catch_up_ms", &ts_ms.to_string());
            }
        }
    }

    /// Evaluates one tick (`onEvent` rules only), persists deduplicated triggers to SQLite WAL,
    /// emits Tauri events, and dispatches native OS notifications off the stream thread.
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
            guard.last_event_ms = Some(ts_ms);
            let triggered = guard.engine.evaluate_tick(symbol, price, ts_ms);
            let accepted = guard.persist_triggers(triggered);
            guard.persist_fired_rules(&accepted);
            accepted
        };

        emit_and_notify(app, &events);
        events
    }

    /// Evaluates one finalized candle (`onClosedBar` rules only) with SQLite WAL deduplication.
    #[allow(clippy::too_many_arguments)]
    pub fn on_closed_bar(
        &self,
        app: Option<&AppHandle>,
        symbol: &str,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        close_ts_ms: u64,
    ) -> Vec<AlertTriggerEvent> {
        let events = {
            let Ok(mut guard) = self.inner.lock() else {
                return Vec::new();
            };
            guard.last_event_ms = Some(close_ts_ms);
            let triggered = guard
                .engine
                .evaluate_closed_bar(symbol, open, high, low, close, close_ts_ms);
            let accepted = guard.persist_triggers(triggered);
            guard.persist_fired_rules(&accepted);
            accepted
        };

        emit_and_notify(app, &events);
        events
    }
}

fn emit_and_notify(app: Option<&AppHandle>, events: &[AlertTriggerEvent]) {
    for event in events {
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

#[cfg(test)]
mod tests {
    use super::*;
    use zt_core::alerts::{AlertCondition, AlertEvalMode, CrossDirection};

    fn make_rule(id: &str, eval_mode: AlertEvalMode) -> PriceAlertRule {
        PriceAlertRule {
            id: id.into(),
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
            eval_mode,
        }
    }

    #[test]
    fn persists_rules_and_caps_history_at_100() {
        let dir = tempfile::tempdir().unwrap();
        let manager = AlertManager::open(Some(dir.path().to_path_buf()));
        manager
            .upsert_rule(make_rule("r1", AlertEvalMode::OnEvent))
            .unwrap();

        let mut price = 99.0;
        let _ = manager.on_price_tick(None, "BTCUSDT", price, 1_000);
        for step in 1..=120_u64 {
            price = if step % 2 == 1 { 101.0 } else { 99.0 };
            let _ = manager.on_price_tick(None, "BTCUSDT", price, 1_000 + step * 1_000);
        }
        assert_eq!(manager.list_history().unwrap().len(), MAX_ALERT_HISTORY);

        // Reopen from disk and confirm SQLite WAL persistence.
        let reopened = AlertManager::open(Some(dir.path().to_path_buf()));
        assert_eq!(reopened.list_rules().unwrap().len(), 1);
        assert_eq!(
            reopened.list_rules().unwrap()[0].drawing_id.as_deref(),
            Some("d1")
        );
        assert_eq!(reopened.list_history().unwrap().len(), MAX_ALERT_HISTORY);
    }

    #[test]
    fn deduplicates_replayed_events_and_tracks_lifecycle_states() {
        let dir = tempfile::tempdir().unwrap();
        let manager = AlertManager::open(Some(dir.path().to_path_buf()));
        assert_eq!(manager.daemon_status().unwrap().state, AlertDaemonState::Sleeping);

        manager
            .upsert_rule(make_rule("bar1", AlertEvalMode::OnClosedBar))
            .unwrap();
        assert_eq!(manager.daemon_status().unwrap().state, AlertDaemonState::Disconnected);

        manager.set_feed_connected(true, None);
        assert_eq!(manager.daemon_status().unwrap().state, AlertDaemonState::Armed);

        manager.mark_catch_up_complete(10_000);
        assert_eq!(
            manager.daemon_status().unwrap().state,
            AlertDaemonState::CatchUpComplete
        );

        let first = manager.on_closed_bar(None, "BTCUSDT", 99.0, 102.0, 98.5, 101.0, 60_000);
        assert_eq!(first.len(), 1);
        drop(manager);

        // Reopening and replaying the exact same closed bar must deduplicate in SQLite WAL.
        let reopened = AlertManager::open(Some(dir.path().to_path_buf()));
        let replay = reopened.on_closed_bar(None, "BTCUSDT", 99.0, 102.0, 98.5, 101.0, 60_000);
        assert!(replay.is_empty());
        assert_eq!(reopened.list_history().unwrap().len(), 1);
        assert_eq!(reopened.daemon_status().unwrap().last_catch_up_ms, Some(10_000));
    }

    #[test]
    fn sanitizes_control_characters_and_truncates_notifications() {
        let dirty = "Line1\nLine2\r\t\x07Alert!";
        assert_eq!(
            sanitize_notification_text(dirty, 120),
            "Line1 Line2   Alert!"
        );
        let long = "x".repeat(400);
        assert_eq!(
            sanitize_notification_text(&long, MAX_TITLE_CHARS).len(),
            MAX_TITLE_CHARS
        );
    }
}
