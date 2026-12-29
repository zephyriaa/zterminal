import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateP95LogHistogram,
  LiquidityHeatmapPrimitive,
} from "../src/lib/chart/overlays/liquidity-heatmap-primitive";
import type { DepthEvent } from "../src/lib/market/types";

function makeFrames(count: number, startMs = 1_780_000_000_000): DepthEvent[] {
  return Array.from({ length: count }, (_, i) => ({
    type: "depth",
    provider: "gateio",
    exchange: "GATEIO",
    symbol: "BTC_USDT",
    environment: "live",
    timestamp: startMs + i * 60_000,
    sequence: i + 1,
    levels: [
      { side: "buy", price: 100_000 - 10, size: 1 + ((i * 7) % 50) * 0.5 },
      { side: "buy", price: 100_000 - 20, size: 2 + (i % 10) },
      { side: "sell", price: 100_000 + 10, size: 1.5 + ((i * 5) % 40) * 0.5 },
      { side: "sell", price: 100_000 + 20, size: 3 + (i % 12) },
    ],
  }));
}

function makeMockAttachment(visibleFromSec: number, visibleToSec: number, barSpacing = 8) {
  let timeCalls = 0;
  let priceCalls = 0;
  const chart = {
    timeScale: () => ({
      options: () => ({ barSpacing }),
      getVisibleRange: () => ({ from: visibleFromSec, to: visibleToSec }),
      timeToCoordinate: (t: number) => {
        timeCalls += 1;
        return t >= visibleFromSec && t <= visibleToSec ? (t - visibleFromSec) * 0.1 : null;
      },
    }),
    panes: () => [{ getHeight: () => 500 }],
  };
  const series = {
    priceToCoordinate: (p: number) => {
      priceCalls += 1;
      return 500 - (p - 99_900) * 2;
    },
  };
  const target = {
    useMediaCoordinateSpace: (fn: (args: { context: Record<string, unknown>; mediaSize: { width: number; height: number } }) => void) => {
      fn({
        context: {
          save() {},
          restore() {},
          beginPath() {},
          rect() {},
          clip() {},
          fillRect() {},
          strokeRect() {},
          measureText: (text: string) => ({ width: text.length * 6 }),
          fillText() {},
          globalAlpha: 1,
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          font: "",
          textAlign: "left",
          textBaseline: "middle",
        },
        mediaSize: { width: 1200, height: 500 },
      });
    },
  };
  return {
    param: { chart, series, requestUpdate() {} } as any,
    target: target as any,
    counts: () => ({ timeCalls, priceCalls }),
    resetCounts: () => {
      timeCalls = 0;
      priceCalls = 0;
    },
  };
}

test("estimateP95LogHistogram stays within 5% of exact p95 across depth distributions", () => {
  const frames = makeFrames(500);
  const exactSizes = frames
    .flatMap(f => f.levels.map(l => l.size))
    .sort((a, b) => a - b);
  const exactP95 = exactSizes[Math.floor((exactSizes.length - 1) * 0.95)];
  const approxP95 = estimateP95LogHistogram(frames);
  const relError = Math.abs(approxP95 - exactP95) / exactP95;
  assert.ok(relError <= 0.05, `expected <= 5% error, got ${(relError * 100).toFixed(2)}% (approx=${approxP95}, exact=${exactP95})`);
});

test("repeated draw() calls on unchanged viewport project coordinates only once", () => {
  const frames = makeFrames(120);
  const startSec = Math.floor(frames[0].timestamp / 1000);
  const endSec = Math.floor(frames[119].timestamp / 1000);
  const mock = makeMockAttachment(startSec, endSec);

  const primitive = new LiquidityHeatmapPrimitive();
  primitive.attached(mock.param);
  primitive.setFrames(frames, true, "1m");
  mock.resetCounts();

  for (let i = 0; i < 50; i++) {
    primitive.draw(mock.target);
  }
  const { timeCalls } = mock.counts();
  assert.ok(
    timeCalls <= frames.length,
    `50 draw() calls on identical viewport must not re-project every time (timeCalls=${timeCalls}, frames=${frames.length})`,
  );
});

test("visible-range culling projects only visible frames out of 2,000 retained frames", () => {
  const frames = makeFrames(2_000);
  const visibleStartSec = Math.floor(frames[1000].timestamp / 1000);
  const visibleEndSec = Math.floor(frames[1039].timestamp / 1000);
  const mock = makeMockAttachment(visibleStartSec, visibleEndSec);

  const primitive = new LiquidityHeatmapPrimitive();
  primitive.attached(mock.param);
  mock.resetCounts();
  primitive.setFrames(frames, true, "1m");
  primitive.draw(mock.target);

  const { timeCalls } = mock.counts();
  assert.ok(
    timeCalls > 0 && timeCalls <= 45,
    `expected <= 45 projected frames for 40-bar visible window, got ${timeCalls}`,
  );
});

test("price-scale (Y-axis) change invalidates cached heatmap projection even when time range is unchanged", () => {
  const frames = makeFrames(60);
  const startSec = Math.floor(frames[0].timestamp / 1000);
  const endSec = Math.floor(frames[59].timestamp / 1000);
  let yOffset = 0;
  let timeCalls = 0;
  const chart = {
    timeScale: () => ({
      options: () => ({ barSpacing: 8 }),
      getVisibleRange: () => ({ from: startSec, to: endSec }),
      timeToCoordinate: (t: number) => {
        timeCalls += 1;
        return t >= startSec && t <= endSec ? (t - startSec) * 0.1 : null;
      },
    }),
    panes: () => [{ getHeight: () => 500 }],
  };
  const series = {
    priceToCoordinate: (p: number) => 500 - (p - 99_900) * 2 + yOffset,
    coordinateToPrice: (y: number) => 99_900 + (500 - (y - yOffset)) / 2,
  };
  const target = {
    useMediaCoordinateSpace: (fn: (args: { context: Record<string, unknown>; mediaSize: { width: number; height: number } }) => void) => {
      fn({
        context: {
          save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
          fillRect() {}, strokeRect() {}, measureText: (text: string) => ({ width: text.length * 6 }),
          fillText() {}, globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "middle",
        },
        mediaSize: { width: 1200, height: 500 },
      });
    },
  };

  const primitive = new LiquidityHeatmapPrimitive();
  primitive.attached({ chart, series, requestUpdate() {} } as any);
  primitive.setFrames(frames, true, "1m");
  primitive.draw(target as any);
  const callsAfterFirst = timeCalls;
  assert.ok(callsAfterFirst > 0);

  // Same viewport X and Y -> cache hit
  primitive.draw(target as any);
  assert.equal(timeCalls, callsAfterFirst);

  // Shift price scale vertically -> must re-project
  yOffset = 40;
  primitive.draw(target as any);
  assert.ok(timeCalls > callsAfterFirst, "vertical price-scale change must invalidate heatmap cache");
});
