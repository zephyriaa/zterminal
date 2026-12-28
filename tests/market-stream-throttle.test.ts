import assert from "node:assert/strict";
import test from "node:test";
import { ThrottledOrderBookBuffer, ThrottledValueBuffer } from "../src/lib/market/throttled-orderbook";

test("ThrottledValueBuffer batches 100 rapid updates into 1 flush at 50ms cadence", async () => {
  const flushed: number[] = [];
  const buffer = new ThrottledValueBuffer<number>(50, (value) => flushed.push(value));
  for (let i = 1; i <= 100; i++) buffer.push(i);
  assert.equal(flushed.length, 0);
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.deepEqual(flushed, [100]);

  // Cancelling via destroy discards pending update
  buffer.push(200);
  buffer.destroy();
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.deepEqual(flushed, [100]);
});

test("ThrottledOrderBookBuffer emits bounded snapshots at configured cadence and stops on destroy", async () => {
  const received: Array<{ bids: number; asks: number; seq: number }> = [];
  const bookBuffer = new ThrottledOrderBookBuffer(30, 5);
  const unsub = bookBuffer.subscribe(snap => {
    received.push({ bids: snap.bids.length, asks: snap.asks.length, seq: snap.sequence });
  });

  for (let seq = 1; seq <= 20; seq++) {
    bookBuffer.push({
      exchange: "binance",
      symbol: "BTCUSDT",
      sequence: seq,
      timestamp: Date.now(),
      bids: Array.from({ length: 12 }, (_, i) => [100 - i, 1]),
      asks: Array.from({ length: 12 }, (_, i) => [101 + i, 1]),
      health: "LIVE",
    });
  }

  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(received.length >= 1, true);
  assert.equal(received.at(-1)?.seq, 20);
  assert.equal(received.at(-1)?.bids, 5);
  assert.equal(received.at(-1)?.asks, 5);

  unsub();
  bookBuffer.destroy();
});

test("ThrottledOrderBookBuffer rAF loop restarts cleanly when push() runs before subscribe()", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalPerf = Object.getOwnPropertyDescriptor(globalThis, "performance");
  const rafQueue = new Map<number, (time: number) => void>();
  let nextRafId = 1;
  let nowMs = 0;

  Object.defineProperty(globalThis, "performance", {
    configurable: true,
    writable: true,
    value: { now: () => nowMs },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      requestAnimationFrame: (cb: (time: number) => void) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafQueue.delete(id);
      },
    },
  });

  const flushRaf = (stepMs: number) => {
    nowMs += stepMs;
    const pending = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of pending) cb(nowMs);
  };

  try {
    const buffer = new ThrottledOrderBookBuffer(30, 5);
    const makeSnap = (sequence: number) => ({
      exchange: "binance" as const,
      symbol: "BTCUSDT",
      sequence,
      timestamp: 1_700_000_000_000 + sequence,
      bids: [[100, 1]] as [number, number][],
      asks: [[101, 1]] as [number, number][],
      health: "LIVE" as const,
    });

    // Push BEFORE any subscriber attaches; then let the first rAF fire with 0 listeners
    buffer.push(makeSnap(1));
    flushRaf(50);

    const sequences: number[] = [];
    const unsub = buffer.subscribe(snap => {
      sequences.push(snap.sequence);
    });
    buffer.push(makeSnap(2));
    flushRaf(50);

    assert.deepEqual(sequences, [1, 2]);
    unsub();
    buffer.destroy();
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalPerf) Object.defineProperty(globalThis, "performance", originalPerf);
    else Reflect.deleteProperty(globalThis, "performance");
  }
});
