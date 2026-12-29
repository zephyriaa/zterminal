"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Columns2,
  Grid2X2,
  Maximize2,
  Minimize2,
  Rows2,
} from "lucide-react";
import {
  nextLinkGroup,
  useMultiChart,
  type ChartLinkGroup,
  type MultiChartLayout,
  type ChartPaneConfig,
} from "@/stores/multi-chart";
import {
  TerminalChart,
  type ChartIndicators,
  type ChartSettings,
  type TradeMarker,
} from "./terminal-chart";
import { DrawingToolbar } from "./drawing-toolbar";
import { DrawingInspector } from "./drawing-inspector";
import { DrawingObjects } from "./drawing-objects";
import { SecondaryDrawingChart } from "./secondary-drawing-chart";
import type { Bar, ContractMetadata, Timeframe } from "@/lib/market/types";
import type { BigOrdersCoverageReport } from "@/lib/market/historical-trades";
import type { ChartType, DrawingAnchor, DrawingObject, DrawingType } from "@/lib/chart/contracts";
import type { ChartOverlayInstance } from "@/lib/chart/overlays/contracts";
import type { DrawingTool, MagnetMode } from "@/lib/chart/drawings/contracts";
import type { IndicatorInstance } from "@/lib/indicator-library";
import type { IndicatorEvaluationResult } from "@/lib/local-research/contracts";
import { useWorkspace, type ChartTimezone } from "@/stores/workspace";
import { formatSymbol } from "@/lib/market/contracts";
import { cn } from "@/lib/utils";

const TIMEFRAMES: { value: Timeframe; label: string }[] = [
  { value: "1m", label: "1m" },
  { value: "5m", label: "5m" },
  { value: "15m", label: "15m" },
  { value: "30m", label: "30m" },
  { value: "1h", label: "1h" },
  { value: "4h", label: "4h" },
  { value: "1d", label: "1D" },
];

const POPULAR_TICKERS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "SUIUSDT",
  "PEPEUSDT",
  "NEARUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "SPY",
  "QQQ",
  "NVDA",
  "AAPL",
  "GLD",
];

interface MultiChartGridProps {
  drawingScopeKey: string;
  primarySymbol: string;
  primaryTimeframe: Timeframe;
  chartType: ChartType;
  indicators: ChartIndicators;
  indicatorInstances: IndicatorInstance[];
  pythonEvaluations: Record<string, IndicatorEvaluationResult>;
  settings: ChartSettings;
  volumePaneHeight: number;
  replayEnabled: boolean;
  timezone: ChartTimezone;
  markPrice?: number;
  crosshairBar: Bar | null;
  latestBar: Bar | null;
  onCrosshair: (bar: Bar | null) => void;
  onLatestBar: (bar: Bar | null) => void;
  drawings: DrawingObject[];
  selectedDrawingId: string | null;
  drawingTool: DrawingTool;
  persistentDrawing?: boolean;
  onPersistentDrawing?: () => void;
  onUndoDrawings?: () => void; onRedoDrawings?: () => void;
  canUndoDrawings?: boolean; canRedoDrawings?: boolean;
  magnetMode: MagnetMode;
  onDrawingTool: (tool: DrawingTool) => void;
  onMagnetMode: (magnet: MagnetMode) => void;
  onSelectDrawing: (id: string | null) => void;
  onCreateDrawing?: (type: DrawingType, anchors: DrawingAnchor[]) => string | null;
  onUpdateDrawing?: (id: string, patch: Partial<DrawingObject>) => void;
  onDeleteDrawing?: (id: string) => void;
  onDuplicateDrawing?: (id: string) => void;
  onClearDrawings?: () => void;
  selectedDrawing: DrawingObject | null;
  markers?: TradeMarker[];
  focusRange?: { from: number; to: number } | null;
  archivedBars?: Bar[];
  archivedContract?: ContractMetadata;
  overlays?: ChartOverlayInstance[];
  onBigOrdersCoverage?: (coverage: BigOrdersCoverageReport | null, resolvedThreshold: number | null) => void;
  onHistoryMeta?: (meta: { status: string; venueScope: string; barCount: number }) => void;
}

