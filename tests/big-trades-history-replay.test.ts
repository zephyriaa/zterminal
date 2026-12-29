import assert from "node:assert/strict";
import test from "node:test";
import { detectBigTrades } from "../src/lib/chart/overlays/big-trades";
import { DEFAULT_BIG_TRADES_SETTINGS } from "../src/lib/chart/overlays/contracts";
import {
  evaluateBigOrdersCoverage,
  mergeNormalizedTrades,
  normalizeBinanceAggTrade,
  normalizeGateioHistoricalTrade,
  splitBinanceTradeWindows,
} from "../src/lib/market/historical-trades";
import { OrderFlowSession } from "../src/lib/market/order-flow-session";

test("detectBigTrades distinguishes large_trades from burst_clusters and exposes resolved autoThreshold", () => {
  const gateTrades = [
    normalizeGateioHistoricalTrade({ id: 1, create_time_ms: 1798491600.1, price: "50000", size: "1000" }, "BTC_USDT", 0.0001)!, // $5,000
    normalizeGateioHistoricalTrade({ id: 2, create_time_ms: 1798491600.2, price: "50000", size: "1000" }, "BTC_USDT", 0.0001)!, // $5,000
    normalizeGateioHistoricalTrade({ id: 3, create_time_ms: 1798491600.3, price: "50000", size: "12000" }, "BTC_USDT", 0.0001)!, // $60,000
  ];
  const single = detectBigTrades(gateTrades, { ...DEFAULT_BIG_TRADES_SETTINGS, detectionMode: "large_trades", minimumNotional: 10_000, autoThreshold: false }, 0.1);
  assert.equal(single.method, "large_trades");
  assert.equal(single.clusters.length, 1);
  assert.equal(single.clusters[0].count, 1);
  assert.equal(single.clusters[0].eventGranularity, "individual");
  assert.equal(single.resolvedThreshold, 10_000);

  const grouped = detectBigTrades(gateTrades, { ...DEFAULT_BIG_TRADES_SETTINGS, detectionMode: "burst_clusters", aggregationWindowMs: 1000, priceGroupTicks: 1, minimumNotional: 65_000, autoThreshold: false }, 0.1);
  assert.equal(grouped.method, "burst_clusters");
  assert.equal(grouped.clusters.length, 1);
  assert.equal(grouped.clusters[0].count, 3);
  assert.equal(grouped.clusters[0].isBurst, true);
  assert.equal(grouped.clusters[0].notional, 70_000);

  const many = Array.from({ length: 20 }, (_, i) =>
    normalizeGateioHistoricalTrade({ id: 100 + i, create_time_ms: 1798491700 + i * 0.1, price: "50000", size: String((i + 1) * 1000) }, "BTC_USDT", 0.0001)!,
  );
  const auto = detectBigTrades(many, { ...DEFAULT_BIG_TRADES_SETTINGS, detectionMode: "large_trades", minimumNotional: 10_000, autoThreshold: true }, 0.1);
  assert.ok(auto.resolvedThreshold >= 95_000, `expected p98 threshold >= 95k, got ${auto.resolvedThreshold}`);
});

test("Gate.io REST fractional seconds & Binance aggTrades normalize accurately", () => {
  const gate = normalizeGateioHistoricalTrade({ id: 961024857, contract: "BTC_USDT", create_time_ms: 1798491604.919, size: -241, price: "48616.2" }, "BTC_USDT", 0.0001);
  assert.ok(gate);
  assert.equal(gate.timestamp, 1798491604919);
  assert.equal(gate.side, "sell");
  assert.equal(gate.quantity, 241);
  assert.equal(gate.granularity, "individual");
  assert.equal(gate.eventId, "961024857");

  const binance = normalizeBinanceAggTrade({ a: 3657893477, p: "48653.40", q: "0.141", T: 1798491605163, m: true }, "BTCUSDT");
  assert.ok(binance);
  assert.equal(binance.side, "sell");
  assert.equal(binance.granularity, "aggregate");
  assert.equal(binance.eventId, "3657893477");

  const slices = splitBinanceTradeWindows(0, 3 * 60 * 60 * 1000, 55 * 60 * 1000, 6);
  assert.equal(slices.length, 4);
  for (const s of slices) {
    assert.ok(s.to - s.from <= 55 * 60 * 1000);
  }
});

