#![forbid(unsafe_code)]

//! Deterministic local price- and drawing-line-cross alert evaluation engine.
//!
//! No network, OS notification, or filesystem calls live in this module. The
//! engine evaluates incoming observed trade prices against armed rules and
//! returns trigger events for the host shell to persist and surface.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// Maximum number of alert rules retained by one local engine instance.
pub const MAX_ALERT_RULES: usize = 500;

/// Direction required for a price tick to trigger a line-cross rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CrossDirection {
    /// Fires when the previous price was at or below the level and the new price is above it.
    Above,
    /// Fires when the previous price was at or above the level and the new price is below it.
    Below,
    /// Fires on either an upward or downward cross.
    Either,
}

/// Evaluation cadence for an armed alert rule.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AlertEvalMode {
    /// Evaluates immediately on each observed price/trade event.
    #[default]
    OnEvent,
    /// Evaluates only when a bar closes, ignoring intrabar noise.
    OnClosedBar,
}

/// Operational lifecycle state exposed by the desktop alert daemon.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AlertDaemonState {
    /// At least one rule is armed and the live feed is connected.
    Armed,
    /// Zero rules are currently armed.
    Sleeping,
    /// Rules are armed, but the live market stream is disconnected.
    Disconnected,
    /// Post-reconnect or post-gap catch-up evaluation finished cleanly.
    CatchUpComplete,
}

/// Human-readable status snapshot reported by the desktop alert daemon.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertDaemonStatus {
    /// High-level daemon lifecycle state.
    pub state: AlertDaemonState,
    /// Number of currently enabled alert rules.
    pub armed_rule_count: usize,
    /// Whether an active market stream is currently connected.
    pub feed_connected: bool,
    /// Epoch milliseconds of the most recently evaluated market event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_event_ms: Option<u64>,
    /// Epoch milliseconds of the most recent completed catch-up sweep.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_catch_up_ms: Option<u64>,
    /// Optional status detail explaining disconnect or catch-up reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Geometry and cross rule for an alert condition.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AlertCondition {
    /// Horizontal price level cross.
    HorizontalCross {
        /// Target price level.
        level: f64,
        /// Cross direction requirement.
        direction: CrossDirection,
    },
    /// Linearly interpolated diagonal trendline / ray cross between two anchors.
    TrendlineCross {
        /// First anchor timestamp in epoch milliseconds.
        t1_ms: i64,
        /// First anchor price.
        p1: f64,
        /// Second anchor timestamp in epoch milliseconds.
        t2_ms: i64,
        /// Second anchor price.
        p2: f64,
        /// Cross direction requirement.
        direction: CrossDirection,
    },
}

impl AlertCondition {
    /// Validates that the condition parameters are finite and well-formed.
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::HorizontalCross { level, .. } => {
                if !level.is_finite() || *level <= 0.0 {
                    return Err("Alert level must be a finite positive number".into());
                }
            }
            Self::TrendlineCross {
                t1_ms,
                p1,
                t2_ms,
                p2,
                ..
            } => {
                if t1_ms == t2_ms {
                    return Err("Trendline alert anchors must have distinct timestamps".into());
                }
                if !p1.is_finite() || !p2.is_finite() || *p1 <= 0.0 || *p2 <= 0.0 {
                    return Err("Trendline alert prices must be finite positive numbers".into());
                }
            }
        }
        Ok(())
    }

    /// Evaluates the target level price at the given timestamp in epoch milliseconds.
    #[must_use]
    pub fn level_at(&self, ts_ms: u64) -> Option<f64> {
        match self {
            Self::HorizontalCross { level, .. } => {
                if level.is_finite() && *level > 0.0 {
                    Some(*level)
                } else {
                    None
                }
            }
            Self::TrendlineCross {
                t1_ms,
                p1,
                t2_ms,
                p2,
                ..
            } => {
                if t1_ms == t2_ms || !p1.is_finite() || !p2.is_finite() {
                    return None;
                }
                let t = ts_ms as f64;
                let ratio = (t - (*t1_ms as f64)) / ((*t2_ms as f64) - (*t1_ms as f64));
                let level = p1 + (p2 - p1) * ratio;
                if level.is_finite() && level > 0.0 {
                    Some(level)
                } else {
                    None
                }
            }
        }
    }

    /// Returns the configured cross direction.
    #[must_use]
    pub fn direction(&self) -> CrossDirection {
        match self {
            Self::HorizontalCross { direction, .. } | Self::TrendlineCross { direction, .. } => {
                *direction
            }
        }
    }
}

