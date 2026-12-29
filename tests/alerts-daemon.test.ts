import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveBrowserDaemonStatus,
  evaluateAlertsLocally,
  evaluateClosedBarsLocally,
} from "../src/stores/alerts";
import type { PriceAlertRule } from "../src/lib/desktop/runtime";

function makeRule(id: string, evalMode: "onEvent" | "onClosedBar"): PriceAlertRule {
  return {
    id,
    symbol: "BTCUSDT",
    name: id,
    condition: { kind: "horizontalCross", level: 100, direction: "above" },
    once: false,
    enabled: true,
    cooldownMs: 0,
    lastTriggeredMs: null,
    createdAtMs: 1,
    evalMode,
  };
}

test("evaluateAlertsLocally skips onClosedBar rules and emits deterministic dedupKey", () => {
  const rules = [makeRule("tick-1", "onEvent"), makeRule("bar-1", "onClosedBar")];
  const baseline = evaluateAlertsLocally(rules, {}, "BTCUSDT", 99, 1_000);
  assert.equal(baseline.triggered.length, 0);

  const cross = evaluateAlertsLocally(baseline.nextRules, baseline.nextLastPrices, "BTCUSDT", 101, 2_000);
  assert.equal(cross.triggered.length, 1);
  assert.equal(cross.triggered[0].ruleId, "tick-1");
  assert.equal(cross.triggered[0].dedupKey, "tick-1:onEvent:2000:above");
});

test("evaluateClosedBarsLocally fires only onClosedBar rules with closedBar dedupKey", () => {
  const rules = [makeRule("tick-1", "onEvent"), makeRule("bar-1", "onClosedBar")];
  const res = evaluateClosedBarsLocally(rules, {}, "BTCUSDT", 98, 102, 97.5, 101, 60_000);
  assert.equal(res.triggered.length, 1);
  assert.equal(res.triggered[0].ruleId, "bar-1");
  assert.equal(res.triggered[0].dedupKey, "bar-1:closedBar:60000:above");
});

test("deriveBrowserDaemonStatus reflects sleeping, armed, and disconnected states", () => {
  assert.equal(deriveBrowserDaemonStatus([]).state, "sleeping");
  assert.equal(deriveBrowserDaemonStatus([makeRule("r1", "onEvent")], true).state, "armed");
  assert.equal(deriveBrowserDaemonStatus([makeRule("r1", "onEvent")], false).state, "disconnected");
});
