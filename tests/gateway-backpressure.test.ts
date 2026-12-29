import assert from "node:assert/strict";
import test from "node:test";
import { ClientBackpressureTracker } from "../src/lib/market/gateway-backpressure";

test("delivers all events with zero drops when client queued bytes stay within budget", () => {
  const tracker = new ClientBackpressureTracker({ maxQueuedBytes: 4096, maxConsecutiveDrops: 3 });
  for (let i = 0; i < 20; i++) {
    const decision = tracker.evaluate("sock-1", "quote", 128, 512);
    assert.equal(decision.deliver, true);
    assert.equal(decision.disconnect, false);
    assert.equal(decision.notifyDegraded, false);
  }
  const summary = tracker.summary();
  assert.equal(summary.droppedEvents, 0);
  assert.equal(summary.disconnectedClients, 0);
  assert.equal(summary.maxQueuedBytes, 4096);
});

test("drops quote and depth events over budget, emits degradation once, and disconnects persistently slow clients", () => {
  const tracker = new ClientBackpressureTracker({ maxQueuedBytes: 1024, maxConsecutiveDrops: 3 });

  const d1 = tracker.evaluate("slow-1", "quote", 256, 2048);
  assert.equal(d1.deliver, false);
  assert.equal(d1.notifyDegraded, true);
  assert.equal(d1.disconnect, false);

  const d2 = tracker.evaluate("slow-1", "depth", 512, 2048);
  assert.equal(d2.deliver, false);
  assert.equal(d2.notifyDegraded, false);
  assert.equal(d2.disconnect, false);

  // Critical trades still get dropped once over budget and trip eviction threshold
  const d3 = tracker.evaluate("slow-1", "depth", 512, 2048);
  assert.equal(d3.deliver, false);
  assert.equal(d3.disconnect, true);

  tracker.recordDisconnect("slow-1");
  const summary = tracker.summary();
  assert.equal(summary.droppedEvents, 3);
  assert.equal(summary.disconnectedClients, 1);
});

test("recovers consecutive drop count when a client drains back under budget", () => {
  const tracker = new ClientBackpressureTracker({ maxQueuedBytes: 1024, maxConsecutiveDrops: 3 });
  assert.equal(tracker.evaluate("sock-2", "quote", 128, 2048).deliver, false);
  assert.equal(tracker.evaluate("sock-2", "quote", 128, 2048).deliver, false);
  // Client drained
  assert.equal(tracker.evaluate("sock-2", "quote", 128, 0).deliver, true);
  // Next burst does not immediately evict on first drop
  const next = tracker.evaluate("sock-2", "depth", 256, 2048);
  assert.equal(next.deliver, false);
  assert.equal(next.disconnect, false);
});
