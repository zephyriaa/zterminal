"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import {
  Activity,
  AreaChart,
  BarChart3,
  CandlestickChart,
  ChevronDown,
  Columns2,
  Flame,
  Grid2X2,
  LineChart,
  Maximize2,
  RefreshCw,
  Rewind,
  Rows2,
  SlidersHorizontal,
  Sparkles,
  Target,
} from "lucide-react";
import type { ChartType } from "@/lib/chart/contracts";
import type { Timeframe } from "@/lib/market/types";
import type { BigOrdersCoverageReport } from "@/lib/market/historical-trades";
import { formatCompactUsd } from "@/lib/chart/overlays/big-trades";
import { ChartIndicatorsPopover, type ChartIndicatorsInspectorTarget } from "./chart-indicators-popover";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { MultiChartLayout } from "@/stores/multi-chart";
import { IS_DESKTOP_EXPORT, isTauriRuntime } from "@/lib/desktop/runtime";
import {
  BIG_TRADES_OVERLAY_ID,
  CVD_OVERLAY_ID,
  FOOTPRINT_OVERLAY_ID,
  GEX_WALLS_OVERLAY_ID,
  HEATMAP_OVERLAY_ID,
  OPEN_LEVELS_OVERLAY_ID,
  OPTIONS_FLOW_OVERLAY_ID,
  type BigTradesOverlaySettings,
  type ChartOverlayInstance,
} from "@/lib/chart/overlays/contracts";

const TIMEFRAMES: { value: Timeframe; label: string }[] = [
  { value: "1m", label: "1m" },
  { value: "5m", label: "5m" },
  { value: "15m", label: "15m" },
  { value: "30m", label: "30m" },
  { value: "1h", label: "1h" },
  { value: "4h", label: "4h" },
  { value: "1d", label: "D" },
];

const PROVIDERS = [
  { id: "aggregated", label: "Aggregated (4 venues)" },
  { id: "binance", label: "Binance (Free)" },
  { id: "bybit", label: "Bybit (Free)" },
  { id: "okx", label: "OKX" },
  { id: "gateio", label: "Gate.io" },
  { id: "hyperliquid", label: "Hyperliquid (Free DEX)" },
  { id: "coinbase", label: "Coinbase" },
];

type Props = {
  symbol: string;
  productLabel: string;
  timeframe: Timeframe;
  archived: boolean;
  hideToolbarReturnLive?: boolean;
  price: string;
  providerLabel: string;
  flowScopeLabel?: string;
  dataStatus: string;
  statusReason?: string;
  chartType: ChartType;
  indicatorsOpen: boolean;
  layout?: MultiChartLayout;
  onTimeframe: (timeframe: Timeframe) => void;
  onChartType: (chartType: ChartType) => void;
  onIndicators?: (open?: boolean) => void;
  onSettings: () => void;
  onReturnLive: () => void;
  onLayoutChange?: (layout: MultiChartLayout) => void;
  onProviderChange?: (provider: string) => void;
  replay?: boolean;
  onReplay?: () => void;
  onRefresh?: () => void;
  overlays?: readonly ChartOverlayInstance[];
  onToggleOverlay?: (id: string) => void;
  onSetOverlay?: (overlay: ChartOverlayInstance) => void;
  onRemoveOverlay?: (id: string) => void;
  onSetBigTradesPreset?: (minimumNotional: number, autoThreshold: boolean) => void;
  onToggleOptionsSuite?: () => void;
  onOpenOptionsHub?: () => void;
  bigOrdersCoverage?: BigOrdersCoverageReport | null;
  bigOrdersResolvedThreshold?: number | null;
  onBackfillBigOrders?: () => void;
};

