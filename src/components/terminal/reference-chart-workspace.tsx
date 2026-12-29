"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceDock } from "./docking/workspace-dock-controller";
import { hydrateTerminalAppearance, useTerminalAppearance } from "@/stores/terminal-appearance";
import { useCustomization, hydrateCustomization } from "@/stores/customization";
import { defaultChartStyle } from "@/lib/customization";
import { useStudies } from "@/stores/studies";
import { migrateStudy, type IndicatorInstance } from "@/lib/indicator-library";
import {
  type ChartIndicators,
} from "./terminal-chart";
import { useWorkspace } from "@/stores/workspace";
import { useShallow } from "zustand/react/shallow";
import { useResearch } from "@/stores/research";
import { intervalMs } from "@/lib/local-research/dataset";
import { isSampleResultId } from "@/lib/workspaces/sample-workspace";
import { describeFeedState } from "@/lib/market/feed-state";
import { tradeVenueLabel, type BigOrdersCoverageReport } from "@/lib/market/historical-trades";
import { normalizeSymbolForProvider, type StreamProvider } from "@/lib/market/public-stream";
import type { TradeMarker } from "./terminal-chart";
import { formatSymbol, pricePrecision } from "@/lib/market/contracts";
import { useMarketStream } from "@/hooks/use-market-stream";
import { MARKET_PROVIDERS, type MarketProvider, type Bar, type Timeframe } from "@/lib/market/types";
import { useMarketContract } from "@/hooks/use-market-contract";
import { ChartToolbar } from "./chart-toolbar";
import { chartDocumentKey, createChartDocument, PRIMARY_CHART_ID, type InstrumentKey, type DrawingObject } from "@/lib/chart/contracts";
import {
  createDefaultOverlay,
  createSmartBigTradesOverlay,
  GEX_WALLS_OVERLAY_ID,
  HEATMAP_OVERLAY_ID,
  OPTIONS_FLOW_OVERLAY_ID,
  sanitizeBigTradesSettings,
} from "@/lib/chart/overlays/contracts";
import { useChartDocuments } from "@/stores/chart-documents";
import type { DrawingTool, MagnetMode } from "@/lib/chart/drawings/contracts";
import { MultiChartGrid } from "./multi-chart-grid";
import { FeedInspector } from "./feed-inspector";
import { useMultiChart } from "@/stores/multi-chart";

function formatPrice(value: number | undefined | null, tick: number) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (!Number.isFinite(tick)) return value.toLocaleString();
  const digits = Math.max(2, pricePrecision(tick));
  return value.toLocaleString("en-US", { minimumFractionDigits: tick >= 1 ? 2 : digits, maximumFractionDigits: tick >= 1 ? 2 : digits });
}

