import assert from "node:assert/strict";
import test from "node:test";
import { INDICATOR_LIBRARY, createStudy } from "../src/lib/indicator-library";
import { evaluateIndicator, evaluateIndicatorTail } from "../src/lib/chart/indicators/evaluators";
import { aggregateBigTrades, formatCompactUsd } from "../src/lib/chart/overlays/big-trades";
import {
  createSmartBigTradesOverlay,
  DEFAULT_BIG_TRADES_SETTINGS,
  sanitizeChartOverlay,
  searchOverlays,
  WORKFLOW_BUNDLES,
  GEX_WALLS_OVERLAY_ID,
  HEATMAP_OVERLAY_ID,
  FOOTPRINT_OVERLAY_ID,
  OPTIONS_FLOW_OVERLAY_ID,
} from "../src/lib/chart/overlays/contracts";
import type { TradeEvent } from "../src/lib/market/types";

test("searchOverlays matches OpenMarket-style queries across order flow, derivatives, and options", () => {
  assert.ok(searchOverlays("whale").some(o => o.type === "big-trades"));
  assert.ok(searchOverlays("heatmap").some(o => o.id === HEATMAP_OVERLAY_ID));
  assert.ok(searchOverlays("footprint").some(o => o.id === FOOTPRINT_OVERLAY_ID));
  assert.ok(searchOverlays("gex").some(o => o.id === GEX_WALLS_OVERLAY_ID));
  assert.ok(searchOverlays("sweep").some(o => o.id === OPTIONS_FLOW_OVERLAY_ID));
  assert.ok(searchOverlays("liq").some(o => o.type === "liquidations"));
  assert.ok(WORKFLOW_BUNDLES.length === 3);
});

test("sanitizeChartOverlay preserves new order-flow and options overlay types", () => {
  const smart = sanitizeChartOverlay(createSmartBigTradesOverlay(25_000, true));
  assert.ok(smart && smart.type === "big-trades");
  const fp = sanitizeChartOverlay({ id: FOOTPRINT_OVERLAY_ID, type: "footprint", visible: true, zIndex: 20, settings: { tickGrouping: 5, imbalanceRatio: 3, showDeltaStrip: true } });
  assert.deepEqual(fp?.settings, { tickGrouping: 5, imbalanceRatio: 3, showDeltaStrip: true });
});

test("Big Orders autoThreshold adapts to 98th percentile and marks bursts", () => {
  const trades: TradeEvent[] = Array.from({ length: 12 }, (_, i) => ({
    type: "trade",
    provider: "binance",
    environment: "live",
    symbol: "BTCUSDT",
    exchange: "BINANCE",
    timestamp: i * 1_000,
    sequence: i + 1,
    price: 100_000,
    quantity: i === 11 ? 10 : 0.1,
    side: "buy",
  }));
  // Add 2 more prints in the whale bucket to verify burst detection (count >= 3)
  trades.push({ ...trades[11], timestamp: 11_050, sequence: 100, quantity: 1 });
  trades.push({ ...trades[11], timestamp: 11_090, sequence: 101, quantity: 1 });
  const res = aggregateBigTrades(trades, 1, { ...DEFAULT_BIG_TRADES_SETTINGS, minimumNotional: 10_000, autoThreshold: true });
  assert.equal(res.clusters.length, 1);
  assert.equal(res.clusters[0].isBurst, true);
  assert.equal(formatCompactUsd(1_250_000), "$1.3M");
  assert.equal(formatCompactUsd(250_000), "$250K");
});

test("new oscillator studies (RSI, MACD, ATR, Stoch) match tail evaluation", () => {
  const bars = Array.from({ length: 40 }, (_, i) => ({
    t: 1_700_000_000_000 + i * 60_000,
    o: 100 + Math.sin(i / 3) * 5,
    h: 103 + Math.sin(i / 3) * 5,
    l: 97 + Math.sin(i / 3) * 5,
    c: 101 + Math.cos(i / 3) * 4,
    v: 100 + i,
  }));
  for (const id of ["rsi14", "macd", "atr14", "stoch14"]) {
    assert.ok(INDICATOR_LIBRARY.some(d => d.id === id), `${id} registered`);
    const study = createStudy(id);
    const full = evaluateIndicator(study, bars, "UTC");
    const tail = evaluateIndicatorTail(study, bars, "UTC");
    for (const output of full) {
      const t = tail.find(x => x.id === output.id);
      assert.equal(t?.value, output.values.at(-1), `${id}:${output.id}`);
    }
  }
});