/// Persistent price or drawing-line cross alert rule.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceAlertRule {
    /// Unique identifier for the rule.
    pub id: String,
    /// Market symbol (normalized internally when matching ticks).
    pub symbol: String,
    /// Human-readable alert name or note.
    pub name: String,
    /// Optional chart drawing ID linked to this alert.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawing_id: Option<String>,
    /// Condition evaluated against incoming prices.
    pub condition: AlertCondition,
    /// When true, the rule automatically disables itself after firing once.
    #[serde(default)]
    pub once: bool,
    /// Whether the rule is currently armed.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Minimum milliseconds between consecutive triggers for repeating rules.
    #[serde(default)]
    pub cooldown_ms: u64,
    /// Last trigger timestamp in epoch milliseconds, if previously fired.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_triggered_ms: Option<u64>,
    /// Rule creation timestamp in epoch milliseconds.
    #[serde(default)]
    pub created_at_ms: u64,
    /// Whether the rule triggers on live events or only on closed bars.
    #[serde(default)]
    pub eval_mode: AlertEvalMode,
}

fn default_true() -> bool {
    true
}

/// Emitted when an armed rule detects a qualifying price cross.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertTriggerEvent {
    /// Identifier of the rule that fired.
    pub rule_id: String,
    /// Normalized symbol key of the rule.
    pub symbol: String,
    /// Display name of the rule.
    pub name: String,
    /// Linked drawing ID, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawing_id: Option<String>,
    /// Observed trade price that crossed the level.
    pub trigger_price: f64,
    /// Computed target level price at the moment of the cross.
    pub level_price: f64,
    /// Direction of the observed cross (`"above"` or `"below"`).
    pub direction: String,
    /// Concise human-readable trigger summary.
    pub message: String,
    /// Timestamp of the triggering tick in epoch milliseconds.
    pub triggered_at_ms: u64,
    /// Deterministic deduplication key persisted by SQLite WAL storage.
    #[serde(default)]
    pub dedup_key: String,
}

/// Normalizes venue-specific symbol strings (`BTC_USDT`, `BTC-USDT-SWAP`, `BTCUSDT`)
/// into a canonical uppercase comparison key.
#[must_use]
pub fn normalize_alert_symbol(symbol: &str) -> String {
    let upper = symbol.trim().to_ascii_uppercase();
    let stripped = upper
        .strip_suffix("-SWAP")
        .or_else(|| upper.strip_suffix("_SWAP"))
        .unwrap_or(&upper);
    stripped
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect()
}

/// Stateful in-memory evaluator for price and line-cross alerts.
#[derive(Clone, Debug, Default)]
pub struct AlertEngine {
    rules: Vec<PriceAlertRule>,
    last_prices: HashMap<String, (f64, u64)>,
    last_bar_closes: HashMap<String, (f64, u64)>,
}

impl AlertEngine {
    /// Creates an empty alert engine.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Replaces the engine's rule list (silently skipping invalid rules or entries past `MAX_ALERT_RULES`).
    pub fn set_rules(&mut self, rules: Vec<PriceAlertRule>) {
        self.rules = rules
            .into_iter()
            .filter(|rule| validate_rule(rule).is_ok())
            .take(MAX_ALERT_RULES)
            .collect();
    }

    /// Returns a cloned snapshot of all retained alert rules.
    #[must_use]
    pub fn list_rules(&self) -> Vec<PriceAlertRule> {
        self.rules.clone()
    }

    /// Inserts or updates a single alert rule after validating bounds and condition parameters.
    pub fn upsert_rule(&mut self, mut rule: PriceAlertRule) -> Result<PriceAlertRule, String> {
        rule.id = rule.id.trim().to_string();
        rule.symbol = rule.symbol.trim().to_ascii_uppercase();
        rule.name = rule.name.trim().to_string();
        validate_rule(&rule)?;
        if let Some(existing) = self.rules.iter_mut().find(|item| item.id == rule.id) {
            *existing = rule.clone();
            return Ok(rule);
        }
        if self.rules.len() >= MAX_ALERT_RULES {
            return Err(format!("Maximum of {MAX_ALERT_RULES} alert rules reached"));
        }
        self.rules.push(rule.clone());
        Ok(rule)
    }

    /// Removes the rule matching `id`, returning true when a rule was deleted.
    pub fn delete_rule(&mut self, id: &str) -> bool {
        let before = self.rules.len();
        self.rules.retain(|rule| rule.id != id);
        self.rules.len() != before
    }

