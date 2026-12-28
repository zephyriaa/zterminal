import assert from "node:assert/strict";
import test from "node:test";
import { LiquidityHeatmapPrimitive } from "../src/lib/chart/overlays/liquidity-heatmap-primitive";
import type { DepthEvent } from "../src/lib/market/types";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";

test("LiquidityHeatmapPrimitive renders p95 intensity cells, wall tags, and clears cleanly", () => {
  const prim = new LiquidityHeatmapPrimitive();
  const rects: number[][] = [];
  const texts: string[] = [];
  prim.attached({
    chart: { timeScale: () => ({ timeToCoordinate: () => 100, options: () => ({ barSpacing: 10 }) }) },
    series: { priceToCoordinate: (p: number) => 500 - p },
    requestUpdate() {},
  } as unknown as SeriesAttachedParameter<Time>);
  const frames: DepthEvent[] = [{
    type: "depth", provider: "binance", environment: "live", symbol: "BTCUSDT", exchange: "BINANCE",
    timestamp: 60_000, sequence: 1,
    levels: [
      { price: 100, size: 10, side: "buy" },
      { price: 99, size: 50, side: "buy" },
      { price: 101, size: 40, side: "sell" },
    ],
  }];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, strokeRect() {},
    fillRect(...args: number[]) { rects.push(args); },
    fillText(s: string) { texts.push(s); },
    measureText: (s: string) => ({ width: s.length * 6 }),
  };
  const target = { useMediaCoordinateSpace: (fn: (s: unknown) => void) => fn({ context: ctx, mediaSize: { width: 400, height: 300 } }) } as never;
  prim.setFrames(frames, true, "1m");
  prim.draw(target);
  assert.ok(rects.length >= 3);
  assert.ok(texts.some(t => t.includes("BID WALL")));
  assert.ok(texts.some(t => t.includes("ASK WALL")));

  rects.length = 0; texts.length = 0;
  prim.setFrames(frames, false, "1m");
  prim.draw(target);
  assert.equal(rects.length, 0);
  assert.equal(texts.length, 0);
});
