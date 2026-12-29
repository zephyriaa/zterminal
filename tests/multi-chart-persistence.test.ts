import assert from "node:assert/strict";
import test from "node:test";
import { newWorkspace, workspaceSnapshotSchema } from "../src/lib/workspaces/model";
import { restoreWorkspaceRuntime, workspaceRuntime } from "../src/lib/workspaces/runtime";
import { useMultiChart } from "../src/stores/multi-chart";

function installMemoryIndexedDb() {
  const records = new Map<string, unknown>();
  const makeRequest = (getValue: () => unknown) => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    queueMicrotask(() => {
      try {
        req.result = getValue();
        (req.onsuccess as (() => void) | null)?.();
      } catch (err) {
        req.error = err;
        (req.onerror as (() => void) | null)?.();
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    transaction: () => {
      const tx: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null, error: null };
      const store = {
        get: (key: string) => makeRequest(() => structuredClone(records.get(key))),
        put: (value: { snapshot: { id: string } }) =>
          makeRequest(() => {
            records.set(value.snapshot.id, structuredClone(value));
            queueMicrotask(() => (tx.oncomplete as (() => void) | null)?.());
            return value.snapshot.id;
          }),
        getAll: () => makeRequest(() => Array.from(records.values(), v => structuredClone(v))),
      };
      tx.objectStore = () => store;
      return tx;
    },
  };
  const prevIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => makeRequest(() => db),
  };
  if (typeof globalThis.window === "undefined") {
    (globalThis as { window?: unknown }).window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
    };
  }
  if (typeof globalThis.document === "undefined") {
    (globalThis as { document?: unknown }).document = {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
    };
  }
  return {
    records,
    restore() {
      (globalThis as { indexedDB?: unknown }).indexedDB = prevIdb;
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { document?: unknown }).document = prevDocument;
    },
  };
}

test("workspaceSnapshotSchema preserves syncTimeframe and pane linkGroup values", () => {
  const base = newWorkspace("Linked BTC", "chart", "gateio", "BTCUSDT", "15m");
  const parsed = workspaceSnapshotSchema.parse({
    ...base,
    multiChart: {
      layout: "4",
      activePaneIndex: 2,
      syncCrosshairs: false,
      syncSymbol: true,
      syncTimeframe: true,
      panes: [
        { id: "pane-0", symbol: "BTCUSDT", timeframe: "5m", chartType: "candles", linkGroup: "blue" },
        { id: "pane-1", symbol: "ETHUSDT", timeframe: "15m", chartType: "bars", linkGroup: "emerald" },
        { id: "pane-2", symbol: "SOLUSDT", timeframe: "1h", chartType: "line", linkGroup: "amber" },
        { id: "pane-3", symbol: "BTCUSDT", timeframe: "4h", chartType: "area", linkGroup: "none" },
      ],
    },
  });

  assert.equal(parsed.multiChart.syncTimeframe, true);
  assert.deepEqual(
    parsed.multiChart.panes.map(p => p.linkGroup),
    ["blue", "emerald", "amber", "none"],
  );
});

test("legacy v3 snapshots without syncTimeframe or linkGroup parse with safe defaults", () => {
  const base = newWorkspace("Legacy v3", "chart", "gateio", "BTCUSDT", "5m");
  const legacyRaw = structuredClone(base) as unknown as Record<string, unknown>;
  const legacyMulti = legacyRaw.multiChart as Record<string, unknown>;
  delete legacyMulti.syncTimeframe;
  legacyMulti.panes = (legacyMulti.panes as Array<Record<string, unknown>>).map(pane => {
    const copy = { ...pane };
    delete copy.linkGroup;
    return copy;
  });

  const parsed = workspaceSnapshotSchema.parse(legacyRaw);
  assert.equal(parsed.multiChart.syncTimeframe, false);
  assert.deepEqual(
    parsed.multiChart.panes.map(p => p.linkGroup),
    ["none", "none", "none", "none"],
  );
});

test("restoreWorkspaceRuntime and capture round-trip linkGroup and syncTimeframe with zero warnings", async () => {
  const env = installMemoryIndexedDb();
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const snapshot = workspaceSnapshotSchema.parse({
      ...newWorkspace("Roundtrip Linked", "chart", "gateio", "BTCUSDT", "5m"),
      multiChart: {
        layout: "4",
        activePaneIndex: 1,
        syncCrosshairs: false,
        syncSymbol: true,
        syncTimeframe: true,
        panes: [
          { id: "pane-0", symbol: "BTCUSDT", timeframe: "5m", chartType: "candles", linkGroup: "blue" },
          { id: "pane-1", symbol: "ETHUSDT", timeframe: "15m", chartType: "candles", linkGroup: "emerald" },
          { id: "pane-2", symbol: "SOLUSDT", timeframe: "1h", chartType: "candles", linkGroup: "amber" },
          { id: "pane-3", symbol: "BTCUSDT", timeframe: "4h", chartType: "candles", linkGroup: "none" },
        ],
      },
    });
    const record = {
      snapshot,
      updatedAt: Date.now(),
      lastOpenedAt: Date.now(),
      ownerId: null,
      cloudRevision: null,
      dirty: false,
    };
    env.records.set(snapshot.id, structuredClone(record));

    await restoreWorkspaceRuntime(record);

    const restored = useMultiChart.getState();
    assert.equal(restored.layout, "4");
    assert.equal(restored.activePaneIndex, 1);
    assert.equal(restored.syncCrosshairs, false);
    assert.equal(restored.syncSymbol, true);
    assert.equal(restored.syncTimeframe, true);
    assert.deepEqual(
      restored.panes.map(p => p.linkGroup),
      ["blue", "emerald", "amber", "none"],
    );

    const rt = workspaceRuntime(record, () => true, () => {});
    useMultiChart.getState().setPaneLinkGroup(3, "violet");
    await rt.flush();
    rt.pause();

    const saved = env.records.get(snapshot.id) as typeof record;
    assert.equal(saved.snapshot.multiChart.syncTimeframe, true);
    assert.deepEqual(
      saved.snapshot.multiChart.panes.map(p => p.linkGroup),
      ["blue", "emerald", "amber", "violet"],
    );
    assert.deepEqual(
      warnings.filter(w => /zustand|migrate|persist/i.test(w)),
      [],
    );
  } finally {
    console.warn = origWarn;
    env.restore();
  }
});