    /// Evaluates a single observed price tick for `symbol` and returns all triggered events.
    ///
    /// A previous finite observation for the same normalized symbol is required
    /// before any cross can fire so arming an alert never triggers spuriously on
    /// the very first tick.
    pub fn evaluate_tick(&mut self, symbol: &str, price: f64, ts_ms: u64) -> Vec<AlertTriggerEvent> {
        if !price.is_finite() || price <= 0.0 {
            return Vec::new();
        }
        let key = normalize_alert_symbol(symbol);
        if key.is_empty() {
            return Vec::new();
        }

        let previous = self.last_prices.get(&key).copied();
        let mut triggered = Vec::new();

        if let Some((prev_price, prev_ts_ms)) = previous {
            for rule in &mut self.rules {
                if !rule.enabled
                    || rule.eval_mode != AlertEvalMode::OnEvent
                    || normalize_alert_symbol(&rule.symbol) != key
                {
                    continue;
                }
                if let Some(last) = rule.last_triggered_ms {
                    if rule.cooldown_ms > 0 && ts_ms.saturating_sub(last) < rule.cooldown_ms {
                        continue;
                    }
                }
                let Some(prev_level) = rule.condition.level_at(prev_ts_ms) else {
                    continue;
                };
                let Some(curr_level) = rule.condition.level_at(ts_ms) else {
                    continue;
                };

                let crossed_above = prev_price <= prev_level && price > curr_level;
                let crossed_below = prev_price >= prev_level && price < curr_level;

                let fired_direction = match rule.condition.direction() {
                    CrossDirection::Above if crossed_above => Some("above"),
                    CrossDirection::Below if crossed_below => Some("below"),
                    CrossDirection::Either if crossed_above => Some("above"),
                    CrossDirection::Either if crossed_below => Some("below"),
                    _ => None,
                };

                if let Some(dir) = fired_direction {
                    rule.last_triggered_ms = Some(ts_ms);
                    if rule.once {
                        rule.enabled = false;
                    }
                    let label = if rule.name.is_empty() {
                        rule.symbol.clone()
                    } else {
                        rule.name.clone()
                    };
                    let verb = if dir == "above" {
                        "crossed above"
                    } else {
                        "crossed below"
                    };
                    let message = format!(
                        "{} {} {:.2} (last {:.2})",
                        label, verb, curr_level, price
                    );
                    triggered.push(AlertTriggerEvent {
                        rule_id: rule.id.clone(),
                        symbol: key.clone(),
                        name: label,
                        drawing_id: rule.drawing_id.clone(),
                        trigger_price: price,
                        level_price: curr_level,
                        direction: dir.to_string(),
                        message,
                        triggered_at_ms: ts_ms,
                        dedup_key: format!("{}:onEvent:{ts_ms}:{dir}", rule.id),
                    });
                }
            }
        }

        self.last_prices.insert(key, (price, ts_ms));
        triggered
    }

    /// Evaluates armed [`AlertEvalMode::OnClosedBar`] rules against one finalized candle.
    pub fn evaluate_closed_bar(
        &mut self,
        symbol: &str,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        close_ts_ms: u64,
    ) -> Vec<AlertTriggerEvent> {
        if !open.is_finite()
            || !high.is_finite()
            || !low.is_finite()
            || !close.is_finite()
            || close <= 0.0
        {
            return Vec::new();
        }
        let key = normalize_alert_symbol(symbol);
        if key.is_empty() {
            return Vec::new();
        }

        let previous = self.last_bar_closes.get(&key).copied();
        let mut triggered = Vec::new();

        for rule in &mut self.rules {
            if !rule.enabled
                || rule.eval_mode != AlertEvalMode::OnClosedBar
                || normalize_alert_symbol(&rule.symbol) != key
            {
                continue;
            }
            if let Some(last) = rule.last_triggered_ms {
                if rule.cooldown_ms > 0 && close_ts_ms.saturating_sub(last) < rule.cooldown_ms {
                    continue;
                }
            }
            let Some(curr_level) = rule.condition.level_at(close_ts_ms) else {
                continue;
            };
            let prev_level = previous
                .and_then(|(_, prev_ts)| rule.condition.level_at(prev_ts))
                .unwrap_or(curr_level);
            let prev_ref = previous.map_or(open, |(prev_close, _)| prev_close);

            let crossed_above =
                (prev_ref <= prev_level && close > curr_level) || (low <= curr_level && close > curr_level);
            let crossed_below =
                (prev_ref >= prev_level && close < curr_level) || (high >= curr_level && close < curr_level);

            let fired_direction = match rule.condition.direction() {
                CrossDirection::Above if crossed_above => Some("above"),
                CrossDirection::Below if crossed_below => Some("below"),
                CrossDirection::Either if crossed_above => Some("above"),
                CrossDirection::Either if crossed_below => Some("below"),
                _ => None,
            };

            if let Some(dir) = fired_direction {
                rule.last_triggered_ms = Some(close_ts_ms);
                if rule.once {
                    rule.enabled = false;
                }
                let label = if rule.name.is_empty() {
                    rule.symbol.clone()
                } else {
                    rule.name.clone()
                };
                let verb = if dir == "above" {
                    "closed above"
                } else {
                    "closed below"
                };
                let message = format!(
                    "{} {} {:.2} (close {:.2})",
                    label, verb, curr_level, close
                );
                triggered.push(AlertTriggerEvent {
                    rule_id: rule.id.clone(),
                    symbol: key.clone(),
                    name: label,
                    drawing_id: rule.drawing_id.clone(),
                    trigger_price: close,
                    level_price: curr_level,
                    direction: dir.to_string(),
                    message,
                    triggered_at_ms: close_ts_ms,
                    dedup_key: format!("{}:closedBar:{close_ts_ms}:{dir}", rule.id),
                });
            }
        }

        self.last_bar_closes.insert(key, (close, close_ts_ms));
        triggered
    }
}