test("mergeNormalizedTrades deduplicates overlapping historical and live events deterministically", () => {
  const a = normalizeGateioHistoricalTrade({ id: 10, create_time_ms: 1798491601, price: "50000", size: 5000 }, "BTC_USDT", 0.0001)!;
  const b = normalizeGateioHistoricalTrade({ id: 11, create_time_ms: 1798491602, price: "50010", size: 6000 }, "BTC_USDT", 0.0001)!;
  const bLive = { ...b, source: "live" as const };
  const merged = mergeNormalizedTrades([b, a], [bLive, a]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map(t => t.eventId), ["10", "11"]);
});

test("OrderFlowSession historical archive drives deterministic Bar Replay cutoffs even when live WS drops", () => {
  const session = new OrderFlowSession("gateio", "BTC_USDT", "live");
  const t1 = normalizeGateioHistoricalTrade({ id: 1, create_time_ms: 1700000010, price: "50000", size: 20000 }, "BTC_USDT", 0.0001)!;
  const t2 = normalizeGateioHistoricalTrade({ id: 2, create_time_ms: 1700000300, price: "50500", size: 20000 }, "BTC_USDT", 0.0001)!;
  session.ingestHistoricalTrades([t1, t2]);
  session.updateHealth({ provider: "gateio", symbol: "BTC_USDT", state: "UNAVAILABLE", updatedAt: Date.now() });

  const settings = { ...DEFAULT_BIG_TRADES_SETTINGS, detectionMode: "large_trades" as const, minimumNotional: 50_000, autoThreshold: false };
  const before = session.bigTradesArchive(0.1, settings, { fromMs: 1700000000_000, cutoffMs: 1700000100_000 });
  const after = session.bigTradesArchive(0.1, settings, { fromMs: 1700000000_000, cutoffMs: 1700000400_000 });
  const rerunBefore = session.bigTradesArchive(0.1, settings, { fromMs: 1700000000_000, cutoffMs: 1700000100_000 });

  assert.equal(before.clusters.length, 1);
  assert.equal(after.clusters.length, 2);
  assert.deepEqual(before.clusters.map(c => c.id), rerunBefore.clusters.map(c => c.id));
});

test("evaluateBigOrdersCoverage reports covered, partial, no_matching_trades, no_trade_history, and loading", () => {
  const baseCov = { provider: "gateio" as const, symbol: "BTC_USDT", supported: true, granularity: "individual" as const, loading: false, earliestMs: 1000, latestMs: 10000, fetchedRanges: [], tradeCount: 50, error: null, capped: false };
  assert.equal(evaluateBigOrdersCoverage({ provider: "gateio", visibleFrom: 1000, visibleTo: 10000, coverage: { ...baseCov, loading: true }, matchedCount: 0, tradeCount: 0, resolvedThreshold: 25_000 }).state, "loading");
  assert.equal(evaluateBigOrdersCoverage({ provider: "gateio", visibleFrom: 1000, visibleTo: 10000, coverage: baseCov, matchedCount: 3, tradeCount: 50, resolvedThreshold: 25_000 }).state, "covered");
  assert.equal(evaluateBigOrdersCoverage({ provider: "gateio", visibleFrom: 0, visibleTo: 500_000, coverage: baseCov, matchedCount: 3, tradeCount: 50, resolvedThreshold: 25_000 }).state, "partial");
  assert.equal(evaluateBigOrdersCoverage({ provider: "gateio", visibleFrom: 1000, visibleTo: 10000, coverage: baseCov, matchedCount: 0, tradeCount: 50, resolvedThreshold: 25_000 }).state, "no_matching_trades");
  assert.equal(evaluateBigOrdersCoverage({ provider: "gateio", visibleFrom: 1000, visibleTo: 10000, coverage: null, matchedCount: 0, tradeCount: 0, resolvedThreshold: 25_000, isSnapshot: true }).state, "no_trade_history");
});
