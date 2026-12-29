import assert from "node:assert/strict";
import test from "node:test";
import { chartDocumentKey, PRIMARY_CHART_ID } from "../src/lib/chart/contracts";
import { createSmartBigTradesOverlay, sanitizeBigTradesSettings } from "../src/lib/chart/overlays/contracts";
import { workspaceChartDocuments } from "../src/lib/chart/workspace-snapshot";
import { workspaceSnapshotSchema } from "../src/lib/workspaces/model";
import { useChartDocuments } from "../src/stores/chart-documents";
import { useMultiChart } from "../src/stores/multi-chart";
import { useWorkspace } from "../src/stores/workspace";

test("Big Orders overlay and threshold survive snapshot serialization & reload even with auto-seeded document", () => {
  const workspaceId = "11111111-1111-4111-8111-111111111111";
  const instrument = { provider: "gateio" as const, exchange: "GATEIO" as const, product: "perpetual" as const, nativeSymbol: "BTC_USDT" };
  const docId = chartDocumentKey(workspaceId, PRIMARY_CHART_ID, instrument);

  useChartDocuments.setState({ documents: {}, workspaceOwners: {}, drawingHistory: {} });
  const big = createSmartBigTradesOverlay(25_000, false);
  big.settings = sanitizeBigTradesSettings({ ...big.settings, detectionMode: "burst_clusters", aggregationWindowMs: 750, priceGroupTicks: 2 });

  // Simulate early click before ensure() ran
  useChartDocuments.getState().setOverlay(docId, big, { workspaceId, chartId: PRIMARY_CHART_ID, instrument, timeframe: "5m" });
  const saved = useChartDocuments.getState().documents[docId];
  assert.ok(saved, "setOverlay with seed must create the document instead of no-oping");
  assert.equal(saved.overlays.length, 1);

  const snapshot = workspaceSnapshotSchema.parse({
    version: 3,
    revision: 1,
    id: workspaceId,
    name: "Overlay Persist Test",
    starter: "chart",
    marketProvider: "gateio",
    aggregated: true,
    symbol: "BTCUSDT",
    timeframe: "5m",
    timezone: "UTC",
    createdAt: Date.now(),
    view: "chart",
    sidebarCollapsed: true,
    layoutLocked: false,
    chartDocuments: workspaceChartDocuments([saved], workspaceId),
    dockLayout: null,
    multiChart: { layout: "1", activePaneIndex: 0, syncCrosshairs: true, syncSymbol: false, panes: [{ id: "pane-0", symbol: "BTCUSDT", timeframe: "5m", chartType: "candles" }] },
    studies: [],
    research: null,
  });

  // Simulate reload into fresh store state
  useChartDocuments.setState({ documents: {}, workspaceOwners: {}, drawingHistory: {} });
  useChartDocuments.getState().restoreDocuments(workspaceId, snapshot.chartDocuments ?? []);
  const restored = useChartDocuments.getState().documents[docId];
  assert.ok(restored);
  assert.equal(restored.overlays.length, 1);
  const restoredBig = sanitizeBigTradesSettings(restored.overlays[0].settings);
  assert.equal(restoredBig.minimumNotional, 25_000);
  assert.equal(restoredBig.autoThreshold, false);
  assert.equal(restoredBig.detectionMode, "burst_clusters");
  assert.equal(restoredBig.aggregationWindowMs, 750);
  assert.equal(restoredBig.priceGroupTicks, 2);
});

test("workspaceChartDocuments accepts hyperliquid provider and store persist versions define migrate handlers", () => {
  const workspaceId = "22222222-2222-4222-8222-222222222222";
  const docs = workspaceChartDocuments([{
    chartId: "primary",
    instrument: { provider: "hyperliquid", exchange: "HYPERLIQUID", product: "perpetual", nativeSymbol: "BTC" },
    timeframe: "5m",
  }], workspaceId);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].instrument.provider, "hyperliquid");

  assert.equal(useWorkspace.persist.getOptions().version, 6);
  assert.equal(useChartDocuments.persist.getOptions().version, 5);
  assert.equal(useMultiChart.persist.getOptions().version, 2);
  assert.equal(typeof useMultiChart.persist.getOptions().migrate, "function");
});
