//! SQLite WAL persistence for alert rules, deduplicated trigger history, and daemon metadata.
//!
//! Uses its own `alerts.sqlite3` database so alert writes never contend with
//! workspace saves or paper execution locks.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use zt_core::alerts::{AlertTriggerEvent, PriceAlertRule};

const MAX_RETAINED_TRIGGERS: i64 = 500;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn trigger_dedup_key(event: &AlertTriggerEvent) -> String {
    if !event.dedup_key.is_empty() {
        event.dedup_key.clone()
    } else {
        format!(
            "{}:legacy:{}:{}",
            event.rule_id, event.triggered_at_ms, event.direction
        )
    }
}

#[derive(Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct LegacyAlertsJson {
    #[serde(default)]
    rules: Vec<PriceAlertRule>,
    #[serde(default)]
    history: Vec<AlertTriggerEvent>,
}

/// Durable SQLite WAL backing store for the desktop alert daemon.
pub struct AlertSqliteStore {
    conn: Connection,
}

impl AlertSqliteStore {
    /// Opens `<root>/alerts.sqlite3` in WAL mode with `synchronous=FULL`.
    pub fn open(root: impl AsRef<Path>) -> Result<Self, String> {
        let root = root.as_ref();
        std::fs::create_dir_all(root).map_err(err)?;
        let conn = Connection::open(root.join("alerts.sqlite3")).map_err(err)?;
        conn.busy_timeout(std::time::Duration::from_secs(3))
            .map_err(err)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=FULL;
             CREATE TABLE IF NOT EXISTS alert_rules (
                 id TEXT PRIMARY KEY,
                 symbol TEXT NOT NULL,
                 payload BLOB NOT NULL,
                 updated_at_ms INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS alert_triggers (
                 dedup_key TEXT PRIMARY KEY,
                 rule_id TEXT NOT NULL,
                 symbol TEXT NOT NULL,
                 triggered_at_ms INTEGER NOT NULL,
                 payload BLOB NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_alert_triggers_ts
                 ON alert_triggers (triggered_at_ms DESC);
             CREATE TABLE IF NOT EXISTS alert_daemon_meta (
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );",
        )
        .map_err(err)?;
        Ok(Self { conn })
    }

    /// Performs a one-time migration from legacy `alerts.json` when both SQLite tables are empty.
    pub fn migrate_legacy_json_if_empty(&mut self, json_path: &Path) -> Result<bool, String> {
        if !json_path.exists() {
            return Ok(false);
        }
        let rule_count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM alert_rules", [], |r| r.get(0))
            .map_err(err)?;
        let trigger_count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM alert_triggers", [], |r| r.get(0))
            .map_err(err)?;
        if rule_count > 0 || trigger_count > 0 {
            return Ok(false);
        }
        let Ok(bytes) = std::fs::read(json_path) else {
            return Ok(false);
        };
        let Ok(legacy) = serde_json::from_slice::<LegacyAlertsJson>(&bytes) else {
            return Ok(false);
        };
        for rule in &legacy.rules {
            let _ = self.upsert_rule(rule);
        }
        let _ = self.record_triggers(&legacy.history)?;
        self.set_meta("migrated_from_alerts_json", &now_ms().to_string())?;
        Ok(true)
    }

    /// Loads all persisted alert rules in stable insertion/update order.
    pub fn list_rules(&self) -> Result<Vec<PriceAlertRule>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT payload FROM alert_rules ORDER BY updated_at_ms DESC, id ASC")
            .map_err(err)?;
        let rows = stmt
            .query_map([], |row| row.get::<_, Vec<u8>>(0))
            .map_err(err)?;
        let mut rules = Vec::new();
        for row in rows {
            let bytes = row.map_err(err)?;
            if let Ok(rule) = serde_json::from_slice::<PriceAlertRule>(&bytes) {
                rules.push(rule);
            }
        }
        Ok(rules)
    }

