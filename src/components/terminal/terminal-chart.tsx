"use client";

import { useEffect, useRef, useState, useMemo } from "react";
import { Archive, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { useMarketContract } from "@/hooks/use-market-contract";
import { pricePrecision } from "@/lib/market/contracts";
import type { Bar, BarsResult, ContractMetadata } from "@/lib/market/types";
import { useMarketStream } from "@/hooks/use-market-stream";
import { alignToTimeframe } from "@/lib/market/session";
import { TIMEFRAME_SECONDS, type Timeframe } from "@/lib/market/types";
import { prependChartHistory } from "@/lib/market/chart-data";
import { fetchBarsDeduplicated } from "@/lib/market/bars-dedup";
import { fetchChartBars, fetchAggregatedBars } from "@/lib/market/aggregate";
import { buildVolumeProfile, calculateVolatility, classifyRegime, computeOpeningRange, computeVolumeProfileAsync, type VolumeProfile } from "@/domain/analytics/market";
import { useWorkspace, type ChartTimezone } from "@/stores/workspace";
import { useAlerts } from "@/stores/alerts";
import { usePaperTrading } from "@/stores/paper-trading";
import { cacheBars, type DatasetMetadata } from "@/lib/market/bar-cache";
import { DEFAULT_CHART_SETTINGS, type ChartSettingsV2, type ChartType } from "@/lib/chart/contracts";
import { useCustomization } from "@/stores/customization";
import { applyVolumePaneLayout, lightweightChartOptions } from "@/lib/chart/lightweight-adapter";
import { createDrawingCoordinates } from "@/lib/chart/lightweight-adapter";
import { intervalMs } from "@/lib/local-research/dataset";
import type { DrawingCoordinates } from "@/lib/chart/drawings/coordinates";
import type { DrawingAnchor, DrawingObject, DrawingType } from "@/lib/chart/contracts";
import type {
  ChartOverlayInstance,
  FootprintOverlaySettings,
  GexWallsOverlaySettings,
  LiquidationsOverlaySettings,
  OpenLevelsOverlaySettings,
  OptionsFlowOverlaySettings,
} from "@/lib/chart/overlays/contracts";
import {
  bigTradesSettings,
  CVD_OVERLAY_ID,
  FOOTPRINT_OVERLAY_ID,
  FUNDING_RATE_OVERLAY_ID,
  GEX_WALLS_OVERLAY_ID,
  HEATMAP_OVERLAY_ID,
  LIQUIDATIONS_OVERLAY_ID,
  OPEN_INTEREST_OVERLAY_ID,
  OPEN_LEVELS_OVERLAY_ID,
  OPTIONS_FLOW_OVERLAY_ID,
  sanitizeFootprintSettings,
  sanitizeGexWallsSettings,
  sanitizeLiquidationsSettings,
  sanitizeOpenLevelsSettings,
  sanitizeOptionsFlowSettings,
} from "@/lib/chart/overlays/contracts";
import { formatCompactUsd, type BigTradeCluster } from "@/lib/chart/overlays/big-trades";
import {
  backfillHistoricalTrades,
  evaluateBigOrdersCoverage,
  historicalTradeGranularity,
  supportsHistoricalTrades,
  tradeVenueLabel,
  type BigOrdersCoverageReport,
  type VenueTradeCoverage,
} from "@/lib/market/historical-trades";
import { BigTradesPrimitive } from "@/lib/chart/overlays/big-trades-primitive";
import { FootprintPrimitive, computeFootprintCandlesAsync, type FootprintCandle } from "@/lib/chart/overlays/footprint-primitive";
import { GexLevelsPrimitive } from "@/lib/chart/overlays/gex-levels-primitive";
import { LiquidityHeatmapPrimitive } from "@/lib/chart/overlays/liquidity-heatmap-primitive";
import { LiquidationsPrimitive } from "@/lib/chart/overlays/liquidations-primitive";
import { OpenLevelsPrimitive, computeOpenLevelsAsync, type OpenLevel } from "@/lib/chart/overlays/open-levels-primitive";
import { OptionsFlowPrimitive } from "@/lib/chart/overlays/options-flow-primitive";
import { VolumeProfilePrimitive } from "@/lib/chart/overlays/volume-profile-primitive";
import { inferOptionsUnderlying } from "@/lib/gex/options-flow-classifier";
import { useGexSurface } from "@/lib/gex/use-gex-surface";
import { useOptionsFlow } from "@/lib/gex/use-options-flow";
import type { OptionFlowPrint } from "@/lib/desktop/runtime";
import type { DrawingTool, MagnetMode } from "@/lib/chart/drawings/contracts";
import { isDrawingVisible } from "@/lib/chart/drawings/geometry";
import { DrawingPrimitive } from "@/lib/chart/drawings/primitive";
import { isTauriRuntime, saveBinaryExportFile } from "@/lib/desktop/runtime";
import { probeCanvasPaint, resolveChartViewState } from "@/lib/chart/render-state";
import { DrawingInteractionLayer } from "./drawing-interaction-layer";
import { SvgCandleFallback } from "./svg-candle-fallback";
import type { IndicatorInstance } from "@/lib/indicator-library";
import { createStudy, migrateStudy } from "@/lib/indicator-library";
import { evaluateIndicator, evaluateIndicatorTail, evaluateIndicatorsAsync } from "@/lib/chart/indicators/evaluators";
import { buildSeriesRenderMeta, classifySeriesDelta, getPendingIndicatorCatchupSlices, type SeriesRenderMeta } from "@/lib/chart/streaming-delta";
import type { IndicatorEvaluationResult } from "@/lib/local-research/contracts";
import { matchesPythonEvaluation } from "@/lib/local-research/indicator-evaluation";
import {
  createChart,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  Time,
  CandlestickSeries, BarSeries, LineSeries, AreaSeries, HistogramSeries, createSeriesMarkers, LineStyle
} from "lightweight-charts";

export type { ChartType } from "@/lib/chart/contracts";

export interface ChartStudy {
  id: string;
  name: string;
  kind: "ema" | "sma" | "wma" | "vwma" | "vwap" | "bollinger" | "donchian";
  period?: number;
  multiplier?: number;
  color: string;
  visible: boolean;
  source?: "native" | "migration";
}

export interface ChartIndicators {
  vwap: boolean;
  ema20: boolean;
  ema50: boolean;
  volume: boolean;
  profile?: boolean;
  customStudies?: ChartStudy[];
}

export interface TradeMarker {
  t: number;
  side: "buy" | "sell";
  price: number;
  qty: number;
  label?: string;
}

export type ChartSettings = ChartSettingsV2;
export { DEFAULT_CHART_SETTINGS } from "@/lib/chart/contracts";
const EMPTY_BARS: Bar[] = [];
const EMPTY_PYTHON_EVALUATIONS: Record<string, IndicatorEvaluationResult> = {};

interface ChartProps {
  drawingScopeKey?: string;
  captureActive?: boolean;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators: ChartIndicators;
  indicatorInstances?: IndicatorInstance[];
  pythonEvaluations?: Record<string, IndicatorEvaluationResult>;
  replayIndex?: number | null;
  replayEnabled?: boolean;
  markers?: TradeMarker[];
  snapshot?: Bar[];
  snapshotContract?: ContractMetadata;
  focusRange?: { from: number; to: number } | null;
  settings?: ChartSettings;
  volumePaneHeight?: number;
  markPrice?: number | null;
  timezone?: ChartTimezone;
  onCrosshair?: (b: Bar | null) => void;
  onLatestBar?: (b: Bar | null) => void;
  drawings?: DrawingObject[];
  selectedDrawingId?: string | null;
  drawingTool?: DrawingTool;
  persistentDrawing?: boolean;
  magnetMode?: MagnetMode;
  onDrawingTool?: (tool: DrawingTool) => void;
  onSelectDrawing?: (id: string | null) => void;
  onCreateDrawing?: (type: DrawingType, anchors: DrawingAnchor[]) => string | null;
  onUpdateDrawing?: (id: string, patch: Partial<DrawingObject>) => void;
  onDeleteDrawing?: (id: string) => void;
  onDuplicateDrawing?: (id: string) => void;
  overlays?: ChartOverlayInstance[];
  paneId?: string;
  linkGroup?: string;
  onBigOrdersCoverage?: (coverage: BigOrdersCoverageReport | null, resolvedThreshold: number | null) => void;
  onHistoryMeta?: (meta: { status: string; venueScope: string; barCount: number }) => void;
}

function themeVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.body).getPropertyValue(name).trim();
  // Lightweight Charts does not parse newer CSS Color 4 formats such as
  // lab()/oklch(), while the app's Tailwind tokens may resolve to them.
  return /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|transparent$)/i.test(value) ? value : fallback;
}

function themeColors() {
  return {
    bg: themeVar("--background", "#0a0a0a"),
    panel: themeVar("--panel", "#111111"),
    grid: "rgba(255,255,255,0.045)",
    axisText: themeVar("--muted-foreground", "#888"),
    pos: themeVar("--pos", "#34d399"),
    neg: themeVar("--neg", "#ef4444"),
    warn: themeVar("--warn", "#e0a526"),
    mdata: themeVar("--mdata", "#3fa9c9"),
    research: themeVar("--research", "#8e7bd8"),
    cross: "rgba(255,255,255,0.45)",
    fg: themeVar("--foreground", "#e8e6e1"),
  };
}

