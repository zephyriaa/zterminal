"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import {
  AreaChart,
  BarChart3,
  CandlestickChart,
  Columns2,
  Grid2X2,
  Layers3,
  LineChart,
  Maximize2,
  RefreshCw,
  Rewind,
  Rows2,
  SlidersHorizontal,
} from "lucide-react";
import type { ChartType } from "@/lib/chart/contracts";
import type { Timeframe } from "@/lib/market/types";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { MultiChartLayout } from "@/stores/multi-chart";
import { IS_DESKTOP_EXPORT, isTauriRuntime } from "@/lib/desktop/runtime";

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
  { id: "coinbase", label: "Coinbase" },
];

type Props = {
  symbol: string;
  productLabel: string;
  timeframe: Timeframe;
  archived: boolean;
  price: string;
  providerLabel: string;
  dataStatus: string;
  statusReason?: string;
  chartType: ChartType;
  indicatorsOpen: boolean;
  layout?: MultiChartLayout;
  onTimeframe: (timeframe: Timeframe) => void;
  onChartType: (chartType: ChartType) => void;
  onIndicators: () => void;
  onSettings: () => void;
  onReturnLive: () => void;
  onLayoutChange?: (layout: MultiChartLayout) => void;
  onProviderChange?: (provider: string) => void;
  replay?: boolean;
  onReplay?: () => void;
  onRefresh?: () => void;
};

export function ChartToolbar(props: Props) {
  const [showLayoutMenu, setShowLayoutMenu] = useState(false);
  const [showProviderMenu, setShowProviderMenu] = useState(false);
  const [hideCoinbase, setHideCoinbase] = useState(IS_DESKTOP_EXPORT);
  const providerButtonRef = useRef<HTMLButtonElement>(null);
  const layoutButtonRef = useRef<HTMLButtonElement>(null);
  const currentLayout = props.layout ?? "1";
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

      {props.archived && (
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
      <button
        type="button"
        className={cn("zt-chart-toolbar-button", props.indicatorsOpen && "is-active")}
        onClick={props.onIndicators}
      >
        <Layers3 className="h-3 w-3" />
        Indicators
      </button>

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
                          ? "text-[#d4c4fa] bg-[#b5a2e8]/14 font-semibold"
                          : "text-[#cfcadc]"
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
            className={cn("zt-chart-feed-indicator", props.dataStatus === "LIVE" && "is-live")}
            title={props.statusReason ?? "Research feed status"}
          >
            <i />
            {props.dataStatus}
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
                currentLayout !== "1" && "is-active font-semibold text-[#c8b6f6]"
              )}
              title="Multi-Chart Layout Grid"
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
                    currentLayout === "1" ? "text-[#d4c4fa] bg-[#b5a2e8]/14 font-semibold" : "text-[#cfcadc]"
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
                    currentLayout === "2h" ? "text-[#d4c4fa] bg-[#b5a2e8]/14 font-semibold" : "text-[#cfcadc]"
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
                    currentLayout === "2v" ? "text-[#d4c4fa] bg-[#b5a2e8]/14 font-semibold" : "text-[#cfcadc]"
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
                    currentLayout === "3" ? "text-[#d4c4fa] bg-[#b5a2e8]/14 font-semibold" : "text-[#cfcadc]"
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
                    currentLayout === "4" ? "text-[#d4c4fa] bg-[#b5a2e8]/14 font-semibold" : "text-[#cfcadc]"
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
          title="Chart settings"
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
