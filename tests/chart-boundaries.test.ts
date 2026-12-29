import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { useMultiChart } from "../src/stores/multi-chart";
import { TIMEFRAME_SECONDS } from "../src/lib/market/types";
import { buildSeriesRenderMeta, classifySeriesDelta, getPendingIndicatorCatchupSlices } from "../src/lib/chart/streaming-delta";
import { evaluateIndicator, evaluateIndicatorTail, evaluateIndicatorsAsync } from "../src/lib/chart/indicators/evaluators";

// Execute the affected real callbacks with renderer/DOM spies; this is not a browser mount.
const source = readFileSync(new URL("../src/components/terminal/terminal-chart.tsx", import.meta.url), "utf8");
const tree = ts.createSourceFile("terminal-chart.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(identifier: string, effect = false): string {
  let found: ts.Node | undefined;
  function visit(node: ts.Node) {
    if (effect && ts.isCallExpression(node) && node.expression.getText(tree) === "useEffect" && node.arguments[0]?.getText(tree).includes(identifier)) found = node.arguments[0];
    if (!effect && ts.isVariableDeclaration(node) && node.name.getText(tree) === identifier) found = node.initializer;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.ok(found, identifier);
  return ts.transpileModule(`(${found.getText(tree)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

test("only focused chart captures, using current rendered market identity", () => {
  let captures = 0;
  const watermarks: string[][] = [], downloads: string[] = [];
  const state = { active: false, ready: true, symbol: "ETH_USDT", timeframe: "4h", provider: "gateio", status: "cached" };
  const handler = vm.runInNewContext(callback("onCapture"), {
    captureRef: { current: state }, symbol: "BTCUSDT", timeframe: "1m",
    chartRef: { current: { takeScreenshot: () => { captures++; return {}; } } },
    applyZTerminalWatermark: (_canvas: unknown, symbol: string, timeframe: string) => { watermarks.push([symbol, timeframe]); return { toDataURL: () => "data:image/png,fixture" }; },
    document: { createElement: () => ({ set download(value: string) { downloads.push(value); }, click() {} }), body: { appendChild() {}, removeChild() {} } }, Date,
    isTauriRuntime: () => false,
  });
  const event = { detail: { mode: "download", symbol: "BTCUSDT", timeframe: "1m", filename: "wrong-primary.png" } };
  handler(event);
  assert.equal(captures, 0);
  state.active = true; handler(event);
  assert.equal(captures, 1);
  assert.match(watermarks[0][0], /ETH_USDT/);
  assert.match(watermarks[0][0], /gateio/);
  assert.equal(watermarks[0][1], "4h");
  assert.match(downloads[0], /ETH_USDT-4h/);
});

test("empty history clears old rendered price, volume and studies", () => {
  const cleared: string[] = [];
  vm.runInNewContext(callback("const timeData", true), {
    chartRef: { current: {} }, seriesRef: { current: { setData: (data: unknown[]) => { assert.equal(data.length, 0); cleared.push("price"); } } },
    volumeSeriesRef: { current: { setData: () => cleared.push("volume") } }, indicatorSeriesRef: { current: new Map([["old", { setData: () => cleared.push("study") }]]) },
    seriesMetaRef: { current: null }, indicatorEpochRef: { current: 0 },
    pendingIndicatorResetRef: { current: null }, latestBarsRef: { current: [] }, unmountedRef: { current: false },
    availableBars: [], setStudyWarnings() {},
  })();
  assert.deepEqual(cleared.sort(), ["price", "study", "volume"]);
});

test("empty-history cleanup preserves an already empty warning state without another render", () => {
  const previous: string[] = [];
  let next: unknown;
  vm.runInNewContext(callback("const timeData", true), {
    chartRef: { current: {} }, seriesRef: { current: { setData() {} } }, volumeSeriesRef: { current: null }, indicatorSeriesRef: { current: new Map() }, availableBars: [],
    seriesMetaRef: { current: null }, indicatorEpochRef: { current: 0 },
    pendingIndicatorResetRef: { current: null }, latestBarsRef: { current: [] }, unmountedRef: { current: false },
    setStudyWarnings: (update: string[] | ((current: string[]) => string[])) => { next = typeof update === "function" ? update(previous) : update; },
  })();
  assert.equal(next, previous);
});

test("candle replay uses bounded trade archive cutoff and does not display live mark price", () => {
  let marked = false;
  let capturedCutoff: number | undefined;
  const mockClusters = [{ id: "archived-1" }];
  vm.runInNewContext(callback("primitive.setClusters", true), {
    activeBigTradesSettings: { minimumNotional: 25_000 },
    bigOrdersEval: { clusters: mockClusters },
    timeframe: "5m",
    bigTradesPrimitiveRef: { current: { setClusters: (clusters: unknown[]) => assert.equal(clusters.length, 1) } },
  })();
  vm.runInNewContext(callback("bigOrdersEval", false), {
    activeBigTradesSettings: { minimumNotional: 25_000 },
    snapshot: undefined,
    observations: {
      bigTradesArchive: (_tick: number, _settings: unknown, opts: { cutoffMs?: number }) => {
        capturedCutoff = opts.cutoffMs;
        return { clusters: mockClusters, resolvedThreshold: 25_000, inputTradeCount: 1 };
      },
      getCombinedTrades: () => [],
    },
    observation: undefined,
    contract: { tickSize: 0.1, symbol: "BTC_USDT" },
    provider: "gateio",
    availableBars: [{ t: 1_000_000 }],
    timeframe: "5m",
    effectiveReplayIndex: 0,
    tradeCoverage: null,
    evaluateBigOrdersCoverage: () => ({ state: "covered" }),
    intervalMs: () => 300_000,
    useMemo: (fn: () => unknown) => fn(),
  });
  vm.runInNewContext(callback("title: \"MARK\"", true), {
    seriesRef: { current: { createPriceLine: () => { marked = true; } } }, markPriceLineRef: { current: null }, effectiveReplayIndex: 2, snapshot: undefined, markPrice: 999,
    themeColors: () => ({}), LineStyle: { Dashed: 2 },
  })();
  assert.equal(capturedCutoff, 1_300_000);
  assert.equal(marked, false);
});

test("archived OHLCV snapshots clear Big Trades and do not query trade archive", () => {
  let queriedArchive = false, cleared = false;
  vm.runInNewContext(callback("bigOrdersEval", false), {
    activeBigTradesSettings: { minimumNotional: 25_000 },
    snapshot: [{ t: 1_000_000 }],
    observations: {
      bigTradesArchive: () => { queriedArchive = true; return { clusters: [{ id: "x" }], resolvedThreshold: 25_000, inputTradeCount: 1 }; },
      getCombinedTrades: () => [],
    },
    observation: undefined,
    contract: { tickSize: 0.1, symbol: "BTC_USDT" },
    provider: "gateio",
    availableBars: [{ t: 1_000_000 }],
    timeframe: "5m",
    effectiveReplayIndex: null,
    tradeCoverage: null,
    evaluateBigOrdersCoverage: () => ({ state: "no_trade_history" }),
    intervalMs: () => 300_000,
    useMemo: (fn: () => unknown) => fn(),
  });
  vm.runInNewContext(callback("primitive.setClusters", true), {
    activeBigTradesSettings: { minimumNotional: 25_000 },
    bigOrdersEval: { clusters: [] },
    timeframe: "5m",
    bigTradesPrimitiveRef: { current: { setClusters: (clusters: unknown[]) => { cleared = clusters.length === 0; } } },
  })();
  assert.equal(queriedArchive, false);
  assert.equal(cleared, true);
});

test("replay trade markers stop at the visible candle and empty identity clears them", () => {
  const outputs: unknown[] = [];
  const context = {
    seriesRef: { current: {} }, markerPlugin: { current: { setMarkers: (values: unknown[]) => outputs.push(JSON.parse(JSON.stringify(values))) } },
    markers: [{ t: 1000, side: "buy" }, { t: 3000, side: "sell" }], availableBars: [{ t: 1000 }],
    themeColors: () => ({}),
  };
  vm.runInNewContext(callback("const tvMarkers", true), context)();
  assert.equal((outputs[0] as unknown[]).length, 1);
  context.availableBars = [];
  vm.runInNewContext(callback("const tvMarkers", true), context)();
  assert.deepEqual(outputs[1], []);
});

test("all layouts retain a visible focused pane after shrinking", () => {
  for (const layout of ["1", "2h", "2v", "3", "4"] as const) {
    useMultiChart.setState({ activePaneIndex: 3, layout: "4" });
    useMultiChart.getState().setLayout(layout);
    const count = layout === "1" ? 1 : layout === "3" ? 3 : layout === "4" ? 4 : 2;
    assert.ok(useMultiChart.getState().activePaneIndex < count);
  }
});

test("all four series types and seven timeframes receive their own input OHLCV", () => {
  const feed = callback("const timeData", true);
  for (const chartType of ["candles", "bars", "line", "area"]) for (const timeframe of ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const) {
    const bars = [1, 2, 3].map(i => ({ t: 1_728_000_000_000 + i * TIMEFRAME_SECONDS[timeframe] * 1000, o: i + 10, h: i + 12, l: i + 9, c: i + 11, v: i * 100 }));
    let prices: Record<string, number>[] = [], volumes: Record<string, number>[] = [];
    vm.runInNewContext(feed, {
      chartRef: { current: {} }, seriesRef: { current: { setData: (value: typeof prices) => { prices = JSON.parse(JSON.stringify(value)); } } },
      volumeSeriesRef: { current: { setData: (value: typeof volumes) => { volumes = JSON.parse(JSON.stringify(value)); } } },
      availableBars: bars, chartType, timeframe, timezone: "UTC", historyKey: `binance:BTCUSDT:${timeframe}`,
      indicators: { volume: true }, indicatorInstances: [], pythonBindings: [], indicatorSeriesRef: { current: new Map() },
      seriesMetaRef: { current: null }, indicatorEpochRef: { current: 0 },
      pendingIndicatorResetRef: { current: null }, latestBarsRef: { current: [] }, unmountedRef: { current: false },
      classifySeriesDelta, buildSeriesRenderMeta, getPendingIndicatorCatchupSlices, evaluateIndicator, evaluateIndicatorTail, evaluateIndicatorsAsync,
      isTauriRuntime: () => false,
      settings: { candleUpColor: "#00ff00", candleDownColor: "#ff0000" }, pageViewRef: { current: null }, setStudyWarnings() {}, setRenderError() {},
    })();
    assert.deepEqual(prices.map(p => p.time), bars.map(b => b.t / 1000));
    assert.deepEqual(prices.map(p => p.close ?? p.value), bars.map(b => b.c));
    if (chartType === "candles" || chartType === "bars") assert.deepEqual(prices.map(p => [p.open, p.high, p.low]), bars.map(b => [b.o, b.h, b.l]));
    assert.deepEqual(volumes.map(p => p.value), bars.map(b => b.v));
  }
});

test("replay latest-bar readout follows the visible prefix and clears stale crosshair", () => {
  const bars = [{ t: 1, c: 1 }, { t: 2, c: 99 }];
  let latest: unknown = null, crosshair: unknown = "old";
  vm.runInNewContext(callback("onLatestBar?.(", true), { bars, availableBars: bars.slice(0, 1), onLatestBar: (value: unknown) => { latest = value; } })();
  vm.runInNewContext(callback("onCrosshair?.(null)", true), { onCrosshair: (value: unknown) => { crosshair = value; } })();
  assert.equal(latest, bars[0]); assert.equal(crosshair, null);
});

test("async Tauri indicator reset does not overwrite concurrent live update/append ticks or update unpopulated series", async () => {
  const { createStudy } = await import("../src/lib/indicator-library");
  const feed = callback("const timeData", true);
  const study = createStudy("sma20", "sma-1");
  study.inputs.length = 2;

  const baseBars = [
    { t: 1_728_000_000_000, o: 10, h: 10, l: 10, c: 10, v: 1 },
    { t: 1_728_000_060_000, o: 20, h: 20, l: 20, c: 20, v: 1 },
  ];
  const updatedBars = [
    baseBars[0],
    { t: 1_728_000_060_000, o: 20, h: 30, l: 20, c: 30, v: 2 },
  ];

  const studySeriesCalls: Array<{ op: "setData" | "update"; data: unknown }> = [];
  const studySeries = {
    applyOptions() {},
    moveToPane() {},
    setData(data: unknown) { studySeriesCalls.push({ op: "setData", data }); },
    update(data: unknown) { studySeriesCalls.push({ op: "update", data }); },
  };
  const indicatorSeriesRef = { current: new Map([["sma-1:value", studySeries]]) };
  const seriesMetaRef = { current: null };
  const indicatorEpochRef = { current: 0 };
  const pendingIndicatorResetRef = { current: null };
  const latestBarsRef = { current: [] as typeof baseBars };
  const unmountedRef = { current: false };

  let resolveAsync!: (val: Map<string, Array<{ id: string; values: (number | null)[] }>>) => void;
  const asyncPromise = new Promise<Map<string, Array<{ id: string; values: (number | null)[] }>>>(r => { resolveAsync = r; });

  const makeCtx = (bars: typeof baseBars) => ({
    chartRef: { current: { addSeries: () => studySeries, removeSeries() {} } },
    seriesRef: { current: { setData() {}, update() {} } },
    volumeSeriesRef: { current: null },
    availableBars: bars,
    chartType: "candles",
    timeframe: "1m",
    timezone: "UTC",
    historyKey: "binance:BTCUSDT:1m",
    indicators: { volume: false },
    indicatorInstances: [study],
    pythonBindings: [],
    indicatorSeriesRef,
    seriesMetaRef,
    indicatorEpochRef,
    pendingIndicatorResetRef,
    latestBarsRef,
    unmountedRef,
    classifySeriesDelta,
    buildSeriesRenderMeta,
    getPendingIndicatorCatchupSlices,
    evaluateIndicator,
    evaluateIndicatorTail,
    evaluateIndicatorsAsync: () => asyncPromise,
    isTauriRuntime: () => true,
    settings: { candleUpColor: "#00ff00", candleDownColor: "#ff0000" },
    pageViewRef: { current: null },
    setStudyWarnings() {},
    setRenderError() {},
    LineStyle: { Solid: 0, Dashed: 2, Dotted: 1 },
    HistogramSeries: "Histogram",
    AreaSeries: "Area",
    LineSeries: "Line",
  });

  // 1. Trigger initial reset (starts in-flight evaluateIndicatorsAsync)
  vm.runInNewContext(feed, makeCtx(baseBars))();
  assert.equal(studySeriesCalls.length, 0, "Series not populated yet");

  // 2. Concurrent live tick ("update") arrives while IPC is in flight
  vm.runInNewContext(feed, makeCtx(updatedBars))();
  assert.equal(studySeriesCalls.length, 0, "evaluateIndicatorTail must NOT call update() on unpopulated series");

  // 3. Async IPC resolves with pre-tick SMA(2) values [null, 15]
  resolveAsync(new Map([["sma-1", [{ id: "value", values: [null, 15] }]]]));
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(studySeriesCalls.length, 2);
  assert.equal(studySeriesCalls[0].op, "setData");
  assert.equal(studySeriesCalls[1].op, "update");
  assert.equal((studySeriesCalls[1].data as { value: number }).value, 20, "Catch-up tail update must reflect post-tick SMA (10+30)/2 = 20");
});