export function TerminalChart({
  drawingScopeKey = "chart",
  captureActive = true,
  symbol,
  timeframe,
  chartType,
  indicators,
  indicatorInstances,
  pythonEvaluations = EMPTY_PYTHON_EVALUATIONS,
  replayIndex,
  replayEnabled = false,
  markers,
  snapshot,
  snapshotContract,
  focusRange,
  settings = DEFAULT_CHART_SETTINGS,
  markPrice,
  timezone = "America/New_York",
  onCrosshair,
  onLatestBar,
  volumePaneHeight = 0.22,
  drawings = [], selectedDrawingId = null, drawingTool = "crosshair", magnetMode = "off", persistentDrawing = false,
  onDrawingTool, onSelectDrawing, onCreateDrawing, onUpdateDrawing, onDeleteDrawing, onDuplicateDrawing,
  overlays = [],
  paneId,
  linkGroup,
  onBigOrdersCoverage,
  onHistoryMeta,
}: ChartProps) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<any> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<any> | null>(null);
  const indicatorSeriesRef = useRef<Map<string, ISeriesApi<any>>>(new Map());
  const seriesMetaRef = useRef<SeriesRenderMeta | null>(null);
  const indicatorEpochRef = useRef(0);
  const pendingIndicatorResetRef = useRef<number | null>(null);
  const latestBarsRef = useRef<Bar[]>(EMPTY_BARS);
  const unmountedRef = useRef(false);
  useEffect(() => () => { unmountedRef.current = true; }, []);
  const barTimesRef = useRef<{ length: number; firstT: number; lastT: number; times: number[] } | null>(null);
  const markPriceLineRef = useRef<IPriceLine | null>(null);
  const barsRef = useRef<Bar[]>([]);
  const drawingPrimitiveRef = useRef<DrawingPrimitive | null>(null);
  const drawingCoordinatesRef = useRef<DrawingCoordinates | null>(null);
  const bigTradesPrimitiveRef = useRef<BigTradesPrimitive | null>(null);
  const volumeProfilePrimitiveRef = useRef<VolumeProfilePrimitive | null>(null);
  const openLevelsPrimitiveRef = useRef<OpenLevelsPrimitive | null>(null);
  const heatmapPrimitiveRef = useRef<LiquidityHeatmapPrimitive | null>(null);
  const footprintPrimitiveRef = useRef<FootprintPrimitive | null>(null);
  const liquidationsPrimitiveRef = useRef<LiquidationsPrimitive | null>(null);
  const gexLevelsPrimitiveRef = useRef<GexLevelsPrimitive | null>(null);
  const optionsFlowPrimitiveRef = useRef<OptionsFlowPrimitive | null>(null);
  const overlaySubSeriesRef = useRef<Map<string, ISeriesApi<any>>>(new Map());
  const [studyWarnings, setStudyWarnings] = useState<string[]>([]);
  const visibleDrawingsRef = useRef<DrawingObject[]>([]);
  const drawingPreviewRef = useRef<DrawingObject | null>(null);
  const fontSize = useCustomization(state => state.preferences.fontSize);
  const settingsRef = useRef(settings);

  const [liveBars, setBars] = useState<Bar[]>([]);
  const [history, setHistory] = useState<BarsResult | null>(null);
  const [historyIdentity, setHistoryIdentity] = useState<string | null>(null);
  const markerPlugin = useRef<ReturnType<typeof createSeriesMarkers<Time>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [paging, setPaging] = useState(false);
  const [historyEnd, setHistoryEnd] = useState(false);
  const [pageMessage, setPageMessage] = useState<string | null>(null);
  const loadOlderRef = useRef<(() => void) | null>(null);
  const pageViewRef = useRef<{ from: Time; to: Time } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [useSvgFallback, setUseSvgFallback] = useState(false);
  const [chartInstanceKey, setChartInstanceKey] = useState(0);
  const [historyRetryNonce, setHistoryRetryNonce] = useState(0);
  const wasZeroSizedRef = useRef(true);
  const latestFocusRangeRef = useRef(focusRange);
  useEffect(() => { latestFocusRangeRef.current = focusRange; }, [focusRange]);
  const [internalReplayIndex, setInternalReplayIndex] = useState<number | null>(null);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<1 | 2 | 5 | 10>(1);
  const [archiveStatus, setArchiveStatus] = useState<string | null>(null);
  const [hoveredBigTrade, setHoveredBigTrade] = useState<BigTradeCluster | null>(null);
  const [hoveredOptionPrint, setHoveredOptionPrint] = useState<OptionFlowPrint | null>(null);
  const [tradeCoverage, setTradeCoverage] = useState<VenueTradeCoverage | null>(null);
  const [backfillNonce, setBackfillNonce] = useState(0);
  const lastAutoBackfillKeyRef = useRef<string | null>(null);

  const activeHeatmap = useMemo(() => overlays.some(o => o.id === HEATMAP_OVERLAY_ID && o.visible), [overlays]);
  const activeFootprintSettings = useMemo<FootprintOverlaySettings | null>(() => {
    const found = overlays.find(o => o.id === FOOTPRINT_OVERLAY_ID && o.type === "footprint");
    return found && found.visible ? sanitizeFootprintSettings(found.settings) : null;
  }, [overlays]);
  const activeLiquidationsSettings = useMemo<LiquidationsOverlaySettings | null>(() => {
    const found = overlays.find(o => o.id === LIQUIDATIONS_OVERLAY_ID && o.type === "liquidations");
    return found && found.visible ? sanitizeLiquidationsSettings(found.settings) : null;
  }, [overlays]);
  const activeCvd = useMemo(() => overlays.some(o => o.id === CVD_OVERLAY_ID && o.visible), [overlays]);
  const activeOpenInterest = useMemo(() => overlays.some(o => o.id === OPEN_INTEREST_OVERLAY_ID && o.visible), [overlays]);
  const activeFundingRate = useMemo(() => overlays.some(o => o.id === FUNDING_RATE_OVERLAY_ID && o.visible), [overlays]);
  const activeGexWallsSettings = useMemo<GexWallsOverlaySettings | null>(() => {
    const found = overlays.find(o => o.id === GEX_WALLS_OVERLAY_ID && o.type === "gex-walls");
    return found && found.visible ? sanitizeGexWallsSettings(found.settings) : null;
  }, [overlays]);
  const activeOptionsFlowSettings = useMemo<OptionsFlowOverlaySettings | null>(() => {
    const found = overlays.find(o => o.id === OPTIONS_FLOW_OVERLAY_ID && o.type === "options-flow");
    return found && found.visible ? sanitizeOptionsFlowSettings(found.settings) : null;
  }, [overlays]);
  const optionsUnderlying = inferOptionsUnderlying(symbol);
  const { profile: gexProfile } = useGexSurface(optionsUnderlying ?? "BTC", {
    refreshIntervalMs: 20_000,
    enabled: Boolean(activeGexWallsSettings && optionsUnderlying && !snapshot),
  });
  const { prints: optionFlowPrints } = useOptionsFlow(
    optionsUnderlying,
    Boolean(activeOptionsFlowSettings && optionsUnderlying && !snapshot),
  );

  const {
    lastTrade,
    provider,
    dataStatus,
    tradeStatus,
    depthStatus,
    trades: observedTrades,
    derivativesHistory,
    liquidations,
    observations,
    observation,
  } = useMarketStream(symbol, { trades: 2000, depth: activeHeatmap, liquidations: 200 });
  const liveContract = useMarketContract(symbol, provider);
  const contract = snapshotContract ?? liveContract;
  const aggregated = useWorkspace((s) => s.aggregated);
  const isCryptoPerp = /^[A-Z0-9]+([_-]?USDT(-SWAP)?)?$/i.test(symbol) && provider !== "mock";
  const isAggregated = aggregated && isCryptoPerp && !snapshot;
  const flowReady = provider === "mock" ? dataStatus === "SIMULATED" : (tradeStatus ?? dataStatus) === "LIVE" && contract.verified === true;
  const depthReady = provider === "mock" ? dataStatus === "SIMULATED" : (depthStatus ?? dataStatus) === "LIVE" && contract.verified === true;
  const historyKey = isAggregated ? `aggregated:${symbol}:${timeframe}` : `${provider}:${symbol}:${timeframe}`;
  const normalizedSnapshot = useMemo(() => {
    if (!snapshot?.length) return EMPTY_BARS;
    const unique = new Map<number, Bar>();
    for (const b of snapshot) unique.set(b.t, b);
    return Array.from(unique.values()).sort((a, b) => a.t - b.t);
  }, [snapshot]);
  const bars = snapshot ? normalizedSnapshot : (historyIdentity === historyKey ? liveBars : EMPTY_BARS);
  const activeHistory = !snapshot && historyIdentity === historyKey ? history : null;
  const tfSec = TIMEFRAME_SECONDS[timeframe];
  const effectiveReplayIndex = replayIndex ?? (replayEnabled ? Math.min(Math.max(0, bars.length - 1), internalReplayIndex ?? Math.max(0, bars.length - Math.min(120, bars.length))) : null);
  const activeBigTradesSettings = useMemo(() => bigTradesSettings(overlays), [overlays]);
  const activeOpenLevelsSettings = useMemo<OpenLevelsOverlaySettings | null>(() => {
    const found = overlays.find(item => item.id === OPEN_LEVELS_OVERLAY_ID && item.type === "open-levels");
    return found && found.visible ? sanitizeOpenLevelsSettings(found.settings) : null;
  }, [overlays]);
  const [openLevels, setOpenLevels] = useState<OpenLevel[]>([]);
  const [footprintCandles, setFootprintCandles] = useState<FootprintCandle[]>([]);

  useEffect(() => { barsRef.current = bars; }, [bars]);

  const availableBars = useMemo(() => {
    if (!bars.length) return EMPTY_BARS;
    return effectiveReplayIndex == null ? bars : bars.slice(0, effectiveReplayIndex + 1);
  }, [bars, effectiveReplayIndex]);

  // Throttle heavy Volume Profile & market-regime analytics to <= 1Hz on live ticks
  const [analyticsBars, setAnalyticsBars] = useState<Bar[]>(EMPTY_BARS);
  const lastAnalyticsSyncRef = useRef(0);
  const analyticsLengthRef = useRef(0);
  useEffect(() => {
    if (availableBars.length < 2) {
      analyticsLengthRef.current = availableBars.length;
      lastAnalyticsSyncRef.current = Date.now();
      setAnalyticsBars(availableBars);
      return;
    }
    const now = Date.now();
    const lengthChanged = availableBars.length !== analyticsLengthRef.current;
    const elapsed = now - lastAnalyticsSyncRef.current;
    if (lengthChanged || elapsed >= 1000) {
      analyticsLengthRef.current = availableBars.length;
      lastAnalyticsSyncRef.current = now;
      setAnalyticsBars(availableBars);
      return;
    }
    const remaining = Math.max(50, 1000 - elapsed);
    const timer = window.setTimeout(() => {
      analyticsLengthRef.current = availableBars.length;
      lastAnalyticsSyncRef.current = Date.now();
      setAnalyticsBars(availableBars);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [availableBars]);

  const pythonProvider = snapshot ? snapshotContract?.exchange.toLowerCase() : activeHistory?.effectiveProvider;
  const pythonSymbol = snapshot ? snapshotContract?.symbol ?? symbol : activeHistory?.nativeSymbol ?? contract.symbol;
  const captureRef = useRef({ active: captureActive, ready: false, symbol, timeframe, provider: "unknown", status: "unavailable" });
  useEffect(() => { captureRef.current = { active: captureActive, ready: availableBars.length > 0 && !loading && !err, symbol: pythonSymbol, timeframe, provider: pythonProvider ?? "unknown", status: effectiveReplayIndex != null ? "candle replay" : snapshot ? "archived" : activeHistory?.dataStatus ?? "unavailable" }; }, [captureActive, availableBars.length, loading, err, pythonSymbol, timeframe, pythonProvider, effectiveReplayIndex, snapshot, activeHistory?.dataStatus]);
  const pythonBindings = useMemo(() => (indicatorInstances ?? []).filter(study => study.kind === "python" && study.enabled && (study.visibility.timeframes === "all" || study.visibility.timeframes.includes(timeframe))).map(study => {
    const evaluation = study.artifactId ? pythonEvaluations[study.artifactId] : undefined;
    return { study, evaluation, valid: matchesPythonEvaluation(evaluation, study, { provider: pythonProvider, symbol: pythonSymbol, product: contract.product, timeframe }, availableBars) };
  }), [indicatorInstances, pythonEvaluations, pythonProvider, pythonSymbol, contract.product, timeframe, availableBars]);

  const [volumeProfile, setVolumeProfile] = useState<VolumeProfile | null>(null);
  useEffect(() => {
    if (!indicators.profile || analyticsBars.length < 2) {
      setVolumeProfile(null);
      return;
    }
    if (!isTauriRuntime()) {
      try {
        setVolumeProfile(buildVolumeProfile(analyticsBars, contract.tickSize));
      } catch {
        setVolumeProfile(null);
      }
      return;
    }
    let cancelled = false;
    void computeVolumeProfileAsync(analyticsBars, contract.tickSize)
      .then(profile => {
        if (!cancelled) setVolumeProfile(profile);
      })
      .catch(() => {
        if (!cancelled) setVolumeProfile(null);
      });
    return () => {
      cancelled = true;
    };
  }, [analyticsBars, contract.tickSize, indicators.profile]);

  const marketContext = useMemo(() => {
    if (analyticsBars.length < 3) return null;
    const volatility = calculateVolatility(analyticsBars, Math.min(50, analyticsBars.length));
    const regime = classifyRegime(analyticsBars, { lookback: Math.min(50, analyticsBars.length), trendThreshold: 0.01, compressionThreshold: 0.002 });
    const latest = analyticsBars.at(-1)!;
    const utcDayStart = Date.UTC(new Date(latest.t).getUTCFullYear(), new Date(latest.t).getUTCMonth(), new Date(latest.t).getUTCDate());
    const openingRange = computeOpeningRange(analyticsBars, utcDayStart, utcDayStart + 30 * 60 * 1_000);
    return { volatility, regime, openingRange };
  }, [analyticsBars]);



  // Archived data is immutable; live history belongs to the current provider and instrument.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // These states mirror the lifecycle of the external historical-data request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(!snapshot);
    setErr(null); setPaging(false); setHistoryEnd(false); setPageMessage(null); pageViewRef.current = null;
    if (snapshot) return;
    setBars([]);
    setHistory(null); setHistoryIdentity(null);
    (async () => {
      try {
        const to = Date.now();
        const barsCount = 600;
        const historicalProvider = provider ?? "gateio";
        const result = await fetchChartBars(symbol, timeframe, to, barsCount, isAggregated, historicalProvider, controller.signal, true);
        if (cancelled) return;
        const unique = new Map<number, Bar>();
        for (const bar of result.bars) unique.set(bar.t, bar);
        const sortedBars = Array.from(unique.values()).sort((a, b) => a.t - b.t);
        setHistory(result); setHistoryIdentity(historyKey);
        setBars(sortedBars);
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setErr(String(e));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true; controller.abort();
    };
  }, [provider, symbol, timeframe, tfSec, snapshot, historyKey, isAggregated, historyRetryNonce]);

  // Handle live trade update (single-venue only; aggregated uses periodic 5s reconciliation)
  useEffect(() => {
    if (snapshot || !lastTrade || !bars.length || isAggregated) return;
    const t = lastTrade.timestamp;
    const price = lastTrade.price;
    const bucket = alignToTimeframe(t, timeframe);
    // A live provider event is an external subscription callback, not derived render state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBars((prev) => {
      const next = prev.slice();
      const last = next[next.length - 1];
      if (!last || !Number.isFinite(price) || price <= 0) return prev;

      const ratio = last.c > 0 ? price / last.c : 1;
      if (ratio < 0.5 || ratio > 1.5) return prev;

      if (bucket === last.t) {
        next[next.length - 1] = {
          ...last,
          c: price,
          h: Math.max(last.h, price),
          l: Math.min(last.l, price),
          v: last.v + lastTrade.quantity,
        };
      } else if (bucket > last.t) {
        next.push({
          t: bucket,
          o: price,
          h: price,
          l: price,
          c: price,
          v: lastTrade.quantity,
        });
        if (next.length > 12000) next.shift();
      }
      return next;
    });
  }, [lastTrade, timeframe, snapshot, isAggregated]);

  // Periodically reconcile latest aggregated candles from all 4 venues
  useEffect(() => {
    if (!isAggregated || snapshot || !bars.length || loading) return;
    const timer = setInterval(async () => {
      try {
        const latest = await fetchAggregatedBars(symbol, timeframe, Date.now(), 2);
        if (latest.bars.length) {
          setBars((prev) => {
            const map = new Map(prev.map((b) => [b.t, b]));
            for (const b of latest.bars) map.set(b.t, b);
            return Array.from(map.values()).sort((a, b) => a.t - b.t).slice(-12000);
          });
        }
      } catch {
        // Retry next interval
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [isAggregated, snapshot, symbol, timeframe, loading, bars.length]);

  useEffect(() => {
    onLatestBar?.(availableBars.at(-1) ?? null);
  }, [availableBars, onLatestBar]);

  useEffect(() => { onCrosshair?.(null); }, [historyKey, effectiveReplayIndex, onCrosshair]);

  // Handle replay
  useEffect(() => {
    if (!replayEnabled) {
      // Reset local playback state when the externally controlled replay mode closes.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setInternalReplayIndex(null);
      setReplayPlaying(false);
      return;
    }
    if (bars.length) {
      setInternalReplayIndex((current) => Math.min(bars.length - 1, current ?? Math.max(0, bars.length - Math.min(120, bars.length))));
    }
  }, [bars.length, replayEnabled]);

  useEffect(() => {
    if (!replayEnabled || !replayPlaying || internalReplayIndex == null || internalReplayIndex >= bars.length - 1) return;
    const delayMs = replaySpeed === 10 ? 60 : replaySpeed === 5 ? 120 : replaySpeed === 2 ? 300 : 600;
    const timer = window.setInterval(() => {
      setInternalReplayIndex((current) => {
        if (current == null || current >= bars.length - 1) {
          setReplayPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, delayMs);
    return () => window.clearInterval(timer);
  }, [bars.length, internalReplayIndex, replayEnabled, replayPlaying, replaySpeed]);

  // Forward replay bar ticks into local paper trading and alert evaluator.
  useEffect(() => {
    if (!replayEnabled || internalReplayIndex == null) return;
    const bar = bars[internalReplayIndex];
    if (!bar) return;
    void usePaperTrading.getState().onTick(symbol, bar.c, bar.c, bar.t);
    void useAlerts.getState().evaluateTick(symbol, bar.c, bar.t);
  }, [bars, internalReplayIndex, replayEnabled, symbol]);

  // Initialize chart
  useEffect(() => {
    if (useSvgFallback || !chartContainerRef.current) return;

    let chart: IChartApi;
    try {
      chart = createChart(chartContainerRef.current, lightweightChartOptions(settingsRef.current, themeColors().axisText, fontSize));
    } catch (cause) {
      setRenderError(`Chart renderer failed to initialize: ${cause instanceof Error ? cause.message : String(cause)}`);
      return;
    }

    setRenderError(null);
    chartRef.current = chart;
    wasZeroSizedRef.current = chartContainerRef.current.clientWidth <= 0 || chartContainerRef.current.clientHeight <= 0;

    if (onCrosshair) {
      chart.subscribeCrosshairMove((param) => {
        if (!param.time || !param.seriesData || !seriesRef.current) {
          onCrosshair(null);
          return;
        }
        const data = param.seriesData.get(seriesRef.current) as any;
        if (data) {
          const timestamp = (param.time as number) * 1000;
          onCrosshair({
            t: timestamp,
            o: data.open ?? data.value,
            h: data.high ?? data.value,
            l: data.low ?? data.value,
            c: data.close ?? data.value,
            v: barsRef.current.find(bar => bar.t === timestamp)?.v ?? 0,
          });
          if (paneId && linkGroup && linkGroup !== "none") {
            window.dispatchEvent(
              new CustomEvent("zterminal:crosshair-sync", {
                detail: { sourcePaneId: paneId, group: linkGroup, time: timestamp },
              }),
            );
          }
        }
      });
    }

    let resizeRaf: number | null = null;
    const handleResize = () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        if (chartContainerRef.current) {
          const width = chartContainerRef.current.clientWidth;
          const height = chartContainerRef.current.clientHeight;
          if (width > 0 && height > 0) {
            try {
              chart.resize(width, height);
              const activeFocus = latestFocusRangeRef.current;
              if (!activeFocus) {
                chart.applyOptions({ timeScale: { rightOffset: width < 640 ? Math.min(5, settingsRef.current.futureBars) : settingsRef.current.futureBars } });
              }
              if ((wasZeroSizedRef.current || activeFocus) && latestBarsRef.current.length > 0) {
                const barsArr = latestBarsRef.current;
                if (activeFocus && activeFocus.to > activeFocus.from) {
                  let fromIdx = barsArr.findIndex(b => b.t >= activeFocus.from);
                  let toIdx = -1;
                  for (let i = barsArr.length - 1; i >= 0; i--) {
                    if (barsArr[i].t <= activeFocus.to) {
                      toIdx = i;
                      break;
                    }
                  }
                  if (fromIdx < 0) fromIdx = 0;
                  if (toIdx < 0) toIdx = barsArr.length - 1;
                  if (fromIdx < toIdx) chart.timeScale().setVisibleLogicalRange({ from: fromIdx, to: toIdx });
                  else chart.timeScale().fitContent();
                } else {
                  chart.timeScale().fitContent();
                }
              }
            } catch (cause) {
              setRenderError(`Chart resize failed: ${cause instanceof Error ? cause.message : String(cause)}`);
            }
            wasZeroSizedRef.current = false;
          } else {
            wasZeroSizedRef.current = true;
          }
        }
      });
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(chartContainerRef.current);
    handleResize();

function applyZTerminalWatermark(
  sourceCanvas: HTMLCanvasElement,
  symbolText?: string,
  timeframeText?: string
): HTMLCanvasElement {
  const ctx = sourceCanvas.getContext("2d");
  if (!ctx) return sourceCanvas;

  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const scale = Math.max(1, Math.min(width, height) / 900);

  ctx.save();

  // 1. Sleek Branded Watermark Pill in Bottom-Left
  const badgeX = Math.round(18 * scale);
  const badgeHeight = Math.round(28 * scale);
  const badgeY = height - badgeHeight - Math.round(16 * scale);
  const badgeRadius = Math.round(4 * scale);

  const brand = "ZTERMINAL";
  const instrument = symbolText ? (timeframeText ? `${symbolText} · ${timeframeText}` : symbolText) : "RESEARCH WORKSTATION";

  ctx.font = `bold ${Math.round(11 * scale)}px "Geist Mono", "JetBrains Mono", monospace, sans-serif`;
  const brandWidth = ctx.measureText(brand).width;

  ctx.font = `600 ${Math.round(10.5 * scale)}px "Geist Mono", monospace, sans-serif`;
  const instWidth = ctx.measureText(instrument).width;

  const totalWidth = brandWidth + instWidth + Math.round(36 * scale);

  // Background pill with dark terminal styling
  ctx.fillStyle = "rgba(8, 12, 22, 0.88)";
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(badgeX, badgeY, totalWidth, badgeHeight, badgeRadius);
  } else {
    ctx.rect(badgeX, badgeY, totalWidth, badgeHeight);
  }
  ctx.fill();

  // Accent hairline border
  ctx.strokeStyle = "rgba(154, 199, 229, 0.45)";
  ctx.lineWidth = Math.max(1, Math.round(1 * scale));
  ctx.stroke();

  // Draw Brand Name
  ctx.fillStyle = "#9ac7e5";
  ctx.font = `bold ${Math.round(11 * scale)}px "Geist Mono", "JetBrains Mono", monospace, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText(brand, badgeX + Math.round(10 * scale), badgeY + badgeHeight / 2);

  // Dot separator
  ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
  ctx.fillText("·", badgeX + Math.round(10 * scale) + brandWidth + Math.round(6 * scale), badgeY + badgeHeight / 2);

  // Instrument / Timeframe
  ctx.fillStyle = "#e2e8f0";
  ctx.font = `600 ${Math.round(10.5 * scale)}px "Geist Mono", monospace, sans-serif`;
  ctx.fillText(instrument, badgeX + Math.round(10 * scale) + brandWidth + Math.round(16 * scale), badgeY + badgeHeight / 2);

  // 2. Subtle Timestamp & Domain Pill in Bottom-Right
  const timestamp = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const footerText = `${timestamp}  ·  zterminal.app`;
  ctx.font = `500 ${Math.round(9.5 * scale)}px "Geist Mono", monospace, sans-serif`;
  const footerWidth = ctx.measureText(footerText).width;
  const footerHeight = Math.round(20 * scale);
  const footerX = width - footerWidth - Math.round(28 * scale);
  const footerY = height - footerHeight - Math.round(16 * scale);

  ctx.fillStyle = "rgba(8, 12, 22, 0.75)";
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(footerX - Math.round(6 * scale), footerY, footerWidth + Math.round(12 * scale), footerHeight, Math.round(3 * scale));
  } else {
    ctx.rect(footerX - Math.round(6 * scale), footerY, footerWidth + Math.round(12 * scale), footerHeight);
  }
  ctx.fill();

  ctx.strokeStyle = "rgba(135, 152, 190, 0.2)";
  ctx.lineWidth = Math.max(1, Math.round(1 * scale));
  ctx.stroke();

  ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
  ctx.textBaseline = "middle";
  ctx.fillText(footerText, footerX, footerY + footerHeight / 2);

  ctx.restore();
  return sourceCanvas;
}

    const onCapture = (event: Event) => {
      const customEvent = event as CustomEvent<{
        mode: "download" | "copy";
        filename: string;
        symbol?: string;
        timeframe?: string;
        onComplete?: (success: boolean, message?: string) => void;
      }>;
      const captured = captureRef.current;
      if (!captured.active) return;
      if (!chartRef.current || !captured.ready) {
        customEvent.detail?.onComplete?.(false, "Chart is not ready for capture");
        return;
      }
      try {
        const rawCanvas = chartRef.current.takeScreenshot();
        const canvas = applyZTerminalWatermark(
          rawCanvas,
          `${captured.symbol} · ${captured.provider} · ${captured.status}`,
          captured.timeframe
        );
        if (customEvent.detail.mode === "download") {
          const dataUrl = canvas.toDataURL("image/png");
          const filename = `zterminal-${captured.provider}-${captured.symbol}-${captured.timeframe}-${new Date().toISOString().slice(0, 10)}.png`;
          if (isTauriRuntime()) {
            void saveBinaryExportFile(filename, dataUrl)
              .then((saved) => {
                if (saved === true) {
                  customEvent.detail.onComplete?.(true, "Chart downloaded as PNG");
                } else {
                  customEvent.detail.onComplete?.(false, "Chart export cancelled");
                }
              })
              .catch((err: any) => {
                customEvent.detail.onComplete?.(false, err?.message || "Failed to save chart PNG");
              });
          } else {
            const a = document.createElement("a");
            a.href = dataUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            customEvent.detail.onComplete?.(true, "Chart downloaded as PNG");
          }
        } else if (customEvent.detail.mode === "copy") {
          canvas.toBlob(async (blob) => {
            if (!blob) {
              customEvent.detail.onComplete?.(false, "Failed to render chart image blob");
              return;
            }
            try {
              if (navigator.clipboard && window.ClipboardItem) {
                await navigator.clipboard.write([
                  new ClipboardItem({ "image/png": blob })
                ]);
                customEvent.detail.onComplete?.(true, "Chart copied to clipboard");
              } else {
                customEvent.detail.onComplete?.(false, "Clipboard copy not supported in this browser");
              }
            } catch (err: any) {
              customEvent.detail.onComplete?.(false, err?.message || "Failed to copy image to clipboard");
            }
          }, "image/png");
        }
      } catch (err: any) {
        customEvent.detail.onComplete?.(false, err?.message || "Failed to take chart screenshot");
      }
    };
    window.addEventListener("zterminal:capture-chart", onCapture);
    const onRefresh = () => setHistoryRetryNonce(n => n + 1);
    window.addEventListener("zterminal:refresh-chart", onRefresh);

    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      window.removeEventListener("zterminal:capture-chart", onCapture);
      window.removeEventListener("zterminal:refresh-chart", onRefresh);
      resizeObserver.disconnect();
      markerPlugin.current?.detach(); markerPlugin.current = null;
      seriesMetaRef.current = null;
      chart.remove(); chartRef.current = null; seriesRef.current = null; volumeSeriesRef.current = null; drawingPrimitiveRef.current = null; bigTradesPrimitiveRef.current = null; openLevelsPrimitiveRef.current = null; heatmapPrimitiveRef.current = null; footprintPrimitiveRef.current = null; liquidationsPrimitiveRef.current = null; gexLevelsPrimitiveRef.current = null; optionsFlowPrimitiveRef.current = null; indicatorSeriesRef.current.clear(); overlaySubSeriesRef.current.clear();
    };
  }, [chartInstanceKey, useSvgFallback]);

  // Pan left near the loaded boundary, or explicitly request one older page.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || snapshot || historyIdentity !== historyKey) return;
    const controller = new AbortController();
    let active = true, pending = false, ended = false;
    let pages = 0, failedCutoff: number | null = null;
    let previousFrom: number | null = null;
    const loadOlder = async (manual = false) => {
      const current = barsRef.current;
      if (!active || pending || ended || !current.length) return;
      if (current.length >= 12000 || pages >= 20) { ended = true; setHistoryEnd(true); setPageMessage("Chart session limit: 12,000 candles or 20 older pages. Reload to start a new window."); return; }
      const cutoff = current[0].t;
      if (cutoff <= 0) { ended = true; setHistoryEnd(true); setPageMessage("Reached the beginning of supported UTC history."); return; }
      if (!manual && failedCutoff === cutoff) return;
      pending = true; pages++; setPaging(true); setPageMessage(null);
      try {
        const result = await fetchChartBars(symbol, timeframe, cutoff, Math.min(600, 12000 - current.length), isAggregated, provider, controller.signal);
        if (!active) return;
        if (!result.bars.length) { ended = true; setHistoryEnd(true); setPageMessage("No earlier candles available from this venue."); return; }
        const latest = barsRef.current;
        if (!latest.length || latest[0].t !== cutoff) return;
        pageViewRef.current = chart.timeScale().getVisibleRange();
        setBars(previous => previous[0]?.t === cutoff ? prependChartHistory(previous, result.bars).slice(-12000) : previous);
        setPageMessage(result.gapCount ? `Earlier page has ${result.gapCount} missing candles; no padding applied.` : null);
      } catch (error) {
        failedCutoff = cutoff;
        if (active) setPageMessage(`Earlier history unavailable: ${error instanceof Error ? error.message : "request failed"}`);
      } finally { pending = false; if (active) setPaging(false); }
    };
    loadOlderRef.current = () => { void loadOlder(true); };
    const onRange = (range: { from: number; to: number } | null) => {
      if (!range) return;
      const movedLeft = previousFrom !== null && range.from < previousFrom;
      previousFrom = range.from;
      if (movedLeft && range.from < 40 && !pageViewRef.current) void loadOlder();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    return () => { active = false; controller.abort(); loadOlderRef.current = null; chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange); };
  }, [historyIdentity, historyKey, provider, symbol, timeframe, snapshot]);

  // Sync settings when they change
  useEffect(() => {
    settingsRef.current = settings;
    if (chartRef.current) {
      try {
        chartRef.current.applyOptions(lightweightChartOptions(settings, themeColors().axisText, fontSize));
        const width = chartContainerRef.current?.clientWidth ?? 0;
        chartRef.current.applyOptions({ timeScale: { rightOffset: width < 640 ? Math.min(5, settings.futureBars) : settings.futureBars } });
      } catch (cause) {
        setRenderError(`Chart options update failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
  }, [settings, fontSize, chartInstanceKey, useSvgFallback]);

  // Apply main series type
  useEffect(() => {
    if (!chartRef.current) return;
    const chart = chartRef.current;

    if (seriesRef.current) {
      if (markPriceLineRef.current) {
        seriesRef.current.removePriceLine(markPriceLineRef.current);
        markPriceLineRef.current = null;
      }
      markerPlugin.current?.detach();
      markerPlugin.current = null;
      chart.removeSeries(seriesRef.current);
    }

    if (chartType === "candles") {
      seriesRef.current = chart.addSeries(CandlestickSeries, {
        upColor: settings.candleUpColor, downColor: settings.candleDownColor,
      });
    } else if (chartType === "bars") {
      seriesRef.current = chart.addSeries(BarSeries, {
        upColor: settings.candleUpColor,
        downColor: settings.candleDownColor,
      });
    } else if (chartType === "line") {
      seriesRef.current = chart.addSeries(LineSeries, {
        color: themeColors().mdata,
        lineWidth: 2,
      });
    } else if (chartType === "area") {
      seriesRef.current = chart.addSeries(AreaSeries, {
        lineColor: themeColors().mdata,
        topColor: "rgba(63,169,201,0.4)",
        bottomColor: "rgba(63,169,201,0.0)",
        lineWidth: 2,
      });
    }
    const mainSeries = seriesRef.current;
    if (!mainSeries) return;
    const drawingPrimitive = new DrawingPrimitive();
    mainSeries.attachPrimitive(drawingPrimitive);
    drawingPrimitiveRef.current = drawingPrimitive;
    const bigTradesPrimitive = new BigTradesPrimitive(setHoveredBigTrade);
    mainSeries.attachPrimitive(bigTradesPrimitive);
    bigTradesPrimitiveRef.current = bigTradesPrimitive;
    const volumeProfilePrimitive = new VolumeProfilePrimitive();
    mainSeries.attachPrimitive(volumeProfilePrimitive);
    volumeProfilePrimitiveRef.current = volumeProfilePrimitive;
    const openLevelsPrimitive = new OpenLevelsPrimitive();
    mainSeries.attachPrimitive(openLevelsPrimitive);
    openLevelsPrimitiveRef.current = openLevelsPrimitive;
    const heatmapPrimitive = new LiquidityHeatmapPrimitive();
    mainSeries.attachPrimitive(heatmapPrimitive);
    heatmapPrimitiveRef.current = heatmapPrimitive;
    const footprintPrimitive = new FootprintPrimitive();
    mainSeries.attachPrimitive(footprintPrimitive);
    footprintPrimitiveRef.current = footprintPrimitive;
    const liquidationsPrimitive = new LiquidationsPrimitive();
    mainSeries.attachPrimitive(liquidationsPrimitive);
    liquidationsPrimitiveRef.current = liquidationsPrimitive;
    const gexLevelsPrimitive = new GexLevelsPrimitive();
    mainSeries.attachPrimitive(gexLevelsPrimitive);
    gexLevelsPrimitiveRef.current = gexLevelsPrimitive;
    const optionsFlowPrimitive = new OptionsFlowPrimitive(setHoveredOptionPrint);
    mainSeries.attachPrimitive(optionsFlowPrimitive);
    optionsFlowPrimitiveRef.current = optionsFlowPrimitive;
    seriesMetaRef.current = null;
  }, [chartType, chartInstanceKey, useSvgFallback]);

  useEffect(() => {
    gexLevelsPrimitiveRef.current?.setProfile(
      activeGexWallsSettings && optionsUnderlying && effectiveReplayIndex == null && !snapshot ? gexProfile : null,
      activeGexWallsSettings && optionsUnderlying && effectiveReplayIndex == null && !snapshot ? activeGexWallsSettings : null,
    );
  }, [activeGexWallsSettings, optionsUnderlying, gexProfile, effectiveReplayIndex, snapshot, chartType]);

  useEffect(() => {
    optionsFlowPrimitiveRef.current?.setPrints(
      activeOptionsFlowSettings && optionsUnderlying && effectiveReplayIndex == null && !snapshot ? optionFlowPrints : [],
      activeOptionsFlowSettings && optionsUnderlying && effectiveReplayIndex == null && !snapshot ? activeOptionsFlowSettings : null,
      timeframe,
    );
  }, [activeOptionsFlowSettings, optionsUnderlying, optionFlowPrints, effectiveReplayIndex, snapshot, timeframe, chartType]);

  useEffect(() => {
    heatmapPrimitiveRef.current?.setFrames(
      activeHeatmap && depthReady && effectiveReplayIndex == null && !snapshot ? (observation?.frames ?? []) : [],
      activeHeatmap && depthReady && effectiveReplayIndex == null && !snapshot,
      timeframe,
    );
  }, [activeHeatmap, depthReady, effectiveReplayIndex, snapshot, observation, timeframe, chartType]);

  useEffect(() => {
    if (!activeFootprintSettings || !flowReady || effectiveReplayIndex != null || snapshot || !observedTrades.length || !Number.isFinite(contract.tickSize) || contract.tickSize <= 0) {
      setFootprintCandles([]);
      return;
    }
    let cancelled = false;
    void computeFootprintCandlesAsync(
      observedTrades,
      intervalMs(timeframe),
      contract.tickSize * activeFootprintSettings.tickGrouping,
      activeFootprintSettings.imbalanceRatio,
    ).then(candles => {
      if (!cancelled) setFootprintCandles(candles);
    }).catch(() => {
      if (!cancelled) setFootprintCandles([]);
    });
    return () => { cancelled = true; };
  }, [activeFootprintSettings, flowReady, effectiveReplayIndex, snapshot, observedTrades, timeframe, contract.tickSize]);

  useEffect(() => {
    footprintPrimitiveRef.current?.setCandles(footprintCandles, activeFootprintSettings, timeframe);
  }, [footprintCandles, activeFootprintSettings, timeframe, chartType]);

  useEffect(() => {
    liquidationsPrimitiveRef.current?.setLiquidations(
      activeLiquidationsSettings && effectiveReplayIndex == null && !snapshot ? liquidations : [],
      activeLiquidationsSettings && effectiveReplayIndex == null && !snapshot ? activeLiquidationsSettings : null,
      timeframe,
    );
  }, [activeLiquidationsSettings, liquidations, effectiveReplayIndex, snapshot, timeframe, chartType]);

  // Synced Lightweight Charts v5 sub-panes for CVD & Delta, Open Interest, and Funding Rate
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const subMap = overlaySubSeriesRef.current;
    const keepKeys = new Set<string>();
    const activeStudyPaneCount = new Set(
      (indicatorInstances ?? []).filter(s => s.enabled && s.paneId !== "price" && s.kind !== "volume" && s.kind !== "profile").map(s => s.id),
    ).size;
    let nextPane = (indicators.volume ? 2 : 1) + activeStudyPaneCount;

    const ensureSub = <T extends "histogram" | "line" | "area">(key: string, kind: T, paneIndex: number, options: Record<string, unknown>) => {
      keepKeys.add(key);
      let s = subMap.get(key);
      if (!s) {
        s = kind === "histogram"
          ? chart.addSeries(HistogramSeries, options as any, paneIndex)
          : kind === "area"
            ? chart.addSeries(AreaSeries, options as any, paneIndex)
            : chart.addSeries(LineSeries, options as any, paneIndex);
        subMap.set(key, s);
      } else {
        s.applyOptions(options as any);
        s.moveToPane(paneIndex);
      }
      return s;
    };

    if (activeCvd && effectiveReplayIndex == null && !snapshot) {
      const paneIdx = nextPane++;
      const stepMs = intervalMs(timeframe);
      const buckets = new Map<number, number>();
      for (const t of observedTrades) {
        const b = Math.floor(t.timestamp / stepMs) * stepMs;
        buckets.set(b, (buckets.get(b) ?? 0) + (t.side === "buy" ? t.quantity : -t.quantity));
      }
      const sorted = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
      let cum = 0;
      const deltaData = sorted.map(([t, d]) => ({
        time: (t / 1000) as Time,
        value: d,
        color: d >= 0 ? "rgba(52, 211, 153, 0.72)" : "rgba(251, 113, 133, 0.72)",
      }));
      const cvdData = sorted.map(([t, d]) => {
        cum += d;
        return { time: (t / 1000) as Time, value: cum };
      });
      ensureSub("cvd:delta", "histogram", paneIdx, { priceScaleId: "cvd-delta", priceLineVisible: false, lastValueVisible: false, title: "Δ" }).setData(deltaData as any);
      ensureSub("cvd:line", "line", paneIdx, { color: "#38bdf8", lineWidth: 2, priceScaleId: "cvd", priceLineVisible: false, lastValueVisible: true, title: "CVD" }).setData(cvdData as any);
    }

    if (activeOpenInterest && effectiveReplayIndex == null && !snapshot) {
      const paneIdx = nextPane++;
      const seen = new Map<number, number>();
      for (const d of derivativesHistory) {
        if (d.openInterest != null && Number.isFinite(d.openInterest)) {
          seen.set(Math.floor(d.timestamp / 1000), d.openInterest);
        }
      }
      const oiData = [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as Time, value }));
      ensureSub("deriv:oi", "area", paneIdx, {
        lineColor: "#a78bfa",
        topColor: "rgba(167, 139, 250, 0.30)",
        bottomColor: "rgba(167, 139, 250, 0.02)",
        lineWidth: 2,
        priceScaleId: "oi",
        priceLineVisible: false,
        lastValueVisible: true,
        title: "OI",
      }).setData(oiData as any);
    }

    if (activeFundingRate && effectiveReplayIndex == null && !snapshot) {
      const paneIdx = nextPane++;
      const seen = new Map<number, number>();
      for (const d of derivativesHistory) {
        if (d.fundingRate != null && Number.isFinite(d.fundingRate)) {
          seen.set(Math.floor(d.timestamp / 1000), d.fundingRate * 10_000);
        }
      }
      const frData = [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({
        time: time as Time,
        value,
        color: value >= 0 ? "rgba(52, 211, 153, 0.78)" : "rgba(251, 113, 133, 0.78)",
      }));
      ensureSub("deriv:funding", "histogram", paneIdx, {
        priceScaleId: "funding",
        priceLineVisible: false,
        lastValueVisible: true,
        title: "Fund bps",
      }).setData(frData as any);
    }

    for (const [key, series] of subMap) {
      if (!keepKeys.has(key)) {
        try { chart.removeSeries(series); } catch { /* Chart may already be disposed. */ }
        subMap.delete(key);
      }
    }
  }, [activeCvd, activeOpenInterest, activeFundingRate, observedTrades, derivativesHistory, indicatorInstances, indicators.volume, effectiveReplayIndex, snapshot, timeframe]);

  useEffect(() => { volumeProfilePrimitiveRef.current?.setProfile(volumeProfile, contract.tickSize); }, [volumeProfile, contract.tickSize, chartType]);

  useEffect(() => {
    if (!activeOpenLevelsSettings || !availableBars.length) {
      setOpenLevels([]);
      return;
    }
    let cancelled = false;
    const offsetMinutes = timezone === "Asia/Dubai" ? 240 : timezone === "Asia/Tokyo" ? 540 : 0;
    void computeOpenLevelsAsync(availableBars, offsetMinutes).then(levels => {
      if (!cancelled) setOpenLevels(levels);
    });
    return () => { cancelled = true; };
  }, [activeOpenLevelsSettings, availableBars, timezone]);

  useEffect(() => {
    openLevelsPrimitiveRef.current?.setLevels(openLevels, activeOpenLevelsSettings);
  }, [openLevels, activeOpenLevelsSettings, chartType]);

  useEffect(() => {
    if (Number.isFinite(contract.tickSize) && contract.tickSize > 0) seriesRef.current?.applyOptions({ priceFormat: { type: "price", minMove: contract.tickSize } });
    else seriesRef.current?.applyOptions({ priceFormat: { type: "custom", formatter: value => String(value) } });
  }, [chartType, contract.tickSize]);

  useEffect(() => {
    const onBackfill = () => setBackfillNonce(n => n + 1);
    window.addEventListener("zterminal:backfill-big-orders", onBackfill);
    return () => window.removeEventListener("zterminal:backfill-big-orders", onBackfill);
  }, []);

  // Report live candle history scope & status so FeedInspector separates Candles vs Trades vs Depth.
  useEffect(() => {
    if (!onHistoryMeta) return;
    const venueScope = snapshot
      ? `${(snapshotContract?.exchange ?? "ARCHIVE").toUpperCase()} archive`
      : isAggregated
        ? "4-venue candles (Gate/Binance/Bybit/OKX)"
        : `${tradeVenueLabel(provider)} candles`;
    const status = snapshot
      ? "HISTORICAL"
      : loading
        ? "SYNCING"
        : err && !bars.length
          ? "UNAVAILABLE"
          : activeHistory?.dataStatus ?? (bars.length ? "HISTORICAL" : "UNAVAILABLE");
    onHistoryMeta({ status, venueScope, barCount: availableBars.length });
  }, [onHistoryMeta, snapshot, snapshotContract?.exchange, isAggregated, provider, loading, err, bars.length, activeHistory?.dataStatus, availableBars.length]);

  // Bounded historical trade backfill for Big Orders / CVD / Footprint on Gate.io & Binance.
  useEffect(() => {
    if (snapshot || (!activeBigTradesSettings && !activeCvd && !activeFootprintSettings)) return;
    if (!observations || !bars.length) return;
    const nativeSymbol = contract.verified ? contract.symbol : symbol;
    if (!supportsHistoricalTrades(provider)) {
      setTradeCoverage({
        provider: provider as any,
        symbol: nativeSymbol,
        supported: false,
        granularity: historicalTradeGranularity(provider),
        loading: false,
        earliestMs: null,
        latestMs: null,
        fetchedRanges: [],
        tradeCount: 0,
        error: `Historical trade backfill supports Gate.io and Binance only (not ${tradeVenueLabel(provider)}).`,
        capped: false,
      });
      return;
    }

    const reqKey = `${provider}:${nativeSymbol}:${timeframe}:${backfillNonce}`;
    if (backfillNonce === 0 && lastAutoBackfillKeyRef.current === reqKey) return;
    lastAutoBackfillKeyRef.current = reqKey;

    let fromMs = bars[0].t;
    let toMs = bars[bars.length - 1].t + intervalMs(timeframe);
    try {
      const range = chartRef.current?.timeScale().getVisibleRange();
      if (range && typeof range.from === "number" && typeof range.to === "number" && range.to > range.from) {
        const span = (range.to - range.from) * 1000;
        const margin = Math.max(intervalMs(timeframe), span * 0.1);
        fromMs = Math.max(bars[0].t, range.from * 1000 - margin);
        toMs = Math.min(Date.now(), range.to * 1000 + margin);
      }
    } catch { /* Fall back to bounded recent tail. */ }
    // Keep automatic backfill tightly bounded to at most 4 hours so exchanges stay fast and friendly.
    const maxSpanMs = 4 * 60 * 60 * 1000;
    if (toMs - fromMs > maxSpanMs) fromMs = toMs - maxSpanMs;
    toMs = Math.min(Date.now(), toMs);
    if (toMs <= fromMs) return;

    const controller = new AbortController();
    setTradeCoverage(prev => ({
      provider,
      symbol: nativeSymbol,
      supported: true,
      granularity: historicalTradeGranularity(provider),
      loading: true,
      earliestMs: prev?.provider === provider ? prev.earliestMs : null,
      latestMs: prev?.provider === provider ? prev.latestMs : null,
      fetchedRanges: prev?.provider === provider ? prev.fetchedRanges : [],
      tradeCount: prev?.provider === provider ? prev.tradeCount : 0,
      error: null,
      capped: false,
    }));

    void backfillHistoricalTrades(provider, nativeSymbol, fromMs, toMs, {
      signal: controller.signal,
      skipCache: backfillNonce > 0,
      maxPages: 4,
      maxTrades: 4_000,
    }).then(result => {
      if (controller.signal.aborted) return;
      if (result.trades.length > 0) {
        observations.ingestHistoricalTrades(result.trades);
      }
      setTradeCoverage(result.coverage);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setTradeCoverage(prev => ({
        provider,
        symbol: nativeSymbol,
        supported: true,
        granularity: historicalTradeGranularity(provider),
        loading: false,
        earliestMs: prev?.provider === provider ? prev.earliestMs : null,
        latestMs: prev?.provider === provider ? prev.latestMs : null,
        fetchedRanges: prev?.provider === provider ? prev.fetchedRanges : [],
        tradeCount: prev?.provider === provider ? prev.tradeCount : 0,
        error: error instanceof Error ? error.message : String(error),
        capped: false,
      }));
    });

    return () => { controller.abort(); };
  }, [snapshot, activeBigTradesSettings, activeCvd, activeFootprintSettings, observations, bars.length, provider, contract.verified, contract.symbol, symbol, timeframe, backfillNonce]);

  const bigOrdersEval = useMemo(() => {
    if (!activeBigTradesSettings) return null;
    if (snapshot || !observations) {
      return {
        clusters: [] as BigTradeCluster[],
        resolvedThreshold: activeBigTradesSettings.minimumNotional,
        inputTradeCount: 0,
        coverage: evaluateBigOrdersCoverage({
          provider,
          visibleFrom: availableBars[0]?.t ?? null,
          visibleTo: availableBars.length ? availableBars[availableBars.length - 1].t + intervalMs(timeframe) : null,
          coverage: null,
          matchedCount: 0,
          tradeCount: 0,
          resolvedThreshold: activeBigTradesSettings.minimumNotional,
          isReplay: effectiveReplayIndex != null,
          isSnapshot: Boolean(snapshot),
        }),
      };
    }

    const replayFromMs = effectiveReplayIndex != null ? (availableBars[0]?.t ?? null) : null;
    const replayCutoffMs = effectiveReplayIndex != null && availableBars.length
      ? availableBars[availableBars.length - 1].t + intervalMs(timeframe)
      : null;

    const result = observations.bigTradesArchive(contract.tickSize, activeBigTradesSettings, {
      fromMs: replayFromMs ?? undefined,
      cutoffMs: replayCutoffMs ?? undefined,
      observation,
    });

    const combined = observations.getCombinedTrades(observation);
    const effectiveEarliest = combined[0]?.timestamp ?? tradeCoverage?.earliestMs ?? null;
    const effectiveLatest = combined.at(-1)?.timestamp ?? tradeCoverage?.latestMs ?? null;
    const derivedCoverage: VenueTradeCoverage | null = combined.length > 0 || tradeCoverage
      ? {
          provider: (tradeCoverage?.provider ?? provider) as any,
          symbol: tradeCoverage?.symbol ?? contract.symbol,
          supported: tradeCoverage?.supported ?? supportsHistoricalTrades(provider),
          granularity: tradeCoverage?.granularity ?? historicalTradeGranularity(provider),
          loading: Boolean(tradeCoverage?.loading),
          earliestMs: effectiveEarliest,
          latestMs: effectiveLatest,
          fetchedRanges: tradeCoverage?.fetchedRanges ?? [],
          tradeCount: combined.length,
          error: tradeCoverage?.error ?? null,
          capped: Boolean(tradeCoverage?.capped),
        }
      : null;

    const coverage = evaluateBigOrdersCoverage({
      provider,
      visibleFrom: replayFromMs ?? (availableBars[0]?.t ?? null),
      visibleTo: replayCutoffMs ?? (availableBars.length ? availableBars[availableBars.length - 1].t + intervalMs(timeframe) : null),
      coverage: derivedCoverage,
      matchedCount: result.clusters.length,
      tradeCount: result.inputTradeCount,
      resolvedThreshold: result.resolvedThreshold,
      isReplay: effectiveReplayIndex != null,
      isSnapshot: false,
    });

    return {
      clusters: result.clusters,
      resolvedThreshold: result.resolvedThreshold,
      inputTradeCount: result.inputTradeCount,
      coverage,
    };
  }, [activeBigTradesSettings, snapshot, observations, observation, contract.tickSize, contract.symbol, provider, availableBars, timeframe, effectiveReplayIndex, tradeCoverage]);

  useEffect(() => {
    onBigOrdersCoverage?.(bigOrdersEval?.coverage ?? null, bigOrdersEval?.resolvedThreshold ?? null);
  }, [onBigOrdersCoverage, bigOrdersEval]);

  useEffect(() => {
    const primitive = bigTradesPrimitiveRef.current;
    if (!primitive) return;
    primitive.setClusters(
      activeBigTradesSettings && bigOrdersEval ? bigOrdersEval.clusters : [],
      activeBigTradesSettings,
      timeframe,
    );
  }, [activeBigTradesSettings, bigOrdersEval, chartType, timeframe]);

  useEffect(() => { setHoveredBigTrade(null); }, [provider, symbol, activeBigTradesSettings]);

  useEffect(() => {
    const replayCursor = effectiveReplayIndex == null ? undefined : bars[effectiveReplayIndex]?.t;
    const visible = drawings.filter(drawing => isDrawingVisible(drawing, timeframe, replayCursor));
    visibleDrawingsRef.current = visible;
    const drawingPreview = drawingPreviewRef.current;
    if (chartRef.current && seriesRef.current) {
      const len = availableBars.length;
      const firstT = len ? availableBars[0].t : -1;
      const lastT = len ? availableBars[len - 1].t : -1;
      if (
        !barTimesRef.current ||
        barTimesRef.current.length !== len ||
        barTimesRef.current.firstT !== firstT ||
        barTimesRef.current.lastT !== lastT
      ) {
        barTimesRef.current = { length: len, firstT, lastT, times: availableBars.map(bar => bar.t) };
      }
      drawingCoordinatesRef.current = createDrawingCoordinates(chartRef.current, seriesRef.current, barTimesRef.current.times, intervalMs(timeframe));
      drawingPrimitiveRef.current?.setCoordinates(drawingCoordinatesRef.current);
    }
    drawingPrimitiveRef.current?.setDrawings(drawingPreview ? [...visible.filter(drawing => drawing.id !== drawingPreview.id), drawingPreview] : visible, selectedDrawingId);
    return () => {
      drawingCoordinatesRef.current = null;
      drawingPrimitiveRef.current?.setCoordinates(null);
    };
  }, [availableBars, bars, chartInstanceKey, chartType, drawings, effectiveReplayIndex, selectedDrawingId, timeframe, useSvgFallback]);

  useEffect(() => {
    if (!seriesRef.current) return;
    if (chartType === "candles") seriesRef.current.applyOptions({ upColor: settings.candleUpColor, downColor: settings.candleDownColor, borderVisible: settings.showCandleBorders, borderUpColor: settings.candleBorderUpColor, borderDownColor: settings.candleBorderDownColor, wickVisible: settings.showCandleWicks, wickUpColor: settings.candleWickUpColor, wickDownColor: settings.candleWickDownColor, priceLineVisible: settings.showPriceLine });
    else if (chartType === "bars") seriesRef.current.applyOptions({ upColor: settings.candleUpColor, downColor: settings.candleDownColor, priceLineVisible: settings.showPriceLine });
    else if (chartType === "line") seriesRef.current.applyOptions({ color: themeColors().mdata, priceLineVisible: settings.showPriceLine });
    else seriesRef.current.applyOptions({ lineColor: themeColors().mdata, priceLineVisible: settings.showPriceLine });
  }, [chartType, settings]);

  // Setup Volume series
  useEffect(() => {
    if (!chartRef.current) return;
    
    if (indicators.volume) {
      if (!volumeSeriesRef.current) {
        volumeSeriesRef.current = chartRef.current.addSeries(HistogramSeries, {
          color: "#26a69a",
          priceFormat: { type: "volume" },
          priceScaleId: "right",
          priceLineVisible: false,
          lastValueVisible: false,
        }, 1);
        seriesMetaRef.current = null;
      }
    } else if (volumeSeriesRef.current) {
      chartRef.current.removeSeries(volumeSeriesRef.current);
      volumeSeriesRef.current = null;
      seriesMetaRef.current = null;
    }
  }, [indicators.volume, chartInstanceKey, useSvgFallback]);

  useEffect(() => {
    if (!chartRef.current) return;
    applyVolumePaneLayout(chartRef.current, volumePaneHeight);
  }, [indicators.volume, volumePaneHeight, chartInstanceKey, useSvgFallback]);

  useEffect(() => {
    if (!seriesRef.current) return;
    if (markPriceLineRef.current) {
      seriesRef.current.removePriceLine(markPriceLineRef.current);
      markPriceLineRef.current = null;
    }
    if (effectiveReplayIndex != null || snapshot || !availableBars.length || markPrice == null || !Number.isFinite(markPrice)) return;
    markPriceLineRef.current = seriesRef.current.createPriceLine({ price: markPrice, color: themeColors().mdata, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "MARK" });
    return () => {
      if (seriesRef.current && markPriceLineRef.current) seriesRef.current.removePriceLine(markPriceLineRef.current);
      markPriceLineRef.current = null;
    };
  }, [chartType, markPrice, effectiveReplayIndex, snapshot, availableBars.length]);

  // Feed data to chart (incremental series.update() on live ticks; setData() only on resets)
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !seriesRef.current) return;
    latestBarsRef.current = availableBars;
    if (!availableBars.length) {
      seriesMetaRef.current = null;
      pendingIndicatorResetRef.current = null;
      indicatorEpochRef.current += 1;
      seriesRef.current.setData([]);
      volumeSeriesRef.current?.setData([]);
      for (const series of indicatorSeriesRef.current.values()) series.setData([]);
      setStudyWarnings(current => current.length ? [] : current);
      return;
    }

    const legacy = [
      ...(indicators.vwap ? [createStudy("vwap", "legacy-vwap")] : []),
      ...(indicators.ema20 ? [createStudy("ema20", "legacy-ema20")] : []),
      ...(indicators.ema50 ? [createStudy("ema50", "legacy-ema50")] : []),
      ...(indicators.customStudies ?? []).map(study => migrateStudy({ ...study, presetId: study.kind === "ema" && study.period === 50 ? "ema50" : study.kind === "ema" ? "ema20" : study.kind === "sma" ? "sma20" : study.kind === "wma" ? "wma20" : study.kind === "vwma" ? "vwma20" : study.kind === "bollinger" ? "bollinger20" : study.kind === "donchian" ? "donchian20" : "vwap" })).filter((study): study is IndicatorInstance => study !== null),
    ];
    const activeStudies = (indicatorInstances ?? legacy).filter(study => {
      const timeframeVisible = study.visibility.timeframes === "all" || study.visibility.timeframes.includes(timeframe);
      if (!study.enabled || !timeframeVisible || study.kind === "volume" || study.kind === "profile") return false;
      if (study.kind === "python") {
        const binding = pythonBindings.find(item => item.study.id === study.id);
        return Boolean(binding?.valid);
      }
      return true;
    });

    const studySignature = activeStudies.map(study => {
      const binding = study.kind === "python" ? pythonBindings.find(item => item.study.id === study.id) : undefined;
      const evalRev = binding?.evaluation?.artifact.revision ?? "";
      return `${study.id}:${study.kind}:${JSON.stringify(study.inputs)}:${study.paneId}:${study.priceScaleId}:${evalRev}:${study.outputs.map(o => `${o.id}:${o.visible}:${o.color}:${o.width}:${o.lineStyle}:${o.plot}`).join(",")}`;
    }).join("|");

    const renderKey = `${historyKey}|${chartType}|${timeframe}|${timezone}|${settings.candleUpColor}|${settings.candleDownColor}|${indicators.volume ? 1 : 0}|${studySignature}`;
    const delta = pageViewRef.current ? "reset" : classifySeriesDelta(seriesMetaRef.current, availableBars, renderKey);

    if (delta === "noop") return;

    const paneIndexByStudy = new Map<string, number>();
    let nextIndicatorPane = indicators.volume ? 2 : 1;
    for (const study of activeStudies) {
      if (study.paneId !== "price") {
        paneIndexByStudy.set(study.id, nextIndicatorPane++);
      }
    }

    const ensureOutputSeries = (study: IndicatorInstance, output: IndicatorInstance["outputs"][number]) => {
      const key = `${study.id}:${output.id}`;
      let series = indicatorSeriesRef.current.get(key);
      const paneIndex = study.paneId === "price" ? 0 : (paneIndexByStudy.get(study.id) ?? (indicators.volume ? 2 : 1));
      const common = {
        color: output.color,
        lineWidth: output.width as 1 | 2 | 3 | 4,
        lineStyle: output.lineStyle === "dashed" ? LineStyle.Dashed : output.lineStyle === "dotted" ? LineStyle.Dotted : LineStyle.Solid,
        priceScaleId: study.priceScaleId === "indicator" ? key : study.priceScaleId,
        priceLineVisible: false,
        lastValueVisible: true,
      };
      if (!series) {
        series = output.plot === "histogram"
          ? chart.addSeries(HistogramSeries, common, paneIndex)
          : output.plot === "area"
            ? chart.addSeries(AreaSeries, { ...common, lineColor: output.color, topColor: `${output.color}55`, bottomColor: `${output.color}05` }, paneIndex)
            : chart.addSeries(LineSeries, { ...common, crosshairMarkerVisible: false }, paneIndex);
        indicatorSeriesRef.current.set(key, series);
      } else {
        series.applyOptions(common);
        series.moveToPane(paneIndex);
      }
      return { key, series };
    };

    if (delta === "update" || delta === "append") {
      const tail = availableBars[availableBars.length - 1];
      const tailTime = (tail.t / 1000) as Time;
      if (chartType === "candles" || chartType === "bars") {
        seriesRef.current.update({ time: tailTime, open: tail.o, high: tail.h, low: tail.l, close: tail.c });
      } else {
        seriesRef.current.update({ time: tailTime, value: tail.c });
      }
      if (volumeSeriesRef.current && indicators.volume) {
        volumeSeriesRef.current.update({
          time: tailTime,
          value: tail.v,
          color: tail.c >= tail.o ? `${settings.candleUpColor}48` : `${settings.candleDownColor}48`,
        });
      }

      const warnings: string[] = [];
      if (pendingIndicatorResetRef.current === null) {
        for (const study of activeStudies) {
          if (study.kind === "python") continue;
          try {
            const tailValues = evaluateIndicatorTail(study, availableBars, timezone);
            for (const output of study.outputs) {
              if (!output.visible) continue;
              const point = tailValues.find(item => item.id === output.id);
              const series = indicatorSeriesRef.current.get(`${study.id}:${output.id}`);
              if (series && point && point.value != null && Number.isFinite(point.value)) {
                series.update({ time: tailTime, value: point.value } as any);
              }
            }
          } catch (error) {
            warnings.push(`${study.name}: ${(error as Error).message}`);
          }
        }
      }
      if (warnings.length) {
        setStudyWarnings(current => current.length === warnings.length && current.every((v, i) => v === warnings[i]) ? current : warnings);
      }
      seriesMetaRef.current = buildSeriesRenderMeta(renderKey, availableBars);
      return;
    }

    // Full reset path
    try {
      const timeData = availableBars.map(b => (b.t / 1000) as Time);
      if (chartType === "candles" || chartType === "bars") {
        seriesRef.current.setData(availableBars.map((b, i) => ({
          time: timeData[i],
          open: b.o,
          high: b.h,
          low: b.l,
          close: b.c,
        })));
      } else {
        seriesRef.current.setData(availableBars.map((b, i) => ({
          time: timeData[i],
          value: b.c,
        })));
      }

      if (volumeSeriesRef.current && indicators.volume) {
        volumeSeriesRef.current.setData(availableBars.map((b, i) => ({
          time: timeData[i],
          value: b.v,
          color: b.c >= b.o ? `${settings.candleUpColor}48` : `${settings.candleDownColor}48`,
        })));
      }
      setRenderError(null);
    } catch (cause) {
      setRenderError(`Failed to render ${availableBars.length.toLocaleString()} candles: ${cause instanceof Error ? cause.message : String(cause)}`);
      return;
    }

    const timeData = availableBars.map(b => (b.t / 1000) as Time);

    const activeOutputs = new Set<string>();
    const warnings: string[] = [];
    const nativeStudies: IndicatorInstance[] = [];

    for (const study of activeStudies) {
      const binding = study.kind === "python" ? pythonBindings.find(item => item.study.id === study.id) : undefined;
      const evaluation = binding?.evaluation;
      if (evaluation) {
        const evaluated = Object.entries(evaluation.outputs).map(([id, output]) => {
          const byTime = new Map(output.points.map(point => [point.time, point.value]));
          return { id, values: availableBars.map(bar => byTime.get(bar.t) ?? null) };
        });
        for (const output of study.outputs) {
          const values = evaluated.find(item => item.id === output.id)?.values;
          if (!output.visible || !values) continue;
          const { key, series } = ensureOutputSeries(study, output);
          series.setData(values.map((value, index) => ({ time: timeData[index], value: value ?? undefined })).filter(item => item.value !== undefined) as any);
          activeOutputs.add(key);
        }
      } else {
        nativeStudies.push(study);
        for (const output of study.outputs) {
          if (!output.visible) continue;
          const { key } = ensureOutputSeries(study, output);
          activeOutputs.add(key);
        }
      }
    }

    for (const [key, series] of indicatorSeriesRef.current) {
      if (!activeOutputs.has(key)) {
        chart.removeSeries(series);
        indicatorSeriesRef.current.delete(key);
      }
    }

    const epoch = ++indicatorEpochRef.current;

    if (!isTauriRuntime()) {
      pendingIndicatorResetRef.current = null;
      for (const study of nativeStudies) {
        let evaluated;
        try {
          evaluated = evaluateIndicator(study, availableBars, timezone);
        } catch (error) {
          warnings.push(`${study.name}: ${(error as Error).message}`);
          continue;
        }
        for (const output of study.outputs) {
          const values = evaluated.find(item => item.id === output.id)?.values;
          if (!output.visible || !values) continue;
          const series = indicatorSeriesRef.current.get(`${study.id}:${output.id}`);
          series?.setData(values.map((value, index) => ({ time: timeData[index], value: value ?? undefined })).filter(item => item.value !== undefined) as any);
        }
      }
      setStudyWarnings(current => current.length === warnings.length && current.every((value, index) => value === warnings[index]) ? current : warnings);
    } else if (nativeStudies.length > 0) {
      pendingIndicatorResetRef.current = epoch;
      const resetBars = availableBars;
      void evaluateIndicatorsAsync(nativeStudies, resetBars, timezone)
        .then(evaluatedMap => {
          if (unmountedRef.current || epoch !== indicatorEpochRef.current) return;
          pendingIndicatorResetRef.current = null;
          for (const study of nativeStudies) {
            const evaluated = evaluatedMap.get(study.id);
            if (!evaluated) continue;
            for (const output of study.outputs) {
              const values = evaluated.find(item => item.id === output.id)?.values;
              if (!output.visible || !values) continue;
              const series = indicatorSeriesRef.current.get(`${study.id}:${output.id}`);
              series?.setData(values.map((value, index) => ({ time: timeData[index], value: value ?? undefined })).filter(item => item.value !== undefined) as any);
            }
          }
          const catchupSlices = getPendingIndicatorCatchupSlices(resetBars, latestBarsRef.current);
          for (const slice of catchupSlices) {
            const sliceTail = slice[slice.length - 1];
            const sliceTime = (sliceTail.t / 1000) as Time;
            for (const study of nativeStudies) {
              try {
                const tailValues = evaluateIndicatorTail(study, slice, timezone);
                for (const output of study.outputs) {
                  if (!output.visible) continue;
                  const point = tailValues.find(item => item.id === output.id);
                  const series = indicatorSeriesRef.current.get(`${study.id}:${output.id}`);
                  if (series && point && point.value != null && Number.isFinite(point.value)) {
                    series.update({ time: sliceTime, value: point.value } as any);
                  }
                }
              } catch {
                /* Preserve populated base series if a concurrent tail slice fails. */
              }
            }
          }
          setStudyWarnings(current => current.length ? [] : current);
        })
        .catch(error => {
          if (unmountedRef.current || epoch !== indicatorEpochRef.current) return;
          pendingIndicatorResetRef.current = null;
          const msg = error instanceof Error ? error.message : String(error);
          setStudyWarnings([msg]);
        });
    } else {
      pendingIndicatorResetRef.current = null;
      setStudyWarnings(current => current.length ? [] : current);
    }

    seriesMetaRef.current = buildSeriesRenderMeta(renderKey, availableBars);
    if (pageViewRef.current) {
      try { chart.timeScale().setVisibleRange(pageViewRef.current); } catch { /* ignore stale range */ }
      pageViewRef.current = null;
    }
  }, [availableBars, chartType, historyKey, indicatorInstances, indicators, pythonBindings, settings.candleUpColor, settings.candleDownColor, timeframe, timezone, chartInstanceKey, useSvgFallback]);

  // Verify the canvas actually painted pixels after bars load into a visible plot container.
  useEffect(() => {
    if (useSvgFallback || !availableBars.length) return;
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    const probe = () => {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          if (cancelled) return;
          const container = chartContainerRef.current;
          if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) return;
          const result = probeCanvasPaint(container);
          if (!result.ok) {
            setRenderError(`Renderer produced blank output (${availableBars.length.toLocaleString()} bars loaded, ${result.width}×${result.height} canvas). ${result.reason ?? ""}`.trim());
          }
        });
      });
    };
    const timer = window.setTimeout(probe, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [availableBars.length, historyKey, chartType, chartInstanceKey, useSvgFallback]);

  useEffect(() => {
    if (!seriesRef.current) return;
    if (!markerPlugin.current) markerPlugin.current = createSeriesMarkers(seriesRef.current, []);
    const tvMarkers = [...(markers ?? [])].filter(marker => availableBars.length && marker.t >= availableBars[0].t && marker.t <= availableBars[availableBars.length - 1].t).sort((a, b) => a.t - b.t).map(m => ({
        time: (m.t / 1000) as Time,
        position: m.side === "buy" ? "belowBar" : "aboveBar",
        color: m.side === "buy" ? themeColors().pos : themeColors().neg,
        shape: m.side === "buy" ? "arrowUp" : "arrowDown",
        text: m.label || "",
      })) as any;
    markerPlugin.current.setMarkers(tvMarkers);
  }, [markers, availableBars, chartType, settings.candleUpColor, settings.candleDownColor, chartInstanceKey, useSvgFallback]);

  useEffect(() => {
    if (!chartRef.current || !normalizedSnapshot.length) return;
    const chart = chartRef.current;
    const applyFocus = () => {
      try {
        if (focusRange && focusRange.to > focusRange.from) {
          let fromIdx = normalizedSnapshot.findIndex(b => b.t >= focusRange.from);
          let toIdx = -1;
          for (let i = normalizedSnapshot.length - 1; i >= 0; i--) {
            if (normalizedSnapshot[i].t <= focusRange.to) {
              toIdx = i;
              break;
            }
          }
          if (fromIdx < 0) fromIdx = 0;
          if (toIdx < 0) toIdx = normalizedSnapshot.length - 1;
          if (fromIdx < toIdx) {
            chart.timeScale().setVisibleLogicalRange({ from: fromIdx, to: toIdx });
            return;
          }
        }
        chart.timeScale().fitContent();
      } catch {
        try { chart.timeScale().fitContent(); } catch { /* ignore */ }
      }
    };
    const raf = requestAnimationFrame(applyFocus);
    return () => cancelAnimationFrame(raf);
  }, [normalizedSnapshot, focusRange, chartInstanceKey, useSvgFallback]);

  const viewState = resolveChartViewState({
    loading,
    barsCount: availableBars.length,
    fetchError: err,
    renderError,
    isArchived: Boolean(snapshot),
    isReplay: effectiveReplayIndex != null,
    dataStatus,
  });

  const resetRenderer = () => {
    setUseSvgFallback(false);
    setRenderError(null);
    setChartInstanceKey(key => key + 1);
  };

  return (
    <div className="relative h-full w-full bg-background" data-chart-state={viewState} onDoubleClick={() => { if (!useSvgFallback) chartRef.current?.timeScale().fitContent(); }}>
      {useSvgFallback ? (
        <SvgCandleFallback
          bars={availableBars}
          markers={markers}
          upColor={settings.candleUpColor}
          downColor={settings.candleDownColor}
          bgColor={settings.backgroundColor}
          focusRange={focusRange}
          onCrosshair={onCrosshair}
          onRetryCanvas={resetRenderer}
        />
      ) : (
        <div ref={chartContainerRef} className="absolute inset-0 z-10" />
      )}
      {hoveredOptionPrint && (
        <div className="pointer-events-none absolute right-3 top-10 z-50 min-w-56 rounded-[6px] border border-amber-400/30 bg-[#0c0e17]/95 px-3 py-2 font-mono text-[10px] shadow-xl backdrop-blur">
          <div className="mb-1 flex items-center justify-between gap-4">
            <span className="font-semibold text-amber-300">
              OPTIONS {hoveredOptionPrint.isBlock ? "· BLOCK" : hoveredOptionPrint.isSweep ? "· SWEEP" : "· FLOW"}
            </span>
            <span className={hoveredOptionPrint.sentiment === "bullish" ? "font-semibold text-emerald-400" : "font-semibold text-rose-400"}>
              {hoveredOptionPrint.sentiment.toUpperCase()}
            </span>
          </div>
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
            <span>Contract</span><span className="text-right text-foreground">{hoveredOptionPrint.instrument}</span>
            <span>Side</span><span className="text-right text-foreground">{hoveredOptionPrint.side.toUpperCase()} {hoveredOptionPrint.contracts} ({hoveredOptionPrint.moneyness})</span>
            <span>Premium</span><span className="text-right text-foreground">{formatCompactUsd(hoveredOptionPrint.premiumUsd)}</span>
            <span>Δ Notional</span><span className="text-right text-foreground">{formatCompactUsd(hoveredOptionPrint.deltaNotionalUsd)}</span>
            <span>IV / DTE</span><span className="text-right text-foreground">{(hoveredOptionPrint.iv * 100).toFixed(1)}% / {hoveredOptionPrint.dteDays.toFixed(1)}d</span>
            <span>Spot</span><span className="text-right text-foreground">${hoveredOptionPrint.indexPrice.toLocaleString()}</span>
          </div>
        </div>
      )}
      {hoveredBigTrade && (
        <div className="pointer-events-none absolute left-3 top-3 z-50 min-w-60 rounded-[6px] border border-[#344b5f] bg-[#10171d]/96 px-3 py-2 font-mono text-[10px] shadow-xl backdrop-blur">
          <div className="mb-1 flex items-center justify-between gap-4 text-foreground">
            <span className="font-semibold tracking-wider text-[#f1f5f9]">
              {hoveredBigTrade.method === "burst_clusters"
                ? `BURST CLUSTER (${hoveredBigTrade.count} prints · ${hoveredBigTrade.windowMs}ms)`
                : hoveredBigTrade.eventGranularity === "aggregate"
                  ? "BATCHED PRINT (AGG)"
                  : "LARGE TRADE"}
            </span>
            <span className={hoveredBigTrade.side === "buy" ? "font-semibold text-emerald-400" : "font-semibold text-rose-400"}>
              {hoveredBigTrade.side.toUpperCase()} {formatCompactUsd(hoveredBigTrade.notional)}
            </span>
          </div>
          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
            <span>Venue</span><span className="text-right text-foreground">{tradeVenueLabel(hoveredBigTrade.provider)}</span>
            <span>Symbol</span><span className="text-right text-foreground">{hoveredBigTrade.symbol}</span>
            <span>{hoveredBigTrade.method === "burst_clusters" ? "VWAP price" : "Price"}</span><span className="text-right text-foreground">{hoveredBigTrade.price.toLocaleString()}</span>
            <span>Quantity</span><span className="text-right text-foreground">{hoveredBigTrade.quantity.toLocaleString()} {hoveredBigTrade.quantityUnit ?? "native units"}</span>
            <span>Quote notional</span><span className="text-right text-foreground">{hoveredBigTrade.notional.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
            <span>Prints</span><span className="text-right text-foreground">{hoveredBigTrade.count}</span>
            <span>First / last</span><span className="text-right text-foreground">{new Date(hoveredBigTrade.firstTimestamp).toLocaleTimeString()} / {new Date(hoveredBigTrade.lastTimestamp).toLocaleTimeString()}</span>
            <span>Chart anchor</span><span className="text-right text-foreground">Containing {timeframe} candle</span>
            <span>Granularity</span><span className="text-right text-foreground">{hoveredBigTrade.eventGranularity === "aggregate" ? "Batched exchange aggregate (aggTrade)" : "Individual exchange print"}</span>
            {hoveredBigTrade.method === "burst_clusters" && (
              <>
                <span>Method</span>
                <span className="text-right text-[#9ac7e5]">
                  Grouped prints ({hoveredBigTrade.windowMs}ms{hoveredBigTrade.priceGroupTicks ? `, ±${hoveredBigTrade.priceGroupTicks} ticks` : ", exact price"}) — not one order
                </span>
              </>
            )}
          </div>
        </div>
      )}
      {onDrawingTool && onSelectDrawing && onCreateDrawing && onUpdateDrawing && onDeleteDrawing && onDuplicateDrawing && (
        <DrawingInteractionLayer
          key={`${symbol}:${timeframe}`}
          tool={drawingTool}
          persistent={persistentDrawing}
          magnet={magnetMode}
          bars={availableBars}
          drawings={drawings}
          scopeKey={`${drawingScopeKey}:${historyKey}`}
          selectedId={selectedDrawingId}
          coordinates={() => drawingCoordinatesRef.current}
          viewport={() => ({ width: chartRef.current?.timeScale().width() ?? 0, height: chartRef.current?.panes()[0]?.getHeight() ?? 0 })}
          projected={() => drawingPrimitiveRef.current?.getProjected() ?? []}
          onTool={onDrawingTool}
          onSelect={onSelectDrawing}
          onCreate={onCreateDrawing}
          onUpdate={onUpdateDrawing}
          onDelete={onDeleteDrawing}
          onDuplicate={onDuplicateDrawing}
          onSnap={point => drawingPrimitiveRef.current?.setSnapTarget(point)}
          onPreview={drawing => {
            drawingPreviewRef.current = drawing;
            const visible = visibleDrawingsRef.current;
            drawingPrimitiveRef.current?.setDrawings(drawing ? [...visible.filter(item => item.id !== drawing.id), drawing] : visible, selectedDrawingId);
          }}
        />
      )}
      {pythonBindings.length > 0 && <div role="status" className="absolute left-2 top-2 z-20 max-w-[60%] bg-panel/95 px-2 py-1 text-[9px]">{pythonBindings.map(({ study, evaluation, valid }) => <p key={study.id}>{valid && evaluation?.dataset ? `${study.name}: saved ${evaluation.dataset.provider}/${evaluation.dataset.symbol}/${evaluation.dataset.timeframe}, revision ${evaluation.artifact.revision}, ${new Date(evaluation.dataset.from).toISOString()} → ${new Date(evaluation.dataset.to).toISOString()}. Matching captured candles only.` : `${study.name}: no matching saved evaluation. Update Helper if needed and re-run Preview for this market, parameters and data range.`}</p>)}</div>}
      {volumeProfile && <div className="absolute bottom-8 left-2 z-20 bg-panel px-2 py-1 text-[9px]">OHLCV profile estimate · all loaded {effectiveReplayIndex == null ? "candles" : "replay-prefix candles"} · 70% value area · volume {activeHistory?.volumeUnit ?? "captured dataset units"}</div>}
      {studyWarnings.length > 0 && <div role="status" className="absolute left-2 top-12 z-20 bg-panel px-2 py-1 text-[9px]">{studyWarnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
      {activeBigTradesSettings && bigOrdersEval && (
        <div
          role="status"
          data-testid="big-orders-status-pill"
          className="absolute bottom-[76px] left-2 z-20 flex max-w-[calc(100%-16px)] flex-wrap items-center gap-2 rounded-[5px] border border-[#344b5f]/85 bg-[#10171d]/92 px-2 py-1 font-mono text-[9.5px] text-[#c4d2de] backdrop-blur-sm"
        >
          <span className="font-semibold text-[#f1f5f9]">
            Big Orders ({activeBigTradesSettings.detectionMode === "burst_clusters" ? `Burst ${activeBigTradesSettings.aggregationWindowMs}ms` : "Large Trades"})
          </span>
          <span className="text-[#9ac7e5]">
            {activeBigTradesSettings.autoThreshold ? `Auto → ${formatCompactUsd(bigOrdersEval.resolvedThreshold)}` : `≥ ${formatCompactUsd(activeBigTradesSettings.minimumNotional)}`}
          </span>
          <span className="text-muted-foreground">· {bigOrdersEval.coverage.venueLabel}</span>
          <span className={
            bigOrdersEval.coverage.state === "covered" ? "text-emerald-300" :
            bigOrdersEval.coverage.state === "unavailable" ? "text-rose-300" : "text-amber-300"
          }>
            {bigOrdersEval.coverage.label}
          </span>
          {bigOrdersEval.coverage.earliestMs && bigOrdersEval.coverage.latestMs && (
            <span className="hidden text-[#89a0b4] md:inline">
              {new Date(bigOrdersEval.coverage.earliestMs).toISOString().slice(11, 16)}–{new Date(bigOrdersEval.coverage.latestMs).toISOString().slice(11, 16)} UTC
            </span>
          )}
          {bigOrdersEval.coverage.canBackfill && bigOrdersEval.coverage.state !== "loading" && (
            <button
              type="button"
              onClick={() => setBackfillNonce(n => n + 1)}
              className="rounded border border-[#9ac7e5]/40 bg-[#538bb2]/20 px-1.5 py-0.2 text-[9px] text-[#f1f5f9] hover:bg-[#538bb2]/35"
            >
              Backfill visible
            </button>
          )}
          {bigOrdersEval.coverage.state === "no_trade_history" && effectiveReplayIndex != null && (
            <span className="text-amber-200">No trade archive covers this replay window</span>
          )}
        </div>
      )}
      {marketContext && <MarketContextOverlay context={marketContext} tickSize={contract.tickSize} />}
      
      {replayEnabled && internalReplayIndex != null && (
        <div className="absolute bottom-7 right-2 z-50 flex flex-wrap items-center gap-1.5 rounded-md border hairline bg-panel/95 px-2 py-1 shadow-lg backdrop-blur">
          <button type="button" onClick={() => { setReplayPlaying(false); setInternalReplayIndex((current) => Math.max(0, (current ?? 0) - 1)); }} aria-label="Previous replay bar" className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-hover hover:text-foreground">
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setReplayPlaying((playing) => !playing)} aria-label={replayPlaying ? "Pause replay" : "Play replay"} className="grid h-6 w-6 place-items-center rounded bg-research/15 text-research hover:bg-research/25">
            {replayPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
          <button type="button" onClick={() => { setReplayPlaying(false); setInternalReplayIndex((current) => Math.min(Math.max(0, bars.length - 1), (current ?? 0) + 1)); }} aria-label="Next replay bar" className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-hover hover:text-foreground">
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(0, bars.length - 1)}
            value={internalReplayIndex}
            aria-label="Replay scrubber"
            onChange={(e) => {
              setReplayPlaying(false);
              setInternalReplayIndex(Number(e.target.value));
            }}
            className="h-1 w-24 accent-[#9ac7e5]"
          />
          <div className="flex items-center gap-0.5 rounded border border-white/10 p-0.5">
            {([1, 2, 5, 10] as const).map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => setReplaySpeed(spd)}
                className={spd === replaySpeed ? "rounded bg-[#538bb2]/32 px-1 font-mono-num text-[9px] font-bold text-[#f1f5f9]" : "rounded px-1 font-mono-num text-[9px] text-muted-foreground hover:text-foreground"}
              >
                {spd}x
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => {
              const source = (["binance", "gateio", "bybit", "okx"].includes(provider) ? provider : "binance") as DatasetMetadata["source"];
              void cacheBars(symbol, timeframe, bars, source).then(() => {
                setArchiveStatus(`Archived ${bars.length}`);
                window.setTimeout(() => setArchiveStatus(null), 3000);
              }).catch(() => setArchiveStatus("Archive failed"));
            }}
            className="flex items-center gap-1 rounded border border-[#9ac7e5]/40 bg-[#538bb2]/22 px-1.5 py-0.5 text-[9.5px] font-medium text-[#e4ecf2] hover:bg-[#538bb2]/35"
            title="Save loaded bars to local SegmentStore archive"
          >
            <Archive className="h-3 w-3" />
            <span>{archiveStatus ?? "Archive"}</span>
          </button>
          <span className="px-1 font-mono-num text-[9px] text-muted-foreground">Replay {internalReplayIndex + 1}/{bars.length}</span>
        </div>
      )}
      
      {activeHistory && <div className="absolute right-2 top-2 z-20 max-w-[52%] truncate rounded-[5px] border border-[#344b5f]/70 bg-[#10171d]/80 px-2 py-0.5 font-mono-num text-[9px] text-[#a6b7c7] backdrop-blur-sm transition-colors hover:max-w-[calc(100%-16px)] hover:whitespace-normal hover:border-[#9ac7e5]/40 hover:bg-[#18232d]/95 hover:text-[#f1f5f9]" aria-label="History provenance">{activeHistory.selectedProvider === "aggregated" ? `AGGREGATED (${activeHistory.effectiveProvider.replace(/^aggregated\((.*)\)$/, "$1")})` : `${activeHistory.selectedProvider} / ${activeHistory.effectiveProvider}`} · {activeHistory.nativeSymbol} · {activeHistory.contract.product} · {activeHistory.environment} · {activeHistory.dataStatus} · {activeHistory.cache} · retrieved {new Date(activeHistory.retrievedAt).toLocaleString()} · source {activeHistory.sourceTimestamp == null ? "unknown" : new Date(activeHistory.sourceTimestamp).toLocaleString()} · {activeHistory.integrity} · volume {activeHistory.volumeUnit} · missing {activeHistory.gapCount} · {activeHistory.hasOpenCandle ? "includes unfinished candle" : "closed candles"}</div>}
      {viewState === "loading" && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-background/55 text-[11px] text-muted-foreground uppercase tracking-wider backdrop-blur-sm" role="status">
          Loading historical candles…
        </div>
      )}
      {viewState === "render_error" && !useSvgFallback && (
        <div className="absolute inset-0 z-30 grid place-items-center bg-background/90 p-6 backdrop-blur-sm" role="alert" data-testid="chart-render-error">
          <div className="max-w-md space-y-3 rounded-lg border border-warn/40 bg-[#18232d] p-5 text-center shadow-2xl">
            <h3 className="text-sm font-semibold text-foreground">Chart renderer could not display loaded candles</h3>
            <p className="text-xs leading-relaxed text-muted-foreground">{renderError}</p>
            <p className="text-[11px] leading-relaxed text-[#a6b7c7]">
              SVG fallback displays OHLC candles, volume, crosshair readout, and archived trade fills. Interactive drawings, pan/zoom, and order-flow overlays require the Canvas renderer.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button type="button" onClick={resetRenderer} className="rounded-md border border-[#9ac7e5]/45 bg-[#538bb2]/22 px-3 py-1.5 text-xs font-medium text-[#f1f5f9] hover:bg-[#538bb2]/34">
                Reset &amp; re-render chart
              </button>
              {availableBars.length > 0 && (
                <button type="button" onClick={() => setUseSvgFallback(true)} className="rounded-md border border-white/[0.12] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-foreground hover:bg-white/[0.08]">
                  Use SVG fallback renderer
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {err && !bars.length && (
        <div className="absolute inset-0 z-20 grid place-items-center bg-background/85 p-6 backdrop-blur-sm" role="alert">
          <div className="max-w-md space-y-3 rounded-lg border border-neg/35 bg-[#1a1116] p-5 text-center">
            <p className="text-xs font-medium text-neg">Historical data unavailable</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{err}</p>
            <button type="button" onClick={() => setHistoryRetryNonce(n => n + 1)} className="rounded-md border border-white/[0.14] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-foreground hover:bg-white/[0.1]">
              Retry history load
            </button>
          </div>
        </div>
      )}
      {!snapshot && !loading && bars.length > 0 && <div className="zt-history-load-pill absolute bottom-2 left-[276px] z-20 hidden items-center gap-2 rounded-[5px] border border-[#344b5f]/80 bg-[#10171d]/85 px-2.5 py-1 text-[10px] text-[#a6b7c7] backdrop-blur-sm transition-colors hover:border-[#9ac7e5]/45 hover:text-[#f1f5f9] sm:flex">
        <button type="button" disabled={paging || historyEnd} onClick={() => loadOlderRef.current?.()}>{paging ? "Loading earlier candles…" : "Load earlier candles"}</button>
        {pageMessage && <span role="status">{pageMessage}</span>}
      </div>}
      {viewState === "no_data" && !err && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-background/80 text-center text-[11px] text-muted-foreground backdrop-blur-sm" role="status">
          No historical candles available for this market and timeframe.
        </div>
      )}
    </div>
  );
}


function MarketContextOverlay({ context, tickSize }: { context: { volatility: ReturnType<typeof calculateVolatility>; regime: ReturnType<typeof classifyRegime>; openingRange: ReturnType<typeof computeOpeningRange> }; tickSize: number }) {
  const price = (value: number) => Number.isFinite(tickSize) ? value.toLocaleString(undefined, { maximumFractionDigits: Math.max(2, pricePrecision(tickSize)) }) : String(value);
  const range = context.openingRange.complete && Number.isFinite(context.openingRange.high) ? `${price(context.openingRange.low)}–${price(context.openingRange.high)}` : "Awaiting range";
  return <aside className="zt-market-context-strip" aria-label="Market intelligence context"><span><b>REGIME</b>{context.regime.kind.replaceAll("_", " ")} · {(context.regime.confidence * 100).toFixed(0)}%</span><span><b>ATR</b>{context.volatility.atr == null ? "—" : price(context.volatility.atr)}</span><span><b>RV</b>{context.volatility.realizedVolatility == null ? "—" : `${(context.volatility.realizedVolatility * 100).toFixed(3)}%`}</span><span><b>OR 00:00–00:30 UTC</b>{range}</span></aside>;
}
