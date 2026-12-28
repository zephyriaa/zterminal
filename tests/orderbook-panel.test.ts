import assert from "node:assert/strict";
import test from "node:test";
import { buildOrderbookLadder } from "../src/components/terminal/docking/orderbook-panel";
import type { DepthLevel } from "../src/lib/market/types";

test("buildOrderbookLadder computes cumulative depth, spread, mid-price, and percentage depth widths", () => {
  const levels: DepthLevel[] = [
    { side: "buy", price: 100.0, size: 2 },
    { side: "buy", price: 99.5, size: 3 },
    { side: "buy", price: 99.0, size: 5 },
    { side: "sell", price: 100.5, size: 1 },
    { side: "sell", price: 101.0, size: 4 },
    { side: "sell", price: 101.5, size: 3 },
  ];

  const ladder = buildOrderbookLadder(levels, 12);
  assert.equal(ladder.bestBid, 100.0);
  assert.equal(ladder.bestAsk, 100.5);
  assert.equal(ladder.spread, 0.5);
  assert.equal(ladder.mid, 100.25);
  assert.ok(ladder.spreadBps !== null && Math.abs(ladder.spreadBps - (0.5 / 100.25) * 10_000) < 1e-6);

  // Bids descending from bestBid with cumulative size increasing downward
  assert.deepEqual(ladder.bids.map(r => r.price), [100.0, 99.5, 99.0]);
  assert.deepEqual(ladder.bids.map(r => r.cumSize), [2, 5, 10]);

  // Asks displayed high->low above spread, but cumulative sum accumulates from bestAsk upward!
  assert.deepEqual(ladder.asks.map(r => r.price), [101.5, 101.0, 100.5]);
  assert.deepEqual(ladder.asks.map(r => r.cumSize), [8, 5, 1]);

  assert.equal(ladder.maxCumSize, 10);
  assert.equal(ladder.bids[2].depthPct, 100);
  assert.equal(ladder.asks[0].depthPct, 80);
});

test("orderbook-panel markup includes spread anchor and clickable price stage buttons", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/terminal/docking/orderbook-panel.tsx"),
    "utf-8",
  );
  assert.ok(source.includes("zterminal:stage-price"), "OrderbookPanel must dispatch zterminal:stage-price on price click");
  assert.ok(source.includes('aria-live="polite"'), "OrderbookPanel must announce copied/staged price feedback");
  assert.ok(source.includes("zt-ob-spread"), "OrderbookPanel must render spread / mid anchor row");
});

test("buildOrderbookLadder normalizes float64 cumulative overflow and aggregates duplicate same-side price levels", () => {
  const overflowLadder = buildOrderbookLadder([
    { side: "buy", price: 100, size: 1e308 },
    { side: "buy", price: 99, size: 1e308 },
    { side: "sell", price: 101, size: 1e15 },
  ]);
  for (const row of [...overflowLadder.asks, ...overflowLadder.bids]) {
    assert.ok(Number.isFinite(row.depthPct), `depthPct must be finite, got ${row.depthPct}`);
    assert.ok(row.depthPct >= 0 && row.depthPct <= 100, `depthPct must be in [0, 100], got ${row.depthPct}`);
  }
  assert.equal(overflowLadder.bids[1].depthPct, 100);

  const dupLadder = buildOrderbookLadder([
    { side: "buy", price: 100, size: 2 },
    { side: "buy", price: 100, size: 3 },
    { side: "buy", price: 99, size: 4 },
    { side: "sell", price: 101, size: 1 },
    { side: "sell", price: 101, size: 2 },
  ]);
  assert.equal(dupLadder.bids.length, 2);
  assert.equal(dupLadder.bids[0].size, 5);
  assert.equal(dupLadder.bids[0].cumSize, 5);
  assert.equal(dupLadder.bids[1].cumSize, 9);
  assert.equal(dupLadder.asks.length, 1);
  assert.equal(dupLadder.asks[0].size, 3);
  assert.equal(dupLadder.asks[0].cumSize, 3);
});