export function ChartToolbar(props: Props) {
  const [showLayoutMenu, setShowLayoutMenu] = useState(false);
  const [showProviderMenu, setShowProviderMenu] = useState(false);
  const [showBigOrdersMenu, setShowBigOrdersMenu] = useState(false);
  const [showIndicatorsPopover, setShowIndicatorsPopover] = useState(false);
  const [initialInspector, setInitialInspector] = useState<ChartIndicatorsInspectorTarget>(null);
  const [hideCoinbase, setHideCoinbase] = useState(IS_DESKTOP_EXPORT);
  const providerButtonRef = useRef<HTMLButtonElement>(null);
  const layoutButtonRef = useRef<HTMLButtonElement>(null);
  const indicatorsButtonRef = useRef<HTMLButtonElement>(null);
  const currentLayout = props.layout ?? "1";
  const overlays = props.overlays ?? [];
  const isOverlayOn = (id: string) => overlays.some(o => o.id === id && o.visible);
  const bigOrdersOn = isOverlayOn(BIG_TRADES_OVERLAY_ID);
  const heatmapOn = isOverlayOn(HEATMAP_OVERLAY_ID);
  const footprintOn = isOverlayOn(FOOTPRINT_OVERLAY_ID);
  const cvdOn = isOverlayOn(CVD_OVERLAY_ID);
  const levelsOn = isOverlayOn(OPEN_LEVELS_OVERLAY_ID);
  const optionsOn = isOverlayOn(GEX_WALLS_OVERLAY_ID) || isOverlayOn(OPTIONS_FLOW_OVERLAY_ID);
  const bigSettings = overlays.find(o => o.id === BIG_TRADES_OVERLAY_ID)?.settings as BigTradesOverlaySettings | undefined;
  useEffect(() => {
    if (isTauriRuntime()) setHideCoinbase(true);
  }, []);
  const visibleProviders = hideCoinbase ? PROVIDERS.filter(p => p.id !== "coinbase") : PROVIDERS;

  const focusMenuItem = (container: HTMLElement | null, targetIndex?: number) => {
    if (!container) return;
    const items = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)'));
    if (!items.length) return;
    if (targetIndex !== undefined) {
      items[(targetIndex + items.length) % items.length]?.focus();
      return;
    }
    const checked = items.find(item => item.getAttribute("aria-checked") === "true");
    (checked ?? items[0]).focus();
  };

  const handleMenuKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    triggerRef: RefObject<HTMLButtonElement | null>,
    closeMenu: () => void,
  ) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)'));
    if (!items.length) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex <= 0 ? items.length - 1 : currentIndex - 1)]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      triggerRef.current?.focus();
    }
  };

  return (
    <div className="zt-chart-toolbar" aria-label="Chart controls" onKeyDownCapture={event => {
      if (event.key !== "Escape" || (!showProviderMenu && !showLayoutMenu)) return;
      event.preventDefault();
      event.stopPropagation();
      (showProviderMenu ? providerButtonRef : layoutButtonRef).current?.focus();
      setShowProviderMenu(false);
      setShowLayoutMenu(false);
    }}>
      <span className="zt-chart-contract">
        {props.symbol} <small>{props.productLabel}</small>
      </span>

      {props.archived && !props.hideToolbarReturnLive && (
        <button className="zt-chart-toolbar-button" onClick={props.onReturnLive}>
          Return to live →
        </button>
      )}

      <span className="zt-toolbar-divider" aria-hidden="true" />

      {/* Timeframes */}
      <div className="zt-chart-timeframes" aria-label="Chart timeframe">
        {TIMEFRAMES.map((item) => (
          <button
            key={item.value}
            type="button"
            disabled={props.archived}
            onClick={() => props.onTimeframe(item.value)}
            className={cn(props.timeframe === item.value && "is-active")}
            aria-pressed={props.timeframe === item.value}
          >
            {item.label}
          </button>
        ))}
      </div>

      <span className="zt-toolbar-divider" aria-hidden="true" />

      {/* Analytics Shortcuts */}
      <ChartIndicatorsPopover
        open={showIndicatorsPopover}
        onOpenChange={next => {
          setShowIndicatorsPopover(next);
          props.onIndicators?.(next);
        }}
        triggerRef={indicatorsButtonRef}
        initialInspector={initialInspector}
        onClearInitialInspector={() => setInitialInspector(null)}
        overlays={overlays}
        onSetOverlay={props.onSetOverlay}
        onRemoveOverlay={props.onRemoveOverlay}
        onOpenOptionsHub={props.onOpenOptionsHub}
        bigOrdersCoverage={props.bigOrdersCoverage}
        bigOrdersResolvedThreshold={props.bigOrdersResolvedThreshold}
        onBackfillBigOrders={props.onBackfillBigOrders}
        archived={props.archived}
      />

      {/* OpenMarket-Simple 1-Click Flow Strip */}
      {!props.archived && props.onToggleOverlay && (
        <div className="hidden lg:flex items-center gap-0.5" aria-label="Quick order flow and options toggles">
          <div className="flex items-center">
            <button
              type="button"
              className={cn("zt-chart-toolbar-button rounded-r-none pr-1", bigOrdersOn && "is-active text-emerald-300")}
              aria-pressed={bigOrdersOn}
              onClick={() => props.onToggleOverlay?.(BIG_TRADES_OVERLAY_ID)}
              title="Toggle whale Big Orders bubbles"
            >
              <Sparkles className="h-3 w-3" />
              Big
            </button>
            <Popover open={showBigOrdersMenu} onOpenChange={setShowBigOrdersMenu}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="Big Orders size presets"
                  className={cn("zt-chart-toolbar-button rounded-l-none border-l-0 px-1", bigOrdersOn && "is-active text-emerald-300")}
                >
                  <ChevronDown className="h-2.5 w-2.5" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="zt-chart-toolbar-menu w-auto min-w-[216px] p-1.5">
                <div className="px-1.5 pb-1 mb-1 border-b border-white/[0.08] flex items-center justify-between gap-2">
                  <span className="text-[10px] text-[#a6b7c7] uppercase tracking-[0.1em] font-semibold">Big Orders</span>
                  <span className="font-mono text-[9.5px] text-[#9ac7e5]">
                    {bigSettings?.detectionMode === "burst_clusters" ? "Burst Clusters" : "Large Trades"}
                  </span>
                </div>
                <div className="px-1.5 pb-1.5 mb-1 border-b border-white/[0.06] text-[10px] text-[#a6b7c7] space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span>Effective</span>
                    <span className="font-mono text-[#f1f5f9]">
                      {bigSettings?.autoThreshold
                        ? `Auto → ${formatCompactUsd(props.bigOrdersResolvedThreshold ?? bigSettings.minimumNotional)}`
                        : `≥ ${formatCompactUsd(bigSettings?.minimumNotional ?? 50_000)}`}
                    </span>
                  </div>
                  {props.bigOrdersCoverage && (
                    <div className="flex items-center justify-between gap-2">
                      <span>Coverage</span>
                      <span className={cn(
                        "font-mono",
                        props.bigOrdersCoverage.state === "covered" ? "text-emerald-300" :
                        props.bigOrdersCoverage.state === "unavailable" ? "text-rose-300" : "text-amber-300",
                      )}>
                        {props.bigOrdersCoverage.label}
                      </span>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-0.5">
                  {[
                    { label: "Auto (top 2%, ≥$50K)", min: 50_000, auto: true },
                    { label: "$25K+ (Alts)", min: 25_000, auto: false },
                    { label: "$100K+", min: 100_000, auto: false },
                    { label: "$500K+ (Whales)", min: 500_000, auto: false },
                    { label: "$1M+ (Blocks)", min: 1_000_000, auto: false },
                  ].map(preset => {
                    const active = bigOrdersOn && Boolean(bigSettings?.autoThreshold) === preset.auto && bigSettings?.minimumNotional === preset.min;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          props.onSetBigTradesPreset?.(preset.min, preset.auto);
                          setShowBigOrdersMenu(false);
                        }}
                        className={cn(
                          "w-full text-left px-2 py-1 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center justify-between",
                          active ? "text-emerald-300 bg-emerald-500/10 font-semibold" : "text-[#c4d2de]"
                        )}
                      >
                        <span>{preset.label}</span>
                        {active && <span className="text-[10px]">✓</span>}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      setShowBigOrdersMenu(false);
                      setInitialInspector({ kind: "big-orders" });
                      setShowIndicatorsPopover(true);
                    }}
                    className="mt-1 w-full rounded-[4px] border border-[#344b5f] bg-[#233341]/70 px-2 py-1 text-center text-[10.5px] font-medium text-[#9ac7e5] hover:bg-[#538bb2]/25"
                  >
                    Inspect Big Orders…
                  </button>
                </div>
              </PopoverContent>
            </Popover>
          </div>
          <button
            type="button"
            className={cn("zt-chart-toolbar-button", heatmapOn && "is-active text-sky-300")}
            aria-pressed={heatmapOn}
            onClick={() => props.onToggleOverlay?.(HEATMAP_OVERLAY_ID)}
            title="Toggle L2 Liquidity Heatmap"
          >
            <Flame className="h-3 w-3" />
            Map
          </button>
          <button
            type="button"
            className={cn("zt-chart-toolbar-button", footprintOn && "is-active text-violet-300")}
            aria-pressed={footprintOn}
            onClick={() => props.onToggleOverlay?.(FOOTPRINT_OVERLAY_ID)}
            title="Toggle Footprint Clusters"
          >
            FP
          </button>
          <button
            type="button"
            className={cn("zt-chart-toolbar-button", cvdOn && "is-active text-cyan-300")}
            aria-pressed={cvdOn}
            onClick={() => props.onToggleOverlay?.(CVD_OVERLAY_ID)}
            title="Toggle CVD & Delta pane"
          >
            <Activity className="h-3 w-3" />
            CVD
          </button>
          <button
            type="button"
            className={cn("zt-chart-toolbar-button", optionsOn && "is-active text-amber-300")}
            aria-pressed={optionsOn}
            onClick={() => {
              if (props.onToggleOptionsSuite) props.onToggleOptionsSuite();
              else props.onToggleOverlay?.(GEX_WALLS_OVERLAY_ID);
            }}
            onContextMenu={e => {
              if (!props.onOpenOptionsHub) return;
              e.preventDefault();
              props.onOpenOptionsHub();
            }}
            title="Toggle Deribit GEX Walls & Options Flow (right-click for Options Hub)"
          >
            <Target className="h-3 w-3" />
            Opts
          </button>
          <button
            type="button"
            className={cn("zt-chart-toolbar-button", levelsOn && "is-active text-fuchsia-300")}
            aria-pressed={levelsOn}
            onClick={() => props.onToggleOverlay?.(OPEN_LEVELS_OVERLAY_ID)}
            title="Toggle Open Levels (dOpen, wOpen, mOpen, PDH, PDL, nPOC)"
          >
            Lvls
          </button>
        </div>
      )}

      {!props.archived && props.onReplay && (
        <button
          type="button"
          className={cn("zt-chart-toolbar-button", props.replay && "is-active")}
          onClick={props.onReplay}
          aria-pressed={Boolean(props.replay)}
          title={props.replay ? "Exit bar replay" : "Bar replay"}
        >
          <Rewind className="h-3 w-3" />
          {props.replay ? "Exit replay" : "Replay"}
        </button>
      )}

      <span className="zt-toolbar-divider hidden md:block" aria-hidden="true" />

      {/* Price & Provider Feed */}
      {!props.archived && (
        <>
          <div className="zt-chart-price relative">
            <b>{props.price}</b>
            <Popover open={showProviderMenu} onOpenChange={setShowProviderMenu}>
            <PopoverTrigger asChild><button
              type="button"
              ref={providerButtonRef}
              aria-haspopup="menu"
              aria-expanded={showProviderMenu}
              className={cn(
                "hover:underline cursor-pointer flex items-center gap-1",
                props.dataStatus === "LIVE" ? "text-pos" : "text-muted-foreground"
              )}
              title="Click to switch market data provider"
            >
              <span>{props.providerLabel}</span>
              <span className="text-[10px] opacity-70">▼</span>
            </button></PopoverTrigger>
            <PopoverContent
              align="start"
              role="menu"
              aria-label="Market data providers"
              onOpenAutoFocus={event => {
                event.preventDefault();
                focusMenuItem(event.currentTarget as HTMLElement);
              }}
              onKeyDown={event => handleMenuKeyDown(event, providerButtonRef, () => setShowProviderMenu(false))}
              className="zt-chart-toolbar-menu w-auto min-w-[156px] p-1"
            >
                <div className="px-2 py-1 text-[10px] text-[#a5a0b8] border-b border-white/[0.08] uppercase tracking-[0.12em] font-semibold">
                  Providers
                </div>
                {visibleProviders.map((prov) => {
                  const isSelected = prov.id === "aggregated"
                    ? props.providerLabel.toLowerCase().includes("aggregated")
                    : !props.providerLabel.toLowerCase().includes("aggregated") && props.providerLabel.toLowerCase().includes(prov.id);
                  return (
                    <button
                      key={prov.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={() => {
                        props.onProviderChange?.(prov.id);
                        setShowProviderMenu(false);
                        providerButtonRef.current?.focus();
                      }}
                      className={cn(
                        "w-full text-left px-2 py-1.5 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center justify-between gap-2",
                        isSelected
                          ? "text-[#9ac7e5] bg-[#538bb2]/18 font-semibold"
                          : "text-[#c4d2de]"
                      )}
                    >
                      <span>{prov.label}</span>
                      {isSelected && (
                        <span className="text-[10px]">✓</span>
                      )}
                    </button>
                  );
                })}
            </PopoverContent></Popover>
          </div>

          <span
            className={cn(
              "zt-chart-feed-indicator",
              props.dataStatus === "LIVE" && "is-live",
              (props.dataStatus === "RECONNECTING" || props.dataStatus === "DEGRADED" || props.dataStatus === "STALE") && "is-warn",
              props.dataStatus === "UNAVAILABLE" && "is-neg",
            )}
            title={props.statusReason ?? "Live feed status"}
            aria-label={`Feed status: ${props.dataStatus}`}
          >
            <i />
            {props.dataStatus}
            {props.flowScopeLabel && <span className="ml-1 hidden opacity-75 2xl:inline">· {props.flowScopeLabel}</span>}
          </span>
        </>
      )}

      {/* Right Tool Group */}
      <div className="ml-auto flex items-center gap-1">
        {/* Multi-Chart Grid Switcher */}
        {props.onLayoutChange && (
          <div className="relative">
            <Popover open={showLayoutMenu} onOpenChange={setShowLayoutMenu}>
            <PopoverTrigger asChild><button
              type="button"
              ref={layoutButtonRef}
              aria-haspopup="menu"
              aria-expanded={showLayoutMenu}
              className={cn(
                "zt-chart-toolbar-button flex items-center gap-1 px-1.5",
                currentLayout !== "1" && "is-active font-semibold text-[#9ac7e5]"
              )}
              aria-label={`Multi-Chart Layout Grid (${currentLayout})`}
              title={`Multi-Chart Layout Grid (${currentLayout})`}
            >
              {currentLayout === "1" && <Maximize2 className="h-3 w-3" />}
              {currentLayout === "2h" && <Columns2 className="h-3 w-3" />}
              {currentLayout === "2v" && <Rows2 className="h-3 w-3" />}
              {currentLayout === "3" && <Grid2X2 className="h-3 w-3" />}
              {currentLayout === "4" && <Grid2X2 className="h-3 w-3" />}
              <span className="text-[10px] uppercase font-mono">{currentLayout}</span>
            </button></PopoverTrigger>
            <PopoverContent
              align="end"
              role="menu"
              aria-label="Multi-Chart Layout Grid"
              onOpenAutoFocus={event => {
                event.preventDefault();
                focusMenuItem(event.currentTarget as HTMLElement);
              }}
              onKeyDown={event => handleMenuKeyDown(event, layoutButtonRef, () => setShowLayoutMenu(false))}
              className="zt-chart-toolbar-menu w-auto min-w-[172px] p-1"
            >
                <div className="px-2 py-1 text-[10px] text-[#a5a0b8] border-b border-white/[0.08] uppercase tracking-[0.12em] font-semibold">
                  Multi-Chart Grid
                </div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentLayout === "1"}
                  onClick={() => {
                    props.onLayoutChange?.("1");
                    setShowLayoutMenu(false);
                    layoutButtonRef.current?.focus();
                  }}
                  className={cn(
                    "w-full text-left px-2 py-1.5 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center gap-2",
                    currentLayout === "1" ? "text-[#9ac7e5] bg-[#538bb2]/18 font-semibold" : "text-[#c4d2de]"
                  )}
                >
                  <Maximize2 className="h-3 w-3" />
                  <span>Single (1)</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentLayout === "2h"}
                  onClick={() => {
                    props.onLayoutChange?.("2h");
                    setShowLayoutMenu(false);
                    layoutButtonRef.current?.focus();
                  }}
                  className={cn(
                    "w-full text-left px-2 py-1.5 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center gap-2",
                    currentLayout === "2h" ? "text-[#9ac7e5] bg-[#538bb2]/18 font-semibold" : "text-[#c4d2de]"
                  )}
                >
                  <Columns2 className="h-3 w-3" />
                  <span>2 Split (Side-by-Side)</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentLayout === "2v"}
                  onClick={() => {
                    props.onLayoutChange?.("2v");
                    setShowLayoutMenu(false);
                    layoutButtonRef.current?.focus();
                  }}
                  className={cn(
                    "w-full text-left px-2 py-1.5 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center gap-2",
                    currentLayout === "2v" ? "text-[#9ac7e5] bg-[#538bb2]/18 font-semibold" : "text-[#c4d2de]"
                  )}
                >
                  <Rows2 className="h-3 w-3" />
                  <span>2 Split (Stacked)</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentLayout === "3"}
                  onClick={() => {
                    props.onLayoutChange?.("3");
                    setShowLayoutMenu(false);
                    layoutButtonRef.current?.focus();
                  }}
                  className={cn(
                    "w-full text-left px-2 py-1.5 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center gap-2",
                    currentLayout === "3" ? "text-[#9ac7e5] bg-[#538bb2]/18 font-semibold" : "text-[#c4d2de]"
                  )}
                >
                  <Grid2X2 className="h-3 w-3" />
                  <span>3 Charts (1 Left + 2 Right)</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentLayout === "4"}
                  onClick={() => {
                    props.onLayoutChange?.("4");
                    setShowLayoutMenu(false);
                    layoutButtonRef.current?.focus();
                  }}
                  className={cn(
                    "w-full text-left px-2 py-1.5 rounded-[4px] text-[11px] transition-colors hover:bg-white/[0.06] flex items-center gap-2",
                    currentLayout === "4" ? "text-[#9ac7e5] bg-[#538bb2]/18 font-semibold" : "text-[#c4d2de]"
                  )}
                >
                  <Grid2X2 className="h-3 w-3" />
                  <span>4 Charts (2x2 Quad)</span>
                </button>
            </PopoverContent></Popover>
          </div>
        )}

        <ChartTypeButton
          active={props.chartType === "candles"}
          label="Candles"
          onClick={() => props.onChartType("candles")}
        >
          <CandlestickChart className="h-3.5 w-3.5" />
        </ChartTypeButton>
        <ChartTypeButton
          active={props.chartType === "bars"}
          label="Bars"
          onClick={() => props.onChartType("bars")}
        >
          <BarChart3 className="h-3.5 w-3.5" />
        </ChartTypeButton>
        <ChartTypeButton
          active={props.chartType === "line"}
          label="Line"
          onClick={() => props.onChartType("line")}
        >
          <LineChart className="h-3.5 w-3.5" />
        </ChartTypeButton>
        <ChartTypeButton
          active={props.chartType === "area"}
          label="Area"
          onClick={() => props.onChartType("area")}
        >
          <AreaChart className="h-3.5 w-3.5" />
        </ChartTypeButton>

        {props.onRefresh && (
          <button
            type="button"
            className="zt-chart-toolbar-button is-icon"
            onClick={props.onRefresh}
            aria-label="Refresh chart"
            title="Refresh chart"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          className="zt-chart-toolbar-button is-icon"
          onClick={props.onSettings}
          aria-label="Open chart settings"
          title="Chart settings (Ctrl+Shift+.)"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function ChartTypeButton({
  active,
  label,
  children,
  onClick,
}: {
  active: boolean;
  label: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn("zt-chart-type-button", active && "is-active")}
      aria-label={label}
      title={label}
    >
      {children}
    </button>
  );
}