export function ReferenceChartWorkspace() {
  const { activeWorkspaceId, symbol, timeframe, setTimeframe, timezone, setMarketProvider, aggregated, setAggregated } = useWorkspace(
    useShallow(s => ({
      activeWorkspaceId: s.activeWorkspaceId,
      symbol: s.symbol,
      timeframe: s.timeframe,
      setTimeframe: s.setTimeframe,
      timezone: s.timezone,
      setMarketProvider: s.setMarketProvider,
      aggregated: s.aggregated,
      setAggregated: s.setAggregated,
    })),
  );
  const archivedChart = useResearch(s => s.chartResult);
  const selectedTrade = useResearch(s => s.selectedTrade);
  const pythonEvaluations = useResearch(s => s.indicatorResults);
  const chartSymbol = archivedChart?.dataset.symbol ?? symbol;
  const chartTimeframe = archivedChart?.dataset.timeframe ?? timeframe;
  const selectedIndex = archivedChart ? archivedChart.trades.findIndex(t => t.id === selectedTrade) : -1;
  const selected = selectedIndex >= 0 ? archivedChart!.trades[selectedIndex] : undefined;
  const fmtMarkerPrice = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const markers = useMemo<TradeMarker[]>(() => selected ? [
    { t: selected.entryTime, side: selected.side === "long" ? "buy" : "sell", price: selected.entryPrice, qty: selected.quantity, label: `Entry ${fmtMarkerPrice(selected.entryPrice)}` },
    ...(selected.exitTime == null ? [] : [{ t: selected.exitTime, side: selected.side === "long" ? "sell" as const : "buy" as const, price: selected.exitPrice, qty: selected.quantity, label: `Exit ${fmtMarkerPrice(selected.exitPrice)}` }]),
  ] : [], [selected]);
  const focusRange = useMemo(() => selected && archivedChart ? {
    from: Math.max(archivedChart.dataset.from, selected.entryTime - 10 * intervalMs(chartTimeframe)),
    to: Math.min(archivedChart.dataset.to, (selected.exitTime ?? archivedChart.dataset.to) + 10 * intervalMs(chartTimeframe)),
  } : null, [selected, archivedChart, chartTimeframe]);
  const [replay, setReplay] = useState(false);
  const [indicatorsPopoverOpen, setIndicatorsPopoverOpen] = useState(false);
  const [bigOrdersCoverage, setBigOrdersCoverage] = useState<BigOrdersCoverageReport | null>(null);
  const [bigOrdersResolvedThreshold, setBigOrdersResolvedThreshold] = useState<number | null>(null);
  const [historyMeta, setHistoryMeta] = useState<{ status: string; venueScope: string; barCount: number }>({
    status: "SYNCING",
    venueScope: "",
    barCount: 0,
  });
  const dock = useWorkspaceDock();
  const setSettingsOpen = (_open: boolean) => dock.openPanel("chart-settings");
  const { layout: multiChartLayout, setLayout: setMultiChartLayout } = useMultiChart();
  const instances = useStudies(s => s.instances);
  const appearance = useTerminalAppearance(state => state.appearance);
  const chartDefaults = useCustomization(state => state.preferences.chartDefaults);
  const [crosshairBar, setCrosshairBar] = useState<Bar | null>(null);
  const [latestBar, setLatestBar] = useState<Bar | null>(null);
  const [drawingTool, setDrawingTool] = useState<DrawingTool>("crosshair");
  const [magnetMode, setMagnetMode] = useState<MagnetMode>("off");
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [persistentDrawing, setPersistentDrawing] = useState(false);
  const drawingClipboard = useRef<DrawingObject | null>(null);
  const [studiesHydrated, setStudiesHydrated] = useState(false);
  const [documentsHydrated, setDocumentsHydrated] = useState(false);
  const indicatorDocumentRef = useRef<string | null>(null);
  const indicatorLoadingRef = useRef(false);
  const { lastTrade, derivatives, dataStatus, state: streamState, tradeStatus, depthStatus, observation, provider, effectiveProvider, gatewayProvider, transport, health, reason, streamReason } = useMarketStream(symbol, { trades: 1, depth: false });
  const chartProvider = archivedChart?.dataset.provider ?? provider ?? "gateio";
  const liveContract = useMarketContract(chartSymbol, chartProvider);
  const chartContract = useMemo(() => archivedChart ? { ...liveContract, symbol: archivedChart.dataset.symbol, exchange: archivedChart.dataset.provider === "gateio" ? "GATEIO" as const : "BINANCE" as const, product: "perpetual" as const, tickSize: archivedChart.config.tickSize ?? archivedChart.instrument?.tickSize ?? Number.NaN, multiplier: archivedChart.config.multiplier, quantityStep: archivedChart.config.quantityStep } : liveContract, [archivedChart, liveContract]);
  const contract = chartContract;
  const identityReady = Boolean(archivedChart || chartContract.verified || chartProvider === "mock");
  const instrument = useMemo<InstrumentKey>(() => {
    if (archivedChart || chartContract.verified || chartProvider === "mock") {
      return {
        provider: chartProvider,
        exchange: chartContract.exchange,
        product: chartContract.product,
        nativeSymbol: chartContract.verified ? chartContract.symbol : chartSymbol,
      };
    }
    const canonicalExchange = chartProvider.toUpperCase() as InstrumentKey["exchange"];
    const canonicalNative = normalizeSymbolForProvider(chartSymbol, chartProvider as StreamProvider);
    return {
      provider: chartProvider,
      exchange: canonicalExchange,
      product: "perpetual",
      nativeSymbol: canonicalNative,
    };
  }, [archivedChart, chartContract, chartProvider, chartSymbol]);
  const chartDocumentId = chartDocumentKey(activeWorkspaceId, PRIMARY_CHART_ID, instrument);
  const scopedFallbackDocument = useChartDocuments(state =>
    state.findDocumentByScope(activeWorkspaceId, PRIMARY_CHART_ID, chartProvider, chartSymbol),
  );
  const olderDocument = useChartDocuments(state => Object.values(state.documents).find(document => document.workspaceId === activeWorkspaceId && document.chartId === PRIMARY_CHART_ID && document.id !== chartDocumentId && document.instrument.nativeSymbol.replace(/[_-]/g, "") === chartSymbol.replace(/[_-]/g, "")));
  const storedChartDocument = useChartDocuments(state => state.documents[chartDocumentId]);
  const fallbackChartDocument = useMemo(() => createChartDocument({ workspaceId: activeWorkspaceId, instrument, timeframe: chartTimeframe as Timeframe, settings: defaultChartStyle(appearance, chartDefaults) }), [activeWorkspaceId, appearance, chartDefaults, chartTimeframe, instrument]);
  const chartDocument = storedChartDocument ?? scopedFallbackDocument ?? fallbackChartDocument;
  const documentSeed = useMemo(() => ({
    workspaceId: activeWorkspaceId,
    chartId: PRIMARY_CHART_ID,
    instrument,
    timeframe: chartTimeframe as Timeframe,
    settings: fallbackChartDocument.settings,
  }), [activeWorkspaceId, chartTimeframe, fallbackChartDocument.settings, instrument]);
  const chartType = chartDocument.chartType;
  const chartSettings = chartDocument.settings;
  const selectedDrawing = chartDocument.drawings.find(drawing => drawing.id === selectedDrawingId) ?? null;
  const drawingHistory = useChartDocuments(state => state.drawingHistory[chartDocumentId]);
  useEffect(() => { setSelectedDrawingId(null); setDrawingTool("crosshair"); }, [chartDocumentId]);
  const volumePane = chartDocument.panes.find(pane => pane.id === "volume") ?? { id: "volume", kind: "volume" as const, visible: true, height: 0.22, order: 1 };
  const indicators: ChartIndicators = useMemo(() => ({
    vwap: false, ema20: false, ema50: false,
    volume: volumePane.visible && instances.some(item => item.kind === "volume" && item.enabled),
    profile: instances.some(item => item.kind === "profile" && item.enabled),
    customStudies: [],
  }), [instances, volumePane.visible]);
  const livePrice = lastTrade?.price ?? derivatives?.markPrice ?? null;


  useEffect(() => {
    void Promise.resolve(useStudies.persist.rehydrate()).then(() => setStudiesHydrated(true));
    let disposed = false;
    void Promise.all([useChartDocuments.persist.rehydrate(), hydrateTerminalAppearance(), hydrateCustomization()]).then(() => {
      if (!disposed) setDocumentsHydrated(true);
    });
    const storage = (event: StorageEvent) => { if (event.key === "zterminal.chart-documents") void useChartDocuments.persist.rehydrate(); };
    window.addEventListener("storage", storage);
    return () => { disposed = true; window.removeEventListener("storage", storage); };
  }, []);

  useEffect(() => {
    if (!documentsHydrated || !identityReady) return;
    const store = useChartDocuments.getState();
    const hadTarget = Boolean(store.documents[chartDocumentId]);
    store.ensure({ workspaceId: activeWorkspaceId, instrument, timeframe: chartTimeframe as Timeframe, settings: fallbackChartDocument.settings });
    if (!hadTarget && scopedFallbackDocument && scopedFallbackDocument.id !== chartDocumentId && scopedFallbackDocument.overlays.length > 0) {
      for (const overlay of scopedFallbackDocument.overlays) {
        store.setOverlay(chartDocumentId, overlay, documentSeed);
      }
    }
    if (useChartDocuments.getState().documents[chartDocumentId]?.timeframe !== chartTimeframe) store.setTimeframe(chartDocumentId, chartTimeframe as Timeframe);
  }, [activeWorkspaceId, chartDocumentId, chartTimeframe, documentSeed, documentsHydrated, fallbackChartDocument.settings, instrument, archivedChart, chartContract.verified, identityReady, scopedFallbackDocument]);

  useEffect(() => {
    if (!studiesHydrated) return;
    if (indicatorDocumentRef.current === chartDocumentId) return;
    indicatorDocumentRef.current = chartDocumentId;
    const saved = useChartDocuments.getState().documents[chartDocumentId]?.indicators.map(migrateStudy).filter((item): item is IndicatorInstance => item !== null) ?? [];
    if (saved.length) { indicatorLoadingRef.current = true; useStudies.getState().replaceInstances(saved); }
    else useChartDocuments.getState().setIndicators(chartDocumentId, instances);
  }, [chartDocumentId, storedChartDocument, studiesHydrated]);

  useEffect(() => {
    if (indicatorDocumentRef.current !== chartDocumentId) return;
    if (indicatorLoadingRef.current) { indicatorLoadingRef.current = false; return; }
    useChartDocuments.getState().setIndicators(chartDocumentId, instances);
  }, [chartDocumentId, instances]);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      const owner = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-drawing-chart]") : null;
      if (owner && owner.dataset.drawingChart !== "primary") return;
      const editable = event.target instanceof Element && Boolean(event.target.closest("input,textarea,select,[contenteditable=true],.monaco-editor,[role=dialog]"));
      if (editable || event.defaultPrevented) return;
      const modifier = event.ctrlKey || event.metaKey;
      const store = useChartDocuments.getState();
      if (modifier && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) store.redoDrawings(chartDocumentId); else store.undoDrawings(chartDocumentId); return; }
      if (modifier && event.key.toLowerCase() === "y") { event.preventDefault(); store.redoDrawings(chartDocumentId); return; }
      if (modifier && event.key.toLowerCase() === "c" && selectedDrawingId) {
        const drawing = store.documents[chartDocumentId]?.drawings.find(d => d.id === selectedDrawingId);
        if (drawing) { event.preventDefault(); drawingClipboard.current = structuredClone(drawing); } return;
      }
      if (modifier && event.key.toLowerCase() === "v" && drawingClipboard.current) { event.preventDefault(); setSelectedDrawingId(store.pasteDrawing(chartDocumentId, drawingClipboard.current)); return; }
      if (!editable && event.key === "Escape") { setDrawingTool("cursor"); setSelectedDrawingId(null); return; }
      if (!editable && (event.key === "Delete" || event.key === "Backspace") && selectedDrawingId) {
        const drawing = useChartDocuments.getState().documents[chartDocumentId]?.drawings.find(item => item.id === selectedDrawingId);
        if (drawing && !drawing.locked) { event.preventDefault(); useChartDocuments.getState().deleteDrawing(chartDocumentId, selectedDrawingId); setSelectedDrawingId(null); }
      }
      if (!editable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d" && selectedDrawingId) {
        event.preventDefault(); setSelectedDrawingId(useChartDocuments.getState().duplicateDrawing(chartDocumentId, selectedDrawingId));
      }
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [chartDocumentId, selectedDrawingId]);



  useEffect(() => {
    const rerun = (event: Event) => { const detail = (event as CustomEvent<{ artifactId: string; params: Record<string, number | string | boolean> }>).detail; if (detail?.artifactId) void useResearch.getState().rerunIndicator(detail.artifactId, detail.params); };
    const enableReplay = () => setReplay(true);
    window.addEventListener("zterminal:rerun-python-indicator", rerun);
    window.addEventListener("zterminal:enable-replay", enableReplay);
    return () => {
      window.removeEventListener("zterminal:rerun-python-indicator", rerun);
      window.removeEventListener("zterminal:enable-replay", enableReplay);
    };
  }, []);
  const chartFeedState = describeFeedState({
    state: streamState,
    dataStatus,
    hasHistoricalBars: Boolean(archivedChart || latestBar),
    isArchived: Boolean(archivedChart),
    reason: streamReason ?? reason ?? health?.reason,
  });
  const heatmapEnabled = chartDocument.overlays.some(o => o.id === HEATMAP_OVERLAY_ID && o.visible);
  const flowVenueName = tradeVenueLabel(chartProvider);
  const stepArchivedTrade = (delta: number) => {
    if (!archivedChart?.trades.length) return;
    const base = selectedIndex >= 0 ? selectedIndex : 0;
    const next = (base + delta + archivedChart.trades.length) % archivedChart.trades.length;
    useResearch.setState({ selectedTrade: archivedChart.trades[next].id });
  };

  return (
        <div className="zt-chart-content" data-testid="primary-chart">
          <ChartToolbar
            symbol={formatSymbol(chartSymbol)}
            productLabel={archivedChart ? (isSampleResultId(archivedChart.id) ? "SAMPLE ARCHIVE" : "ARCHIVED") : chartContract.product.toUpperCase()}
            timeframe={chartTimeframe as Timeframe}
            archived={Boolean(archivedChart)}
            hideToolbarReturnLive={Boolean(archivedChart)}
            price={formatPrice(identityReady ? (archivedChart ? latestBar?.c : livePrice) : null, contract.tickSize)}
            providerLabel={archivedChart ? `${archivedChart.dataset.provider.toUpperCase()} ARCHIVE` : aggregated && chartProvider !== "mock" ? "AGGREGATED (4 VENUES)" : chartProvider.toUpperCase()}
            flowScopeLabel={archivedChart ? undefined : `Trades: ${flowVenueName}`}
            dataStatus={archivedChart ? "ARCHIVED" : chartFeedState.code}
            statusReason={streamReason ?? reason ?? health?.reason ?? chartFeedState.historicalNote ?? undefined}
            chartType={chartType}
            indicatorsOpen={indicatorsPopoverOpen}
            layout={multiChartLayout}
            replay={replay}
            onReplay={() => setReplay(value => !value)}
            onRefresh={() => window.dispatchEvent(new Event("zterminal:refresh-chart"))}
            onTimeframe={next => { setTimeframe(next); useChartDocuments.getState().setTimeframe(chartDocumentId, next); }}
            onChartType={next => useChartDocuments.getState().setChartType(chartDocumentId, next)}
            onIndicators={open => { if (open !== undefined) setIndicatorsPopoverOpen(open); else setIndicatorsPopoverOpen(v => !v); }}
            onSettings={() => setSettingsOpen(true)}
            overlays={chartDocument.overlays}
            onToggleOverlay={id => {
              const store = useChartDocuments.getState();
              const existing = (store.documents[chartDocumentId] ?? scopedFallbackDocument)?.overlays.find(o => o.id === id);
              if (existing?.visible) {
                store.removeOverlay(chartDocumentId, id);
              } else {
                const created = createDefaultOverlay(id);
                if (created) store.setOverlay(chartDocumentId, created, documentSeed);
              }
            }}
            onSetOverlay={overlay => {
              useChartDocuments.getState().setOverlay(chartDocumentId, overlay, documentSeed);
            }}
            onRemoveOverlay={id => {
              useChartDocuments.getState().removeOverlay(chartDocumentId, id);
            }}
            onSetBigTradesPreset={(minNotional, autoThreshold) => {
              const store = useChartDocuments.getState();
              const existing = (store.documents[chartDocumentId] ?? scopedFallbackDocument)?.overlays.find(o => o.id === "order-flow.big-trades");
              const created = createSmartBigTradesOverlay(minNotional, autoThreshold);
              if (existing && existing.type === "big-trades") {
                const prevSettings = sanitizeBigTradesSettings(existing.settings);
                const nextSettings = sanitizeBigTradesSettings(created.settings);
                created.settings = sanitizeBigTradesSettings({
                  ...nextSettings,
                  detectionMode: prevSettings.detectionMode,
                  priceGroupTicks: prevSettings.priceGroupTicks,
                  aggregationWindowMs: prevSettings.aggregationWindowMs,
                });
              }
              store.setOverlay(chartDocumentId, created, documentSeed);
            }}
            bigOrdersCoverage={bigOrdersCoverage}
            bigOrdersResolvedThreshold={bigOrdersResolvedThreshold}
            onBackfillBigOrders={() => window.dispatchEvent(new Event("zterminal:backfill-big-orders"))}
            onToggleOptionsSuite={() => {
              const store = useChartDocuments.getState();
              const current = (store.documents[chartDocumentId] ?? scopedFallbackDocument)?.overlays ?? [];
              const anyOn = current.some(o => (o.id === GEX_WALLS_OVERLAY_ID || o.id === OPTIONS_FLOW_OVERLAY_ID) && o.visible);
              if (anyOn) {
                store.removeOverlay(chartDocumentId, GEX_WALLS_OVERLAY_ID);
                store.removeOverlay(chartDocumentId, OPTIONS_FLOW_OVERLAY_ID);
              } else {
                const walls = createDefaultOverlay(GEX_WALLS_OVERLAY_ID);
                const flow = createDefaultOverlay(OPTIONS_FLOW_OVERLAY_ID);
                if (walls) store.setOverlay(chartDocumentId, walls, documentSeed);
                if (flow) store.setOverlay(chartDocumentId, flow, documentSeed);
                dock.openPanel("gex");
              }
            }}
            onOpenOptionsHub={() => dock.openPanel("gex")}
            onReturnLive={() => useResearch.setState({ chartResult: null, selectedTrade: null })}
            onLayoutChange={setMultiChartLayout}
            onProviderChange={next => {
              if (next === "aggregated") {
                setAggregated(true);
              } else if (MARKET_PROVIDERS.includes(next as MarketProvider)) {
                setAggregated(false);
                setMarketProvider(next as MarketProvider);
              }
            }}
          />
          {archivedChart && (
            <div className="zt-archived-banner" role="region" aria-label="Archived run inspection" data-testid="archived-run-banner">
              <div className="zt-archived-banner-meta">
                <span className="zt-report-badge">{isSampleResultId(archivedChart.id) ? "SAMPLE DATA" : "ARCHIVED RUN"}</span>
                <b>{archivedChart.name}</b>
                <span>{archivedChart.dataset.provider.toUpperCase()} · {archivedChart.dataset.symbol} · {archivedChart.dataset.timeframe} · Immutable dataset</span>
                {selected && (
                  <span className="zt-archived-trade-detail">
                    Trade {selectedIndex + 1}/{archivedChart.trades.length}: {selected.side.toUpperCase()} · Entry {new Date(selected.entryTime).toISOString().slice(0, 16).replace("T", " ")} @ {fmtMarkerPrice(selected.entryPrice)}
                    {selected.exitTime != null
                      ? ` → Exit ${new Date(selected.exitTime).toISOString().slice(0, 16).replace("T", " ")} @ ${fmtMarkerPrice(selected.exitPrice)}`
                      : ` → Open (mark ${fmtMarkerPrice(selected.exitPrice)})`}
                    {" · "}P&amp;L {selected.pnl >= 0 ? "+" : ""}{selected.pnl.toFixed(2)} ({(selected.return * 100).toFixed(2)}%)
                  </span>
                )}
              </div>
              <div className="zt-archived-banner-actions">
                {archivedChart.trades.length > 0 && (
                  <>
                    <button type="button" onClick={() => stepArchivedTrade(-1)} aria-label="Previous archived trade">← Prev</button>
                    <button type="button" onClick={() => stepArchivedTrade(1)} aria-label="Next archived trade">Next →</button>
                  </>
                )}
                <button type="button" className="is-primary" onClick={() => useResearch.setState({ chartResult: null, selectedTrade: null })}>
                  Return to live chart →
                </button>
              </div>
            </div>
          )}
          {!identityReady && <p role="status">Instrument metadata is unverified. Provider history must confirm the market before prices or saved drawings are used. Existing documents remain saved.</p>}
          {archivedChart && !Number.isFinite(chartContract.tickSize) && <p role="status">Archived tick size was not captured. Current live precision is not substituted.</p>}
          {olderDocument && <p role="status">Saved drawings under an older instrument identity remain stored separately. Verify their original market before reusing them.</p>}
          <MultiChartGrid
            drawingScopeKey={chartDocumentId}
            primarySymbol={chartSymbol}
            primaryTimeframe={chartTimeframe as Timeframe}
            chartType={chartType}
            indicators={indicators}
            indicatorInstances={instances}
            pythonEvaluations={pythonEvaluations}
            settings={chartSettings}
            volumePaneHeight={volumePane.height}
            replayEnabled={replay}
            timezone={archivedChart ? "UTC" : timezone}
            markPrice={archivedChart || !chartSettings.showMarkPrice ? undefined : derivatives?.markPrice}
            crosshairBar={crosshairBar}
            latestBar={latestBar}
            onCrosshair={setCrosshairBar}
            onLatestBar={setLatestBar}
            drawings={identityReady ? chartDocument.drawings : []}
            selectedDrawingId={selectedDrawingId}
            drawingTool={drawingTool}
            persistentDrawing={persistentDrawing}
            onPersistentDrawing={() => setPersistentDrawing(value => !value)}
            onUndoDrawings={() => useChartDocuments.getState().undoDrawings(chartDocumentId)}
            onRedoDrawings={() => useChartDocuments.getState().redoDrawings(chartDocumentId)}
            canUndoDrawings={Boolean(drawingHistory?.past.length)}
            canRedoDrawings={Boolean(drawingHistory?.future.length)}
            magnetMode={magnetMode}
            onDrawingTool={setDrawingTool}
            onMagnetMode={setMagnetMode}
            onSelectDrawing={setSelectedDrawingId}
            onCreateDrawing={(type, anchors) => useChartDocuments.getState().createDrawing(chartDocumentId, type, anchors, undefined, documentSeed)}
            onUpdateDrawing={(id, patch) => useChartDocuments.getState().updateDrawing(chartDocumentId, id, patch)}
            onDeleteDrawing={id => { useChartDocuments.getState().deleteDrawing(chartDocumentId, id); if (selectedDrawingId === id) setSelectedDrawingId(null); }}
            onDuplicateDrawing={id => { const duplicate = useChartDocuments.getState().duplicateDrawing(chartDocumentId, id); if (duplicate) setSelectedDrawingId(duplicate); }}
            onClearDrawings={chartDocument.drawings.length > 0 ? () => {
              useChartDocuments.getState().clearDrawings(chartDocumentId);
              setSelectedDrawingId(null);
            } : undefined}
            selectedDrawing={selectedDrawing}
            markers={chartSettings.showStrategyTrades ? markers : []}
            focusRange={focusRange}
            archivedBars={archivedChart?.dataset.bars}
            archivedContract={archivedChart ? chartContract : undefined}
            overlays={chartDocument.overlays}
            onBigOrdersCoverage={(cov, resolved) => {
              setBigOrdersCoverage(cov);
              setBigOrdersResolvedThreshold(resolved);
            }}
            onHistoryMeta={setHistoryMeta}
          />
          {!archivedChart && (
            <FeedInspector
              transport={transport}
              provider={provider}
              effectiveProvider={effectiveProvider}
              gatewayProvider={gatewayProvider}
              streamState={streamState}
              dataStatus={dataStatus}
              tradeStatus={tradeStatus}
              depthStatus={depthStatus}
              depthEnabled={heatmapEnabled}
              candlesStatus={historyMeta.status}
              candlesVenueScope={historyMeta.venueScope || (aggregated ? "4-venue candles" : `${flowVenueName} candles`)}
              barCount={historyMeta.barCount}
              tradeCount={observation?.trades.length ?? 0}
              health={health}
              reason={streamReason ?? reason}
              hasHistoricalBars={Boolean(latestBar || historyMeta.barCount > 0)}
            />
          )}
        </div>
  );
}