const LINK_GROUP_COLORS: Record<ChartLinkGroup, string> = {
  none: "bg-slate-600/70",
  blue: "bg-sky-400",
  violet: "bg-[#a78bfa]",
  emerald: "bg-emerald-400",
  amber: "bg-amber-400",
};

export function MultiChartGrid(props: MultiChartGridProps) {
  const [objectsOpen, setObjectsOpen] = useState(false);
  const [syncedTimes, setSyncedTimes] = useState<Record<string, number>>({});
  const {
    layout,
    setLayout,
    activePaneIndex,
    setActivePaneIndex,
    syncCrosshairs,
    syncSymbol,
    syncTimeframe,
    toggleSyncCrosshairs,
    toggleSyncSymbol,
    toggleSyncTimeframe,
    panes,
    setPaneSymbol,
    setPaneTimeframe,
    setPaneLinkGroup,
  } = useMultiChart();

  useEffect(() => {
    if (!syncCrosshairs) {
      setSyncedTimes({});
      return;
    }
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ sourcePaneId?: string; group?: string; time?: number }>).detail;
      if (!detail?.group || detail.group === "none" || !detail.time) return;
      setSyncedTimes((prev) => ({ ...prev, [detail.group!]: detail.time! }));
    };
    window.addEventListener("zterminal:crosshair-sync", handler);
    return () => window.removeEventListener("zterminal:crosshair-sync", handler);
  }, [syncCrosshairs]);

  // Secondary indicators (clean view without heavy python studies)
  const secondaryIndicators: ChartIndicators = useMemo(
    () => ({
      vwap: false,
      ema20: false,
      ema50: false,
      volume: true,
      profile: false,
      customStudies: [],
    }),
    []
  );

  const selectedDrawing = props.selectedDrawing;

  // Single chart layout (standard mode)
  if (layout === "1") {
    return (
      <div className="zt-chart-stage h-full w-full relative" data-drawing-chart="primary">
        <DrawingToolbar
          tool={props.drawingTool}
          magnet={props.magnetMode}
          onTool={props.onDrawingTool}
          onMagnet={props.onMagnetMode}
          onClear={props.onClearDrawings}
          persistent={props.persistentDrawing} onPersistent={props.onPersistentDrawing}
          onUndo={props.onUndoDrawings} onRedo={props.onRedoDrawings} canUndo={props.canUndoDrawings} canRedo={props.canRedoDrawings}
          onObjects={() => setObjectsOpen(value => !value)}
        />
        <div className="zt-chart-readout">
          <span>
            O <b>{(props.crosshairBar ?? props.latestBar)?.o?.toLocaleString() ?? "—"}</b>
          </span>
          <span>
            H <b>{(props.crosshairBar ?? props.latestBar)?.h?.toLocaleString() ?? "—"}</b>
          </span>
          <span>
            L <b>{(props.crosshairBar ?? props.latestBar)?.l?.toLocaleString() ?? "—"}</b>
          </span>
          <span>
            C <b>{(props.crosshairBar ?? props.latestBar)?.c?.toLocaleString() ?? "—"}</b>
          </span>
          <span>
            V <b>{(props.crosshairBar ?? props.latestBar)?.v?.toLocaleString() ?? "—"}</b>
          </span>
        </div>
        <div className="zt-chart-overlays">
          {props.indicatorInstances
            .filter((item) => item.enabled)
            .slice(0, 6)
            .map((item) => (
              <span key={item.id} style={{ color: item.outputs[0]?.color }}>
                {item.name}
              </span>
            ))}
        </div>
        <TerminalChart
          drawingScopeKey={props.drawingScopeKey}
          symbol={props.primarySymbol}
          timeframe={props.primaryTimeframe}
          snapshot={props.archivedBars}
          snapshotContract={props.archivedContract}
          markers={props.markers}
          focusRange={props.focusRange}
          chartType={props.chartType}
          indicators={props.indicators}
          indicatorInstances={props.indicatorInstances}
          pythonEvaluations={props.pythonEvaluations}
          settings={props.settings}
          volumePaneHeight={props.volumePaneHeight}
          replayEnabled={props.replayEnabled}
          timezone={props.timezone}
          markPrice={props.markPrice}
          onCrosshair={props.onCrosshair}
          onLatestBar={props.onLatestBar}
          drawings={props.drawings}
          selectedDrawingId={props.selectedDrawingId}
          drawingTool={props.drawingTool}
          persistentDrawing={props.persistentDrawing}
          magnetMode={props.magnetMode}
          onDrawingTool={props.onDrawingTool}
          onSelectDrawing={props.onSelectDrawing}
          onCreateDrawing={props.onCreateDrawing}
          onUpdateDrawing={props.onUpdateDrawing}
          onDeleteDrawing={props.onDeleteDrawing}
          onDuplicateDrawing={props.onDuplicateDrawing}
          overlays={props.overlays}
          onBigOrdersCoverage={props.onBigOrdersCoverage}
          onHistoryMeta={props.onHistoryMeta}
        />
        {objectsOpen && <DrawingObjects symbol={props.primarySymbol} drawings={props.drawings} onSelect={props.onSelectDrawing} onUpdate={(id, patch) => props.onUpdateDrawing?.(id, patch)} onDuplicate={props.onDuplicateDrawing} onDelete={props.onDeleteDrawing} onClearUnlocked={props.onClearDrawings} onClose={() => setObjectsOpen(false)} />}
        {selectedDrawing && (
          <DrawingInspector
            key={selectedDrawing.id}
            drawing={selectedDrawing}
            onChange={(patch) => props.onUpdateDrawing?.(selectedDrawing.id, patch)}
            onDuplicate={() => props.onDuplicateDrawing?.(selectedDrawing.id)}
            onDelete={() => props.onDeleteDrawing?.(selectedDrawing.id)}
            onClose={() => props.onSelectDrawing(null)}
          />
        )}
      </div>
    );
  }

  // Helper to render individual pane header
  const renderPaneHeader = (index: number, pane: ChartPaneConfig) => {
    const isPrimary = index === 0;
    const currentSymbol = isPrimary ? props.primarySymbol : pane.symbol;
    const currentTimeframe = isPrimary ? props.primaryTimeframe : pane.timeframe;

    return (
      <div
        className={cn(
          "flex items-center justify-between px-2 py-1 bg-[#0d1117] border-b border-[#21262d] text-[11px] font-mono select-none z-10",
          activePaneIndex === index && "bg-[#161b22] border-[#38bdf8]/40"
        )}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPaneLinkGroup(index, nextLinkGroup(pane.linkGroup));
            }}
            className="flex items-center gap-1 rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[9px] uppercase text-muted-foreground hover:border-white/25 hover:text-foreground"
            aria-label={`Link group ${pane.linkGroup} for pane ${index + 1}. Click to cycle`}
            title={`Link group: ${pane.linkGroup} (click to cycle)`}
          >
            <span className={cn("h-2 w-2 rounded-full", LINK_GROUP_COLORS[pane.linkGroup])} />
            <span>{pane.linkGroup === "none" ? "UNLINK" : pane.linkGroup}</span>
          </button>
          {/* Symbol selector */}
          <select
            value={currentSymbol}
            disabled={isPrimary && props.archivedBars !== undefined}
            onChange={(e) => {
              const nextSym = e.target.value;
              setPaneSymbol(index, nextSym);
              const updated = useMultiChart.getState().panes[0];
              if (isPrimary || updated?.symbol === nextSym) {
                useWorkspace.getState().setSymbol(nextSym);
              }
            }}
            className="bg-[#1f2937] text-white rounded px-1.5 py-0.5 text-[10px] font-bold border border-[#374151] focus:outline-none focus:border-[#38bdf8]"
          >
            {POPULAR_TICKERS.map((sym) => (
              <option key={sym} value={sym}>
                {formatSymbol(sym)}
              </option>
            ))}
          </select>

          {/* Timeframe pills */}
          <div className="flex items-center gap-0.5">
            {TIMEFRAMES.slice(1, 6).map((tf) => (
              <button
                key={tf.value}
                type="button"
                disabled={isPrimary && props.archivedBars !== undefined}
                onClick={() => {
                  setPaneTimeframe(index, tf.value);
                  const updated = useMultiChart.getState().panes[0];
                  if (isPrimary || updated?.timeframe === tf.value) {
                    useWorkspace.getState().setTimeframe(tf.value);
                  }
                }}
                className={cn(
                  "px-1 py-0.2 rounded text-[9.5px]",
                  currentTimeframe === tf.value
                    ? "bg-[#38bdf8]/20 text-[#38bdf8] font-bold"
                    : "text-[#8b949e] hover:text-white"
                )}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {syncCrosshairs && pane.linkGroup !== "none" && syncedTimes[pane.linkGroup] && (
            <span className="rounded bg-[#a78bfa]/15 px-1.5 py-0.5 font-mono-num text-[9px] text-[#c4b5fd]">
              {new Date(syncedTimes[pane.linkGroup]).toLocaleTimeString()}
            </span>
          )}
          <button
            type="button"
            onClick={() => setLayout("1")}
            className="p-1 text-[#8b949e] hover:text-white rounded hover:bg-[#21262d]"
            title="Maximize single chart"
          >
            <Maximize2 className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>
    );
  };

  // Helper to render individual pane body
  const renderPaneBody = (index: number) => {
    const isPrimary = index === 0;
    const pane = panes[index] || panes[0];
    const paneSymbol = isPrimary ? props.primarySymbol : pane.symbol;
    const paneTimeframe = isPrimary ? props.primaryTimeframe : pane.timeframe;

    return (
      <div
        key={pane.id}
        onClick={() => setActivePaneIndex(index)}
        className={cn(
          "flex flex-col h-full w-full overflow-hidden relative border border-[#21262d] transition-colors",
          activePaneIndex === index && "ring-1 ring-[#38bdf8]/60 border-[#38bdf8]/40"
        )}
      >
        {renderPaneHeader(index, pane)}
        <div className="flex-1 min-h-0 relative">
          {isPrimary ? (
            <div className="zt-chart-stage h-full w-full relative" data-drawing-chart="primary">
              <DrawingToolbar tool={props.drawingTool} magnet={props.magnetMode} onTool={props.onDrawingTool} onMagnet={props.onMagnetMode} onClear={props.onClearDrawings} persistent={props.persistentDrawing} onPersistent={props.onPersistentDrawing} onUndo={props.onUndoDrawings} onRedo={props.onRedoDrawings} canUndo={props.canUndoDrawings} canRedo={props.canRedoDrawings} onObjects={() => setObjectsOpen(value => !value)} />
              <TerminalChart
                paneId={pane.id}
                linkGroup={pane.linkGroup}
                drawingScopeKey={props.drawingScopeKey}
                captureActive={activePaneIndex === 0}
                symbol={props.primarySymbol}
                timeframe={props.primaryTimeframe}
                snapshot={props.archivedBars}
                snapshotContract={props.archivedContract}
                markers={props.markers}
                focusRange={props.focusRange}
                chartType={props.chartType}
                indicators={props.indicators}
                indicatorInstances={props.indicatorInstances}
                pythonEvaluations={props.pythonEvaluations}
                settings={props.settings}
                volumePaneHeight={props.volumePaneHeight}
                replayEnabled={props.replayEnabled}
                timezone={props.timezone}
                markPrice={props.markPrice}
                onCrosshair={props.onCrosshair}
                onLatestBar={props.onLatestBar}
                drawings={props.drawings}
                selectedDrawingId={props.selectedDrawingId}
                drawingTool={props.drawingTool}
                persistentDrawing={props.persistentDrawing}
                magnetMode={props.magnetMode}
                onDrawingTool={props.onDrawingTool}
                onSelectDrawing={props.onSelectDrawing}
                onCreateDrawing={props.onCreateDrawing}
                onUpdateDrawing={props.onUpdateDrawing}
                onDeleteDrawing={props.onDeleteDrawing}
                onDuplicateDrawing={props.onDuplicateDrawing}
                overlays={props.overlays}
                onBigOrdersCoverage={props.onBigOrdersCoverage}
                onHistoryMeta={props.onHistoryMeta}
              />
              {objectsOpen && <DrawingObjects symbol={props.primarySymbol} drawings={props.drawings} onSelect={props.onSelectDrawing} onUpdate={(id, patch) => props.onUpdateDrawing?.(id, patch)} onDuplicate={props.onDuplicateDrawing} onDelete={props.onDeleteDrawing} onClearUnlocked={props.onClearDrawings} onClose={() => setObjectsOpen(false)} />}
              {selectedDrawing && <DrawingInspector key={selectedDrawing.id} drawing={selectedDrawing} onChange={patch => props.onUpdateDrawing?.(selectedDrawing.id, patch)} onDuplicate={() => props.onDuplicateDrawing?.(selectedDrawing.id)} onDelete={() => props.onDeleteDrawing?.(selectedDrawing.id)} onClose={() => props.onSelectDrawing(null)} />}
            </div>
          ) : (
            <SecondaryDrawingChart captureActive={activePaneIndex === index} pane={{ ...pane, symbol: paneSymbol, timeframe: paneTimeframe }} indicators={secondaryIndicators} settings={props.settings} timezone={props.timezone} snapshot={props.archivedBars} snapshotContract={props.archivedContract} />
          )}
        </div>
      </div>
    );
  };

  // Render multi-pane layouts
  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#07090d] p-1">
      <div className="mb-1 flex shrink-0 items-center justify-between rounded border border-white/[0.06] bg-[#0b0e18] px-2 py-1 text-[10px]">
        <span className="font-mono uppercase tracking-wider text-muted-foreground">Multi-Chart Sync</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={toggleSyncSymbol}
            aria-pressed={syncSymbol}
            className={cn(
              "rounded border px-2 py-0.5 font-medium transition-colors",
              syncSymbol ? "border-[#9ac7e5]/50 bg-[#538bb2]/22 text-[#f1f5f9]" : "border-white/10 text-muted-foreground hover:text-foreground",
            )}
          >
            Sync Symbol
          </button>
          <button
            type="button"
            onClick={toggleSyncTimeframe}
            aria-pressed={syncTimeframe}
            className={cn(
              "rounded border px-2 py-0.5 font-medium transition-colors",
              syncTimeframe ? "border-[#9ac7e5]/50 bg-[#538bb2]/22 text-[#f1f5f9]" : "border-white/10 text-muted-foreground hover:text-foreground",
            )}
          >
            Sync TF
          </button>
          <button
            type="button"
            onClick={toggleSyncCrosshairs}
            aria-pressed={syncCrosshairs}
            className={cn(
              "rounded border px-2 py-0.5 font-medium transition-colors",
              syncCrosshairs ? "border-[#9ac7e5]/50 bg-[#538bb2]/22 text-[#f1f5f9]" : "border-white/10 text-muted-foreground hover:text-foreground",
            )}
          >
            Sync Crosshair
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
      {layout === "2h" && (
        <div className="grid grid-cols-2 h-full w-full gap-1">
          {renderPaneBody(0)}
          {renderPaneBody(1)}
        </div>
      )}

      {layout === "2v" && (
        <div className="grid grid-rows-2 h-full w-full gap-1">
          {renderPaneBody(0)}
          {renderPaneBody(1)}
        </div>
      )}

      {layout === "3" && (
        <div className="grid grid-cols-12 h-full w-full gap-1">
          <div className="col-span-7 h-full">{renderPaneBody(0)}</div>
          <div className="col-span-5 grid grid-rows-2 h-full gap-1">
            {renderPaneBody(1)}
            {renderPaneBody(2)}
          </div>
        </div>
      )}

      {layout === "4" && (
        <div className="grid grid-cols-2 grid-rows-2 h-full w-full gap-1">
          {renderPaneBody(0)}
          {renderPaneBody(1)}
          {renderPaneBody(2)}
          {renderPaneBody(3)}
        </div>
      )}
      </div>
    </div>
  );
}
