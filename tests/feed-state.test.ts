import assert from "node:assert/strict";
import test from "node:test";
import { describeChannelStatuses, describeFeedState } from "../src/lib/market/feed-state";

test("describeFeedState treats state=LIVE and state=connected as Live, never Disconnected", () => {
  const fromUppercase = describeFeedState({ state: "LIVE", dataStatus: "LIVE", hasHistoricalBars: true });
  assert.equal(fromUppercase.code, "LIVE");
  assert.equal(fromUppercase.label, "Live");
  assert.equal(fromUppercase.tone, "pos");

  const fromConnected = describeFeedState({ state: "connected", dataStatus: "LIVE", hasHistoricalBars: true });
  assert.equal(fromConnected.code, "LIVE");
});

test("describeFeedState preserves historical note on degraded or disconnected live streams", () => {
  const degraded = describeFeedState({ state: "degraded", dataStatus: "DEGRADED", hasHistoricalBars: true, reason: "WS timeout" });
  assert.equal(degraded.code, "DEGRADED");
  assert.equal(degraded.retrying, true);
  assert.match(degraded.historicalNote ?? "", /Historical bars/);

  const archived = describeFeedState({ state: "disconnected", dataStatus: "DISCONNECTED", isArchived: true });
  assert.equal(archived.code, "ARCHIVED");
  assert.equal(archived.retrying, false);
});

test("describeChannelStatuses separates Candles, Trades, and Depth readiness and surfaces connector error", () => {
  const channels = describeChannelStatuses({
    candles: { status: "HISTORICAL", venueScope: "4-venue candles", barCount: 600 },
    trades: { status: "LIVE", streamState: "connected", venue: "Gate.io", granularity: "Individual prints", tradeCount: 250 },
    depth: { status: "DISCONNECTED", venue: "Gate.io", enabled: false },
  });
  assert.equal(channels.candles.code, "HISTORICAL");
  assert.equal(channels.candles.venue, "4-venue candles");
  assert.equal(channels.trades.code, "LIVE");
  assert.equal(channels.trades.venue, "Gate.io");
  assert.equal(channels.depth.code, "OFF");
  assert.equal(channels.connectorError, null);

  const failed = describeChannelStatuses({
    candles: { status: "STALE", venueScope: "Gate.io candles", barCount: 100 },
    trades: { status: "UNAVAILABLE", streamState: "unavailable", venue: "Gate.io", reason: "Connection refused" },
    depth: { status: "UNAVAILABLE", venue: "Gate.io", enabled: true, reason: "Connection refused" },
    connectorError: "Connection refused",
  });
  assert.equal(failed.candles.code, "STALE");
  assert.equal(failed.trades.code, "UNAVAILABLE");
  assert.equal(failed.depth.code, "UNAVAILABLE");
  assert.equal(failed.connectorError, "Connection refused");
});
