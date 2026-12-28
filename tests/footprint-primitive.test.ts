import assert from "node:assert/strict";
import test from "node:test";
import { computeFootprintCandles, FootprintPrimitive } from "../src/lib/chart/overlays/footprint-primitive";
import { DEFAULT_FOOTPRINT_SETTINGS } from "../src/lib/chart/overlays/contracts";
import type { TradeEvent } from "../src/lib/market/types";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";

const t = (seq: number, ts: number, price: number, qty: number, side: "buy" | "sell"): TradeEvent => ({
  type: "trade", provider: "binance", environment: "live", symbol: "BTCUSDT", exchange: "BINANCE",
  sequence: seq, timestamp: ts, price, quantity: qty, side,
});

test("computeFootprintCandles buckets bars, flags 3:1 diagonal imbalances, and finds POC", () => {
  const trades = [
    t(1, 1_000, 100, 2, "sell"),
    t(2, 2_000, 101, 9, "buy"),
    t(3, 3_000, 102, 1, "buy"),
    t(4, 61_000, 100, 4, "sell"),
  ];
  const candles = computeFootprintCandles(trades, 60_000, 1, 3);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].pocPrice, 101);
  assert.equal(candles[0].delta, 8);
  assert.equal(candles[0].levels[1].buyImbalance, true);
  assert.equal(candles[0].levels[1].sellImbalance, false);
});

test("FootprintPrimitive switches cleanly between zoomed-out POC and detailed bid×ask text LOD", () => {
  const prim = new FootprintPrimitive();
  let barSpacing = 12;
  const textCalls: string[] = [];
  prim.attached({
    chart: { timeScale: () => ({ timeToCoordinate: () => 80, options: () => ({ barSpacing }) }) },
    series: { priceToCoordinate: (p: number) => 300 - p },
    requestUpdate() {},
  } as unknown as SeriesAttachedParameter<Time>);
  const candles = computeFootprintCandles([t(1, 0, 100, 5, "buy"), t(2, 1000, 101, 2, "sell")], 60_000, 1, 3);
  prim.setCandles(candles, DEFAULT_FOOTPRINT_SETTINGS, "1m");
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, strokeRect() {}, fillRect() {},
    fillText(s: string) { textCalls.push(s); },
  };
  const target = { useMediaCoordinateSpace: (fn: (s: unknown) => void) => fn({ context: ctx, mediaSize: { width: 400, height: 300 } }) } as never;

  prim.draw(target);
  const compactCount = textCalls.length;
  assert.equal(compactCount, 1); // Only delta strip when zoomed out

  textCalls.length = 0;
  barSpacing = 48;
  prim.draw(target);
  assert.ok(textCalls.length > compactCount); // Detailed bid×ask numbers + delta strip
});
