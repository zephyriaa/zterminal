import assert from "node:assert/strict";
import test from "node:test";
import { resolveChartViewState } from "../src/lib/chart/render-state";
import { depthStateForTransport, describeFeedState } from "../src/lib/market/feed-state";
import {
  createSampleWorkspaceRecord,
  getSampleHealthAnalysis,
  getSampleResearchResult,
  SAMPLE_RESULT_ID,
  SAMPLE_WORKSPACE_ID,
} from "../src/lib/workspaces/sample-workspace";
import { workspaceSnapshotSchema } from "../src/lib/workspaces/model";
import { validateSavedLayout } from "../src/lib/workspace-dock-layout";

test("resolveChartViewState covers loading, no_data, render_error, degraded_live, and historical_ready", () => {
  assert.equal(
    resolveChartViewState({ loading: true, barsCount: 0, fetchError: null, renderError: null, isArchived: false, isReplay: false, dataStatus: "DISCONNECTED" }),
    "loading",
  );
  assert.equal(
    resolveChartViewState({ loading: false, barsCount: 0, fetchError: null, renderError: null, isArchived: false, isReplay: false, dataStatus: "DISCONNECTED" }),
    "no_data",
  );
  assert.equal(
    resolveChartViewState({ loading: false, barsCount: 200, fetchError: null, renderError: "blank canvas", isArchived: false, isReplay: false, dataStatus: "LIVE" }),
    "render_error",
  );
  assert.equal(
    resolveChartViewState({ loading: false, barsCount: 200, fetchError: null, renderError: null, isArchived: false, isReplay: false, dataStatus: "DEGRADED" }),
    "degraded_live",
  );
  assert.equal(
    resolveChartViewState({ loading: false, barsCount: 200, fetchError: null, renderError: null, isArchived: true, isReplay: false, dataStatus: "UNAVAILABLE" }),
    "historical_ready",
  );
  assert.equal(
    resolveChartViewState({ loading: false, barsCount: 200, fetchError: null, renderError: null, isArchived: false, isReplay: true, dataStatus: "DISCONNECTED" }),
    "historical_ready",
  );
});

test("describeFeedState and depthStateForTransport never show SYNCING when transport is down", () => {
  assert.equal(depthStateForTransport("degraded", "SYNCING"), "UNAVAILABLE");
  assert.equal(depthStateForTransport("disconnected", "SYNCING"), "DISCONNECTED");
  assert.equal(depthStateForTransport("reconnecting", "SYNCING"), "RESYNCING");
  assert.equal(depthStateForTransport("connected", "LIVE"), "LIVE");
  assert.equal(depthStateForTransport("degraded", "GAP_DETECTED"), "GAP_DETECTED");

  const degraded = describeFeedState({ state: "degraded", dataStatus: "DEGRADED", hasHistoricalBars: true });
  assert.equal(degraded.code, "DEGRADED");
  assert.equal(degraded.retrying, true);
  assert.equal(degraded.historicalNote, "Historical bars remain available");

  const offline = describeFeedState({ state: "disconnected", dataStatus: "DISCONNECTED", hasHistoricalBars: false });
  assert.equal(offline.code, "DISCONNECTED");
  assert.equal(offline.historicalNote, null);
  assert.equal(describeFeedState({ isArchived: true }).code, "ARCHIVED");
});

test("sample workspace record is schema-valid, layout-valid, and carries immutable sample result & health analysis", () => {
  const record = createSampleWorkspaceRecord();
  assert.equal(record.snapshot.id, SAMPLE_WORKSPACE_ID);
  assert.doesNotThrow(() => workspaceSnapshotSchema.parse(record.snapshot));
  assert.ok(record.snapshot.dockLayout);
  assert.doesNotThrow(() => validateSavedLayout(record.snapshot.dockLayout));
  assert.ok(Object.keys(record.importedDrafts ?? {}).length >= 1);

  const sample = getSampleResearchResult();
  assert.equal(sample.id, SAMPLE_RESULT_ID);
  assert.equal(sample.dataset.bars.length, 128);
  assert.ok(sample.trades.length >= 2);
  assert.ok(sample.sourceHash.length > 0 && sample.dataset.hash.length > 0 && sample.resultHash.length > 0);
  assert.ok(sample.monteCarlo && sample.monteCarlo.simulations === 500);

  const health = getSampleHealthAnalysis();
  assert.equal(health.parentHash, sample.resultHash);
  assert.equal(health.payload.risk, "Insufficient evidence");
});
