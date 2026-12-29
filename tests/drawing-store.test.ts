import test from "node:test";
import assert from "node:assert/strict";
import { useChartDocuments } from "../src/stores/chart-documents";

const instrument = { provider: "binance" as const, exchange: "BINANCE" as const, product: "perpetual" as const, nativeSymbol: "BTCUSDT" };

test("drawing store creates, edits, duplicates, locks, and deletes within one document", () => {
  useChartDocuments.setState({ documents: {} });
  const documentId = useChartDocuments.getState().ensure({ instrument, timeframe: "5m" });
  const drawingId = useChartDocuments.getState().createDrawing(documentId, "trend-line", [{ time: 1_000, price: 10 }, { time: 2_000, price: 20 }]);
  assert.ok(drawingId);
  useChartDocuments.getState().updateDrawing(documentId, drawingId, { style: { color: "#ffffff" }, visibility: { timeframes: ["5m"] } });
  assert.equal(useChartDocuments.getState().documents[documentId].drawings[0].style.color, "#ffffff");
  const duplicateId = useChartDocuments.getState().duplicateDrawing(documentId, drawingId);
  assert.ok(duplicateId);
  assert.deepEqual(useChartDocuments.getState().documents[documentId].drawings[1].visibility, { timeframes: ["5m"] });
  useChartDocuments.getState().updateDrawing(documentId, drawingId, { locked: true });
  useChartDocuments.getState().updateDrawing(documentId, drawingId, { anchors: [{ time: 9_000, price: 90 }, { time: 10_000, price: 100 }] });
  useChartDocuments.getState().deleteDrawing(documentId, drawingId);
  assert.equal(useChartDocuments.getState().documents[documentId].drawings[0].anchors[0].time, 1_000);
  assert.equal(useChartDocuments.getState().documents[documentId].drawings.length, 2);
  useChartDocuments.getState().updateDrawing(documentId, drawingId, { locked: false });
  useChartDocuments.getState().deleteDrawing(documentId, drawingId);
  assert.deepEqual(useChartDocuments.getState().documents[documentId].drawings.map(item => item.id), [duplicateId]);
});

test("createDrawing with seed auto-initializes missing document without merging other identities", () => {
  useChartDocuments.setState({ documents: {}, drawingHistory: {} });
  const seed = {
    workspaceId: "draw-seed-ws",
    chartId: "primary-chart",
    instrument: { provider: "gateio" as const, exchange: "GATEIO" as const, product: "perpetual" as const, nativeSymbol: "BTC_USDT" },
    timeframe: "5m" as const,
  };
  const targetId = "draw-seed-ws::primary-chart::gateio::GATEIO::perpetual::BTC_USDT";
  const created = useChartDocuments.getState().createDrawing(
    targetId,
    "trend-line",
    [{ time: 1_000, price: 100 }, { time: 2_000, price: 110 }],
    undefined,
    seed,
  );
  assert.ok(created, "createDrawing with seed must initialize document and persist drawing");
  assert.equal(useChartDocuments.getState().documents[targetId]?.drawings.length, 1);

  const rejected = useChartDocuments.getState().createDrawing(
    targetId,
    "trend-line",
    [{ time: 1_000, price: 100 }],
    undefined,
    seed,
  );
  assert.equal(rejected, null);
  assert.equal(useChartDocuments.getState().documents[targetId]?.drawings.length, 1);
});

test("createDrawing with invalid anchors or mismatched seed id never leaves an orphan document", () => {
  useChartDocuments.setState({ documents: {}, drawingHistory: {} });
  const seed = {
    workspaceId: "atomic-seed-ws",
    chartId: "primary-chart",
    instrument: { provider: "gateio" as const, exchange: "GATEIO" as const, product: "perpetual" as const, nativeSymbol: "BTC_USDT" },
    timeframe: "5m" as const,
  };
  const validId = "atomic-seed-ws::primary-chart::gateio::GATEIO::perpetual::BTC_USDT";
  const badAnchors = useChartDocuments.getState().createDrawing(validId, "trend-line", [{ time: 1_000, price: 100 }], undefined, seed);
  assert.equal(badAnchors, null);
  assert.equal(useChartDocuments.getState().documents[validId], undefined, "invalid anchor count must not create orphan document");

  const mismatched = useChartDocuments.getState().createDrawing(
    "atomic-seed-ws::primary-chart::gateio::BINANCE::perpetual::BTCUSDT",
    "horizontal-line",
    [{ time: 1_000, price: 100 }],
    undefined,
    seed,
  );
  assert.equal(mismatched, null);
  assert.equal(Object.keys(useChartDocuments.getState().documents).length, 0, "mismatched seed key must not be inserted");
});