    /// Inserts or updates a single alert rule atomically.
    pub fn upsert_rule(&mut self, rule: &PriceAlertRule) -> Result<(), String> {
        let payload = serde_json::to_vec(rule).map_err(err)?;
        self.conn
            .execute(
                "INSERT INTO alert_rules(id, symbol, payload, updated_at_ms)
                 VALUES(?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET
                     symbol=excluded.symbol,
                     payload=excluded.payload,
                     updated_at_ms=excluded.updated_at_ms",
                params![rule.id, rule.symbol, payload, now_ms()],
            )
            .map_err(err)?;
        Ok(())
    }

    /// Deletes one rule by identifier, returning `true` if a row was removed.
    pub fn delete_rule(&mut self, id: &str) -> Result<bool, String> {
        let changed = self
            .conn
            .execute("DELETE FROM alert_rules WHERE id = ?1", [id])
            .map_err(err)?;
        Ok(changed > 0)
    }

    /// Persists trigger events deduplicated by `dedup_key`, returning ONLY newly inserted events.
    pub fn record_triggers(
        &mut self,
        events: &[AlertTriggerEvent],
    ) -> Result<Vec<AlertTriggerEvent>, String> {
        if events.is_empty() {
            return Ok(Vec::new());
        }
        let tx = self.conn.transaction().map_err(err)?;
        let mut inserted = Vec::new();
        for event in events {
            let dedup_key = trigger_dedup_key(event);
            let mut stored = event.clone();
            stored.dedup_key = dedup_key.clone();
            let payload = serde_json::to_vec(&stored).map_err(err)?;
            let changed = tx
                .execute(
                    "INSERT OR IGNORE INTO alert_triggers(dedup_key, rule_id, symbol, triggered_at_ms, payload)
                     VALUES(?1, ?2, ?3, ?4, ?5)",
                    params![
                        dedup_key,
                        stored.rule_id,
                        stored.symbol,
                        stored.triggered_at_ms as i64,
                        payload
                    ],
                )
                .map_err(err)?;
            if changed > 0 {
                inserted.push(stored);
            }
        }
        // Keep table bounded while preserving the newest rows.
        tx.execute(
            "DELETE FROM alert_triggers WHERE dedup_key NOT IN (
                 SELECT dedup_key FROM alert_triggers
                 ORDER BY triggered_at_ms DESC, dedup_key DESC
                 LIMIT ?1
             )",
            params![MAX_RETAINED_TRIGGERS],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(inserted)
    }

    /// Returns up to `limit` most recent trigger events (newest first).
    pub fn list_history(&self, limit: usize) -> Result<Vec<AlertTriggerEvent>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT payload FROM alert_triggers
                 ORDER BY triggered_at_ms DESC, dedup_key DESC
                 LIMIT ?1",
            )
            .map_err(err)?;
        let rows = stmt
            .query_map([limit as i64], |row| row.get::<_, Vec<u8>>(0))
            .map_err(err)?;
        let mut history = Vec::new();
        for row in rows {
            let bytes = row.map_err(err)?;
            if let Ok(event) = serde_json::from_slice::<AlertTriggerEvent>(&bytes) {
                history.push(event);
            }
        }
        Ok(history)
    }

    /// Clears all persisted trigger history rows.
    pub fn clear_history(&mut self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM alert_triggers", [])
            .map_err(err)?;
        Ok(())
    }

    /// Reads one daemon metadata key, if set.
    pub fn get_meta(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT value FROM alert_daemon_meta WHERE key = ?1",
                [key],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)
    }

    /// Stores one daemon metadata key/value entry.
    pub fn set_meta(&mut self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO alert_daemon_meta(key, value)
                 VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map_err(err)?;
        Ok(())
    }

    /// Returns the active SQLite journal mode (used in verification tests).
    pub fn journal_mode(&self) -> Result<String, String> {
        self.conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .map_err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zt_core::alerts::{AlertCondition, AlertEvalMode, CrossDirection};

    fn sample_rule(id: &str) -> PriceAlertRule {
        PriceAlertRule {
            id: id.into(),
            symbol: "BTCUSDT".into(),
            name: "Level".into(),
            drawing_id: Some("d1".into()),
            condition: AlertCondition::HorizontalCross {
                level: 100.0,
                direction: CrossDirection::Above,
            },
            once: false,
            enabled: true,
            cooldown_ms: 0,
            last_triggered_ms: None,
            created_at_ms: 1,
            eval_mode: AlertEvalMode::OnEvent,
        }
    }

    fn sample_event(dedup_key: &str, ts_ms: u64) -> AlertTriggerEvent {
        AlertTriggerEvent {
            rule_id: "r1".into(),
            symbol: "BTCUSDT".into(),
            name: "Level".into(),
            drawing_id: Some("d1".into()),
            trigger_price: 101.0,
            level_price: 100.0,
            direction: "above".into(),
            message: "crossed".into(),
            triggered_at_ms: ts_ms,
            dedup_key: dedup_key.into(),
        }
    }

    #[test]
    fn uses_wal_mode_and_deduplicates_triggers_across_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = AlertSqliteStore::open(dir.path()).unwrap();
        assert_eq!(store.journal_mode().unwrap().to_ascii_lowercase(), "wal");

        store.upsert_rule(&sample_rule("r1")).unwrap();
        let first = store
            .record_triggers(&[sample_event("r1:onEvent:2000:above", 2_000)])
            .unwrap();
        assert_eq!(first.len(), 1);
        store.set_meta("last_catch_up_ms", "2500").unwrap();
        drop(store);

        let mut reopened = AlertSqliteStore::open(dir.path()).unwrap();
        assert_eq!(reopened.list_rules().unwrap().len(), 1);
        assert_eq!(
            reopened.get_meta("last_catch_up_ms").unwrap().as_deref(),
            Some("2500")
        );
        // Replaying the exact same dedup_key returns empty.
        let dup = reopened
            .record_triggers(&[sample_event("r1:onEvent:2000:above", 2_000)])
            .unwrap();
        assert!(dup.is_empty());
        assert_eq!(reopened.list_history(100).unwrap().len(), 1);
    }

    #[test]
    fn migrates_legacy_alerts_json_once() {
        let dir = tempfile::tempdir().unwrap();
        let legacy_path = dir.path().join("alerts.json");
        let legacy = LegacyAlertsJson {
            rules: vec![sample_rule("legacy-r1")],
            history: vec![sample_event("legacy-r1:onEvent:1000:above", 1_000)],
        };
        std::fs::write(&legacy_path, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let mut store = AlertSqliteStore::open(dir.path()).unwrap();
        assert!(store.migrate_legacy_json_if_empty(&legacy_path).unwrap());
        assert!(!store.migrate_legacy_json_if_empty(&legacy_path).unwrap());
        assert_eq!(store.list_rules().unwrap()[0].id, "legacy-r1");
        assert_eq!(store.list_history(100).unwrap().len(), 1);
    }
}