fn validate_rule(rule: &PriceAlertRule) -> Result<(), String> {
    if rule.id.trim().is_empty() || rule.id.len() > 128 {
        return Err("Alert rule id must be between 1 and 128 characters".into());
    }
    if normalize_alert_symbol(&rule.symbol).is_empty() || rule.symbol.len() > 64 {
        return Err("Alert rule symbol must be non-empty and at most 64 characters".into());
    }
    if rule.name.len() > 160 {
        return Err("Alert rule name must be at most 160 characters".into());
    }
    rule.condition.validate()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rule(id: &str, symbol: &str, condition: AlertCondition, once: bool, cooldown_ms: u64) -> PriceAlertRule {
        PriceAlertRule {
            id: id.into(),
            symbol: symbol.into(),
            name: id.into(),
            drawing_id: None,
            condition,
            once,
            enabled: true,
            cooldown_ms,
            last_triggered_ms: None,
            created_at_ms: 1_000,
            eval_mode: AlertEvalMode::OnEvent,
        }
    }

    #[test]
    fn horizontal_cross_above_below_and_either_require_prior_tick() {
        let mut engine = AlertEngine::new();
        engine
            .upsert_rule(sample_rule(
                "up",
                "BTCUSDT",
                AlertCondition::HorizontalCross {
                    level: 100.0,
                    direction: CrossDirection::Above,
                },
                false,
                0,
            ))
            .unwrap();
        engine
            .upsert_rule(sample_rule(
                "down",
                "BTC_USDT",
                AlertCondition::HorizontalCross {
                    level: 100.0,
                    direction: CrossDirection::Below,
                },
                false,
                0,
            ))
            .unwrap();
        engine
            .upsert_rule(sample_rule(
                "either",
                "BTC-USDT-SWAP",
                AlertCondition::HorizontalCross {
                    level: 100.0,
                    direction: CrossDirection::Either,
                },
                false,
                0,
            ))
            .unwrap();

        // First observation establishes baseline only.
        assert!(engine.evaluate_tick("BTCUSDT", 99.0, 1_000).is_empty());

        // Cross up fires "up" and "either".
        let fired = engine.evaluate_tick("BTCUSDT", 101.0, 2_000);
        assert_eq!(fired.len(), 2);
        let ids: Vec<&str> = fired.iter().map(|e| e.rule_id.as_str()).collect();
        assert!(ids.contains(&"up"));
        assert!(ids.contains(&"either"));

        // Cross down fires "down" and "either".
        let fired_down = engine.evaluate_tick("BTC_USDT", 98.5, 3_000);
        assert_eq!(fired_down.len(), 2);
        let ids_down: Vec<&str> = fired_down.iter().map(|e| e.rule_id.as_str()).collect();
        assert!(ids_down.contains(&"down"));
        assert!(ids_down.contains(&"either"));
    }

    #[test]
    fn trendline_interpolation_cross_detects_breakout() {
        let mut engine = AlertEngine::new();
        engine
            .upsert_rule(sample_rule(
                "tl",
                "ETHUSDT",
                AlertCondition::TrendlineCross {
                    t1_ms: 1_000,
                    p1: 2_000.0,
                    t2_ms: 3_000,
                    p2: 2_100.0,
                    direction: CrossDirection::Above,
                },
                false,
                0,
            ))
            .unwrap();

        // At t=1500 line is at 2025; price 2020 is below.
        assert!(engine.evaluate_tick("ETHUSDT", 2_020.0, 1_500).is_empty());
        // At t=2000 line is at 2050; price 2055 crosses above.
        let events = engine.evaluate_tick("ETHUSDT", 2_055.0, 2_000);
        assert_eq!(events.len(), 1);
        assert!((events[0].level_price - 2_050.0).abs() < 1e-9);
        assert_eq!(events[0].direction, "above");
    }

    #[test]
    fn once_disarms_and_cooldown_suppresses_repeat_triggers() {
        let mut engine = AlertEngine::new();
        engine
            .upsert_rule(sample_rule(
                "once-rule",
                "SOLUSDT",
                AlertCondition::HorizontalCross {
                    level: 150.0,
                    direction: CrossDirection::Either,
                },
                true,
                0,
            ))
            .unwrap();
        engine
            .upsert_rule(sample_rule(
                "cool-rule",
                "SOLUSDT",
                AlertCondition::HorizontalCross {
                    level: 150.0,
                    direction: CrossDirection::Either,
                },
                false,
                5_000,
            ))
            .unwrap();

        assert!(engine.evaluate_tick("SOLUSDT", 149.0, 1_000).is_empty());
        assert_eq!(engine.evaluate_tick("SOLUSDT", 151.0, 2_000).len(), 2);

        // Inside cooldown window and "once" disarmed -> zero triggers.
        assert!(engine.evaluate_tick("SOLUSDT", 149.0, 4_000).is_empty());
        // After cooldown expires, only repeating rule fires.
        let after = engine.evaluate_tick("SOLUSDT", 151.0, 8_000);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].rule_id, "cool-rule");

        let saved_once = engine
            .list_rules()
            .into_iter()
            .find(|r| r.id == "once-rule")
            .unwrap();
        assert!(!saved_once.enabled);
    }

    #[test]
    fn rejects_invalid_prices_and_degenerate_trendlines() {
        let mut engine = AlertEngine::new();
        assert!(engine
            .upsert_rule(sample_rule(
                "bad-nan",
                "BTCUSDT",
                AlertCondition::HorizontalCross {
                    level: f64::NAN,
                    direction: CrossDirection::Above,
                },
                false,
                0,
            ))
            .is_err());
        assert!(engine
            .upsert_rule(sample_rule(
                "bad-tl",
                "BTCUSDT",
                AlertCondition::TrendlineCross {
                    t1_ms: 5_000,
                    p1: 100.0,
                    t2_ms: 5_000,
                    p2: 110.0,
                    direction: CrossDirection::Above,
                },
                false,
                0,
            ))
            .is_err());
        assert!(engine.evaluate_tick("BTCUSDT", f64::INFINITY, 1_000).is_empty());
        assert!(engine.evaluate_tick("BTCUSDT", -1.0, 2_000).is_empty());
    }

    #[test]
    fn closed_bar_rules_skip_ticks_and_emit_deterministic_dedup_keys() {
        let mut engine = AlertEngine::new();
        let mut bar_rule = sample_rule(
            "bar-breakout",
            "BTCUSDT",
            AlertCondition::HorizontalCross {
                level: 100.0,
                direction: CrossDirection::Above,
            },
            false,
            60_000,
        );
        bar_rule.eval_mode = AlertEvalMode::OnClosedBar;
        let tick_rule = sample_rule(
            "tick-breakout",
            "BTCUSDT",
            AlertCondition::HorizontalCross {
                level: 100.0,
                direction: CrossDirection::Above,
            },
            false,
            0,
        );
        engine.upsert_rule(bar_rule).unwrap();
        engine.upsert_rule(tick_rule).unwrap();

        assert!(engine.evaluate_tick("BTCUSDT", 99.0, 1_000).is_empty());
        let tick_fired = engine.evaluate_tick("BTCUSDT", 101.0, 2_000);
        assert_eq!(tick_fired.len(), 1);
        assert_eq!(tick_fired[0].rule_id, "tick-breakout");
        assert_eq!(tick_fired[0].dedup_key, "tick-breakout:onEvent:2000:above");

        let bar_fired = engine.evaluate_closed_bar("BTCUSDT", 98.0, 102.0, 97.5, 101.5, 60_000);
        assert_eq!(bar_fired.len(), 1);
        assert_eq!(bar_fired[0].rule_id, "bar-breakout");
        assert_eq!(bar_fired[0].dedup_key, "bar-breakout:closedBar:60000:above");
    }
}
