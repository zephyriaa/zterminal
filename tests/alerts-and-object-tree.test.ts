import test from "node:test";
import assert from "node:assert/strict";
import {
  drawingToAlertCondition,
  evaluateAlertsLocally,
  normalizeAlertSymbol,
} from "../src/stores/alerts";
import { PANEL_DEFINITIONS } from "../src/lib/workspace-dock-layout";
import type { DrawingObject } from "../src/lib/chart/contracts";
import type { PriceAlertRule } from "../src/lib/desktop/runtime";

function baseDrawing(type: DrawingObject["type"], anchors: DrawingObject["anchors"]): DrawingObject {
  return {
    schemaVersion: 1,
    id: `draw-${type}`,
    type,
    instrument: { provider: "binance", exchange: "BINANCE", product: "perpetual", nativeSymbol: "BTCUSDT" },
    chartId: "primary-chart",
    anchors,
    style: { color: "#a78bfa", width: 2, lineStyle: "solid", opacity: 1 },
    visibility: { timeframes: "all" },
    locked: false,
    hidden: false,
    zOrder: 1,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

test("drawingToAlertCondition maps supported drawings and ignores unsupported shapes", () => {
  assert.deepEqual(
    drawingToAlertCondition(baseDrawing("horizontal-line", [{ time: 1000, price: 95000 }]), "above"),
    { kind: "horizontalCross", level: 95000, direction: "above" },
  );
  assert.deepEqual(
    drawingToAlertCondition(
      baseDrawing("trend-line", [
        { time: 1000, price: 90000 },
        { time: 5000, price: 94000 },
      ]),
      "either",
    ),
    { kind: "trendlineCross", t1Ms: 1000, p1: 90000, t2Ms: 5000, p2: 94000, direction: "either" },
  );
  assert.deepEqual(
    drawingToAlertCondition(baseDrawing("long-position", [{ time: 1000, price: 88000 }, { time: 2000, price: 92000 }]), "below"),
    { kind: "horizontalCross", level: 88000, direction: "below" },
  );
  assert.equal(drawingToAlertCondition(baseDrawing("rectangle", [{ time: 1000, price: 90000 }, { time: 2000, price: 95000 }])), null);
  assert.equal(
    drawingToAlertCondition(baseDrawing("trend-line", [{ time: 1000, price: 90000 }, { time: 1000, price: 95000 }])),
    null,
  );
});

test("evaluateAlertsLocally handles symbol normalization, trendline interpolation, once, and cooldown", () => {
  assert.equal(normalizeAlertSymbol("BTC-USDT-SWAP"), "BTCUSDT");
  assert.equal(normalizeAlertSymbol("ETH_USDT"), "ETHUSDT");

  const rules: PriceAlertRule[] = [
    {
      id: "h-once",
      symbol: "BTC_USDT",
      name: "100k break",
      condition: { kind: "horizontalCross", level: 100_000, direction: "above" },
      once: true,
      enabled: true,
      cooldownMs: 0,
      createdAtMs: 1000,
    },
    {
      id: "tl-repeat",
      symbol: "BTC-USDT-SWAP",
      name: "Trend break",
      condition: { kind: "trendlineCross", t1Ms: 1000, p1: 99_000, t2Ms: 3000, p2: 101_000, direction: "above" },
      once: false,
      enabled: true,
      cooldownMs: 5000,
      createdAtMs: 1000,
    },
  ];

  // First tick only seeds baseline price (below both 100,000 and t=1000 trendline at 99,000).
  const s1 = evaluateAlertsLocally(rules, {}, "BTCUSDT", 98_500, 1000);
  assert.equal(s1.triggered.length, 0);

  // At t=2000 trendline is 100,000; tick 100,500 crosses both horizontal & trendline.
  const s2 = evaluateAlertsLocally(s1.nextRules, s1.nextLastPrices, "BTCUSDT", 100_500, 2000);
  assert.equal(s2.triggered.length, 2);
  assert.equal(s2.nextRules.find((r) => r.id === "h-once")?.enabled, false);

  // Cooldown suppresses repeat trendline trigger at t=4000.
  const s3 = evaluateAlertsLocally(s2.nextRules, s2.nextLastPrices, "BTCUSDT", 101_000, 3000);
  const s4 = evaluateAlertsLocally(s3.nextRules, s3.nextLastPrices, "BTCUSDT", 106_000, 4000);
  assert.equal(s4.triggered.length, 0);

  // After cooldown expires (t=9000, level=107,000 -> drop below then cross above at t=10000 level=108,000).
  const s5 = evaluateAlertsLocally(s4.nextRules, s4.nextLastPrices, "BTCUSDT", 106_000, 9000);
  const s6 = evaluateAlertsLocally(s5.nextRules, s5.nextLastPrices, "BTCUSDT", 109_000, 10_000);
  assert.equal(s6.triggered.length, 1);
  assert.equal(s6.triggered[0].ruleId, "tl-repeat");
});

test("PANEL_DEFINITIONS registers objects panel", () => {
  assert.deepEqual(PANEL_DEFINITIONS.objects, { component: "objects", title: "Objects & Alerts" });
});
