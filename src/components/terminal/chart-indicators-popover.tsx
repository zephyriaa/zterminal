"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ArrowLeft, Check, ChevronDown, ChevronRight, Eye, EyeOff, Layers3, RefreshCw, RotateCcw, Search, Settings2, Sparkles, Star, Trash2, Undo2, X } from "lucide-react";
import { useStudies } from "@/stores/studies";
import { INDICATOR_LIBRARY, resetStudy, searchIndicators, validateStudy, type IndicatorInstance } from "@/lib/indicator-library";
import {
  BIG_TRADES_OVERLAY_ID,
  CVD_OVERLAY_ID,
  FOOTPRINT_OVERLAY_ID,
  GEX_WALLS_OVERLAY_ID,
  HEATMAP_OVERLAY_ID,
  LIQUIDATIONS_OVERLAY_ID,
  OPEN_LEVELS_OVERLAY_ID,
  OPTIONS_FLOW_OVERLAY_ID,
  OVERLAY_REGISTRY,
  WORKFLOW_BUNDLES,
  createBigTradesOverlay,
  createDefaultOverlay,
  createSmartBigTradesOverlay,
  sanitizeBigTradesSettings,
  searchOverlays,
  type BigTradesDetectionMode,
  type BigTradesOverlaySettings,
  type ChartOverlayInstance,
  type OverlayDefinition,
} from "@/lib/chart/overlays/contracts";
import { formatCompactUsd } from "@/lib/chart/overlays/big-trades";
import type { BigOrdersCoverageReport } from "@/lib/market/historical-trades";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const COMMON_STUDY_IDS = ["ema20", "sma20", "vwap", "rsi14", "macd", "bollinger20", "atr14"] as const;
const COMMON_OVERLAY_IDS = [BIG_TRADES_OVERLAY_ID] as const;

type PickerItem =
  | { kind: "study"; key: string; id: string; label: string; description: string; group: "Common" | "Favorites" | "Studies"; badge: string; badgeTone: "hist" | "live" | "warn" | "muted" }
  | { kind: "overlay"; key: string; id: string; label: string; description: string; group: "Common" | "Order Flow" | "Options"; badge: string; badgeTone: "hist" | "live" | "warn" | "muted"; def: OverlayDefinition };

function overlayAvailabilityBadge(def: OverlayDefinition): { badge: string; badgeTone: "hist" | "live" | "warn" | "muted" } {
  if (def.id === BIG_TRADES_OVERLAY_ID || def.id === CVD_OVERLAY_ID || def.id === FOOTPRINT_OVERLAY_ID) {
    return { badge: "Historical · Gate/Binance", badgeTone: "hist" };
  }
  if (def.id === OPEN_LEVELS_OVERLAY_ID) {
    return { badge: "Historical", badgeTone: "hist" };
  }
  if (def.id === HEATMAP_OVERLAY_ID) {
    return { badge: "Live L2 only", badgeTone: "live" };
  }
  if (def.id === LIQUIDATIONS_OVERLAY_ID) {
    return { badge: "Live only", badgeTone: "live" };
  }
  if (def.id === GEX_WALLS_OVERLAY_ID || def.id === OPTIONS_FLOW_OVERLAY_ID) {
    return { badge: "Live Deribit", badgeTone: "warn" };
  }
  return { badge: "Live", badgeTone: "muted" };
}

function badgeClass(tone: "hist" | "live" | "warn" | "muted") {
  if (tone === "hist") return "border-[#538bb2]/45 bg-[#538bb2]/16 text-[#9ac7e5]";
  if (tone === "live") return "border-emerald-400/35 bg-emerald-500/12 text-emerald-300";
  if (tone === "warn") return "border-amber-400/35 bg-amber-500/12 text-amber-300";
  return "border-white/[0.12] bg-white/[0.04] text-muted-foreground";
}

function coverageToneClass(state: BigOrdersCoverageReport["state"]) {
  if (state === "covered") return "border-emerald-400/40 bg-emerald-500/14 text-emerald-300";
  if (state === "partial" || state === "loading") return "border-amber-400/40 bg-amber-500/14 text-amber-300";
  if (state === "unavailable") return "border-rose-400/40 bg-rose-500/14 text-rose-300";
  return "border-white/[0.14] bg-white/[0.06] text-[#c4d2de]";
}

function formatUtcShort(ms: number | null) {
  if (!ms || !Number.isFinite(ms)) return "—";
  return new Date(ms).toISOString().slice(5, 16).replace("T", " ") + " UTC";
}

const BIG_ORDER_PRESETS = [
  { label: "Auto (top 2%)", min: 50_000, auto: true },
  { label: "$25K+", min: 25_000, auto: false },
  { label: "$100K+", min: 100_000, auto: false },
  { label: "$500K+", min: 500_000, auto: false },
  { label: "$1M+", min: 1_000_000, auto: false },
];

export type ChartIndicatorsInspectorTarget =
  | { kind: "study"; id: string }
  | { kind: "big-orders" }
  | null;

export interface ChartIndicatorsPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  initialInspector?: ChartIndicatorsInspectorTarget;
  onClearInitialInspector?: () => void;
  overlays: readonly ChartOverlayInstance[];
  onSetOverlay?: (overlay: ChartOverlayInstance) => void;
  onRemoveOverlay?: (id: string) => void;
  onOpenOptionsHub?: () => void;
  bigOrdersCoverage?: BigOrdersCoverageReport | null;
  bigOrdersResolvedThreshold?: number | null;
  onBackfillBigOrders?: () => void;
  archived?: boolean;
}

export function ChartIndicatorsPopover({
  open,
  onOpenChange,
  triggerRef,
  initialInspector = null,
  onClearInitialInspector,
  overlays,
  onSetOverlay,
  onRemoveOverlay,
  onOpenOptionsHub,
  bigOrdersCoverage = null,
  bigOrdersResolvedThreshold = null,
  onBackfillBigOrders,
  archived = false,
}: ChartIndicatorsPopoverProps) {
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const resolvedTriggerRef = triggerRef ?? internalTriggerRef;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const { instances, favorites, add, update, remove, toggleFavorite } = useStudies();
  const [tab, setTab] = useState<"browse" | "on-chart">("browse");
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [inspector, setInspector] = useState<ChartIndicatorsInspectorTarget>(null);
  const [showPresets, setShowPresets] = useState(false);
  const [notice, setNotice] = useState("");
  const [presetUndo, setPresetUndo] = useState<{ label: string; replacedCount: number; previousOverlays: ChartOverlayInstance[] } | null>(null);

  useEffect(() => {
    if (open && initialInspector) {
      setInspector(initialInspector);
      onClearInitialInspector?.();
    } else if (!open) {
      setInspector(null);
      setQuery("");
      setActiveIndex(0);
    }
  }, [open, initialInspector, onClearInitialInspector]);

  useEffect(() => {
    if (!open || inspector || tab !== "browse") return;
    const id = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open, inspector, tab]);

  const activeOverlays = useMemo(() => overlays.filter(o => o.visible), [overlays]);
  const bigOverlay = useMemo(
    () => overlays.find(o => o.id === BIG_TRADES_OVERLAY_ID && o.type === "big-trades"),
    [overlays],
  );
  const bigSettings = useMemo(() => sanitizeBigTradesSettings(bigOverlay?.settings), [bigOverlay]);

  const browseItems = useMemo<PickerItem[]>(() => {
    const trimmed = query.trim();
    const matchedStudies = searchIndicators(trimmed);
    const matchedOverlays = searchOverlays(trimmed).filter(item => item.id !== "order-flow.context");

    const studyToItem = (item: (typeof INDICATOR_LIBRARY)[number], group: "Common" | "Favorites" | "Studies"): PickerItem => ({
      kind: "study",
      key: `${group}:study:${item.id}`,
      id: item.id,
      label: item.name,
      description: item.description,
      group,
      badge: "Historical",
      badgeTone: "hist",
    });

    const overlayToItem = (def: OverlayDefinition, group: "Common" | "Order Flow" | "Options"): PickerItem => {
      const { badge, badgeTone } = overlayAvailabilityBadge(def);
      return {
        kind: "overlay",
        key: `${group}:overlay:${def.id}`,
        id: def.id,
        label: def.label,
        description: def.description,
        group,
        badge,
        badgeTone,
        def,
      };
    };

    if (trimmed) {
      return [
        ...matchedStudies.map(item => studyToItem(item, "Studies")),
        ...matchedOverlays
          .filter(def => def.category !== "options")
          .map(def => overlayToItem(def, "Order Flow")),
        ...matchedOverlays
          .filter(def => def.category === "options")
          .map(def => overlayToItem(def, "Options")),
      ];
    }

    const out: PickerItem[] = [];
    for (const favId of favorites) {
      const found = INDICATOR_LIBRARY.find(item => item.id === favId);
      if (found) out.push(studyToItem(found, "Favorites"));
    }
    for (const commonId of COMMON_STUDY_IDS) {
      const found = INDICATOR_LIBRARY.find(item => item.id === commonId);
      if (found) out.push(studyToItem(found, "Common"));
    }
    for (const overlayId of COMMON_OVERLAY_IDS) {
      const found = OVERLAY_REGISTRY.find(item => item.id === overlayId);
      if (found) out.push(overlayToItem(found, "Common"));
    }
    for (const item of INDICATOR_LIBRARY) {
      if (!(COMMON_STUDY_IDS as readonly string[]).includes(item.id)) {
        out.push(studyToItem(item, "Studies"));
      }
    }
    for (const def of matchedOverlays) {
      if ((COMMON_OVERLAY_IDS as readonly string[]).includes(def.id)) continue;
      out.push(overlayToItem(def, def.category === "options" ? "Options" : "Order Flow"));
    }
    return out;
  }, [favorites, query]);

  useEffect(() => {
    setActiveIndex(idx => Math.min(Math.max(0, browseItems.length - 1), idx));
  }, [browseItems.length]);

  useEffect(() => {
    if (!open || tab !== "browse" || inspector || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-picker-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open, tab, inspector]);

  const closeAndRestoreFocus = () => {
    onOpenChange(false);
    window.requestAnimationFrame(() => resolvedTriggerRef.current?.focus());
  };

  const addOrToggleItem = (item: PickerItem) => {
    if (item.kind === "study") {
      if (instances.length >= 50) {
        setNotice("The chart supports up to 50 indicator instances.");
        return;
      }
      add(item.id);
      setNotice(`Added ${item.label} to chart.`);
      return;
    }
    const existing = overlays.find(o => o.id === item.id && o.visible);
    if (existing) {
      onRemoveOverlay?.(item.id);
      setNotice(`Removed ${item.label} from chart.`);
    } else {
      const created = createDefaultOverlay(item.id);
      if (created) onSetOverlay?.(created);
      setNotice(`Added ${item.label} to chart.`);
    }
  };

  const applyPreset = (bundleId: string) => {
    const bundle = WORKFLOW_BUNDLES.find(b => b.id === bundleId);
    if (!bundle) return;
    const previousOverlays = structuredClone(overlays.filter(o => o.visible));
    const desiredIds = new Set<string>(bundle.overlayIds);
    let replacedCount = 0;
    for (const prev of previousOverlays) {
      if (!desiredIds.has(prev.id)) replacedCount++;
    }
    for (const def of OVERLAY_REGISTRY) {
      if (desiredIds.has(def.id)) {
        const created = createDefaultOverlay(def.id);
        if (created) onSetOverlay?.(created);
      } else {
        onRemoveOverlay?.(def.id);
      }
    }
    setPresetUndo({ label: bundle.label, replacedCount, previousOverlays });
    setNotice(`Applied ${bundle.label} preset${replacedCount ? ` — replaced ${replacedCount} overlay${replacedCount === 1 ? "" : "s"}` : ""}.`);
  };

  const undoPreset = () => {
    if (!presetUndo) return;
    const restoreIds = new Set(presetUndo.previousOverlays.map(o => o.id));
    for (const def of OVERLAY_REGISTRY) {
      if (!restoreIds.has(def.id)) onRemoveOverlay?.(def.id);
    }
    for (const prev of presetUndo.previousOverlays) {
      onSetOverlay?.(prev);
    }
    setNotice(`Restored overlays prior to ${presetUndo.label}.`);
    setPresetUndo(null);
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (browseItems.length) setActiveIndex(i => (i + 1) % browseItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (browseItems.length) setActiveIndex(i => (i - 1 + browseItems.length) % browseItems.length);
    } else if (event.key === "Enter") {
      const target = browseItems[activeIndex];
      if (target) {
        event.preventDefault();
        addOrToggleItem(target);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        setQuery("");
        setActiveIndex(0);
      } else {
        closeAndRestoreFocus();
      }
    }
  };

  const inspectingStudy = inspector?.kind === "study"
    ? instances.find(s => s.id === inspector.id) ?? null
    : null;

  const totalOnChart = instances.length + activeOverlays.length;

  const groupsOrder: PickerItem["group"][] = ["Favorites", "Common", "Studies", "Order Flow", "Options"];
  const groupedItems = groupsOrder
    .map(group => ({ group, items: browseItems.filter(i => i.group === group) }))
    .filter(g => g.items.length > 0);

  let runningIdx = 0;

  return (
    <Popover open={open} onOpenChange={next => { if (!next) closeAndRestoreFocus(); else onOpenChange(true); }}>
      <PopoverTrigger asChild>
        <button
          ref={resolvedTriggerRef}
          type="button"
          className={cn("zt-chart-toolbar-button", open && "is-active")}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid="toolbar-indicators-button"
        >
          <Layers3 className="h-3 w-3" />
          Indicators
          {totalOnChart > 0 && (
            <span className="ml-0.5 rounded bg-[#538bb2]/22 px-1 font-mono text-[9px] text-[#9ac7e5]">
              {totalOnChart}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        collisionPadding={12}
        data-testid="indicators-popover"
        className="z-50 flex max-h-[min(560px,calc(100vh-140px))] w-[min(420px,calc(100vw-24px))] flex-col overflow-hidden rounded-[8px] border border-[#344b5f] bg-[#18232d]/98 p-0 text-[#e4ecf2] shadow-2xl backdrop-blur"
        onOpenAutoFocus={event => {
          event.preventDefault();
          if (!inspector && tab === "browse") searchInputRef.current?.focus();
        }}
        onKeyDown={event => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (inspector) {
              setInspector(null);
            } else {
              closeAndRestoreFocus();
            }
          }
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[#344b5f]/70 bg-[#10171d]/80 px-3 py-2">
          {inspector ? (
            <button
              type="button"
              onClick={() => setInspector(null)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-[#9ac7e5] hover:text-[#f1f5f9]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to list
            </button>
          ) : (
            <div className="flex items-center gap-1 rounded-[5px] bg-[#10171d] p-0.5" role="tablist" aria-label="Indicators view">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "on-chart"}
                onClick={() => setTab("on-chart")}
                className={cn(
                  "rounded-[4px] px-2.5 py-1 text-[11px] font-medium transition-colors",
                  tab === "on-chart" ? "bg-[#233341] text-[#f1f5f9]" : "text-[#a6b7c7] hover:text-[#f1f5f9]",
                )}
              >
                On chart ({totalOnChart})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "browse"}
                onClick={() => setTab("browse")}
                className={cn(
                  "rounded-[4px] px-2.5 py-1 text-[11px] font-medium transition-colors",
                  tab === "browse" ? "bg-[#233341] text-[#f1f5f9]" : "text-[#a6b7c7] hover:text-[#f1f5f9]",
                )}
              >
                Browse
              </button>
            </div>
          )}
          <button
            type="button"
            aria-label="Close indicators picker"
            onClick={closeAndRestoreFocus}
            className="grid h-6 w-6 place-items-center rounded text-[#a6b7c7] hover:bg-white/[0.06] hover:text-[#f1f5f9]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Live confirmation / Preset Undo Banner */}
        {(notice || presetUndo) && (
          <div className="flex items-center justify-between gap-2 border-b border-[#344b5f]/60 bg-[#233341]/55 px-3 py-1.5 text-[10.5px] text-[#c4d2de]" role="status" aria-live="polite">
            <span className="truncate">{notice}</span>
            {presetUndo && (
              <button
                type="button"
                onClick={undoPreset}
                className="flex flex-shrink-0 items-center gap-1 rounded border border-[#9ac7e5]/45 bg-[#538bb2]/22 px-2 py-0.5 text-[10px] font-semibold text-[#f1f5f9] hover:bg-[#538bb2]/35"
              >
                <Undo2 className="h-3 w-3" />
                Undo
              </button>
            )}
          </div>
        )}

        {/* Body */}
        {inspector?.kind === "big-orders" ? (
          <BigOrdersInspector
            overlay={bigOverlay}
            settings={bigSettings}
            coverage={bigOrdersCoverage}
            resolvedThreshold={bigOrdersResolvedThreshold}
            onSetOverlay={onSetOverlay}
            onRemoveOverlay={onRemoveOverlay}
            onBackfill={onBackfillBigOrders}
            archived={archived}
            onNotice={setNotice}
          />
        ) : inspectingStudy ? (
          <CompactStudyInspector
            study={inspectingStudy}
            onSave={next => {
              update(next);
              setNotice(`Updated ${next.name}.`);
              setInspector(null);
            }}
            onReset={() => {
              const reset = resetStudy(inspectingStudy);
              update({ ...reset, name: inspectingStudy.name });
              setNotice(`Reset ${inspectingStudy.name} to defaults.`);
            }}
            onRemove={() => {
              remove(inspectingStudy.id);
              setNotice(`Removed ${inspectingStudy.name}.`);
              setInspector(null);
            }}
          />
        ) : tab === "on-chart" ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1.5 scroll-thin" data-testid="indicators-on-chart-list">
            {activeOverlays.map(item => {
              const def = OVERLAY_REGISTRY.find(d => d.id === item.id);
              const isBig = item.id === BIG_TRADES_OVERLAY_ID;
              const modeLabel = isBig
                ? `${bigSettings.detectionMode === "burst_clusters" ? "Burst Clusters" : "Large Trades"} · ${bigSettings.autoThreshold ? `Auto (${formatCompactUsd(bigOrdersResolvedThreshold ?? bigSettings.minimumNotional)})` : `${formatCompactUsd(bigSettings.minimumNotional)}+`}`
                : def?.category ?? "overlay";
              return (
                <div key={item.id} className="flex items-center justify-between gap-2 rounded-[6px] border border-[#344b5f]/70 bg-[#10171d]/70 px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <strong className="truncate text-[11.5px] font-semibold text-[#f1f5f9]">{def?.label ?? item.id}</strong>
                      {isBig && bigOrdersCoverage && (
                        <span className={cn("rounded border px-1.5 py-0.2 font-mono text-[9px]", coverageToneClass(bigOrdersCoverage.state))}>
                          {bigOrdersCoverage.label}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[10px] text-[#a6b7c7]">{modeLabel}</p>
                  </div>
                  <div className="flex flex-shrink-0 items-center gap-1">
                    {isBig && (
                      <button
                        type="button"
                        aria-label="Edit Big Orders"
                        onClick={() => setInspector({ kind: "big-orders" })}
                        className="rounded border border-[#344b5f] px-1.5 py-1 text-[10px] text-[#c4d2de] hover:border-[#9ac7e5]/50 hover:text-[#f1f5f9]"
                      >
                        <Settings2 className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${def?.label ?? item.id}`}
                      onClick={() => { onRemoveOverlay?.(item.id); setNotice(`Removed ${def?.label ?? item.id}.`); }}
                      className="rounded border border-[#344b5f] px-1.5 py-1 text-[10px] text-[#a6b7c7] hover:border-rose-400/50 hover:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })}
            {instances.map(study => (
              <div key={study.id} className="flex items-center justify-between gap-2 rounded-[6px] border border-[#344b5f]/70 bg-[#10171d]/70 px-2.5 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ background: study.outputs[0]?.color ?? "#9ac7e5" }} />
                    <strong className={cn("truncate text-[11.5px] font-semibold", study.enabled ? "text-[#f1f5f9]" : "text-[#7d90a3]")}>{study.name}</strong>
                  </div>
                  <p className="truncate text-[10px] text-[#a6b7c7]">
                    {study.enabled ? `${study.paneId} · ${study.inputs.length !== undefined ? `len ${study.inputs.length}` : study.kind}` : "Hidden"}
                  </p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`${study.enabled ? "Hide" : "Show"} ${study.name}`}
                    onClick={() => update({ ...study, enabled: !study.enabled })}
                    className="rounded border border-[#344b5f] px-1.5 py-1 text-[10px] text-[#c4d2de] hover:border-[#9ac7e5]/50 hover:text-[#f1f5f9]"
                  >
                    {study.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    aria-label={`Edit ${study.name}`}
                    onClick={() => setInspector({ kind: "study", id: study.id })}
                    className="rounded border border-[#344b5f] px-1.5 py-1 text-[10px] text-[#c4d2de] hover:border-[#9ac7e5]/50 hover:text-[#f1f5f9]"
                  >
                    <Settings2 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${study.name}`}
                    onClick={() => { remove(study.id); setNotice(`Removed ${study.name}.`); }}
                    className="rounded border border-[#344b5f] px-1.5 py-1 text-[10px] text-[#a6b7c7] hover:border-rose-400/50 hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
            {totalOnChart === 0 && (
              <p className="px-3 py-6 text-center text-[11px] text-[#a6b7c7]">
                No indicators or overlays on this chart yet. Switch to Browse to add one.
              </p>
            )}
          </div>
        ) : (
          <>
            {/* Search row */}
            <div className="flex items-center gap-2 border-b border-[#344b5f]/65 bg-[#10171d]/60 px-3 py-2">
              <Search className="h-3.5 w-3.5 flex-shrink-0 text-[#89a0b4]" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={event => { setQuery(event.target.value); setActiveIndex(0); }}
                onKeyDown={onSearchKeyDown}
                placeholder="Search RSI, EMA, VWAP, Big Orders, Footprint…"
                aria-label="Search indicators and overlays"
                aria-activedescendant={browseItems[activeIndex] ? `picker-opt-${activeIndex}` : undefined}
                aria-controls="indicators-picker-listbox"
                className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[#f1f5f9] placeholder:text-[#7b90a3] focus:outline-none"
              />
              <kbd className="hidden rounded border border-[#344b5f] px-1 py-0.5 font-mono text-[9px] text-[#89a0b4] sm:inline">↑↓ Enter</kbd>
            </div>

            {/* Grouped Results */}
            <div ref={listRef} id="indicators-picker-listbox" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-2 space-y-2 scroll-thin">
              {groupedItems.map(section => (
                <div key={section.group} className="space-y-1">
                  <div className="px-1.5 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#8399ad]">
                    {section.group}
                  </div>
                  {section.items.map(item => {
                    const idx = runningIdx++;
                    const isHighlighted = idx === activeIndex;
                    const isActiveOverlay = item.kind === "overlay" && overlays.some(o => o.id === item.id && o.visible);
                    const studyMatches = item.kind === "study" ? instances.filter(s => s.definitionId === item.id) : [];
                    const isFav = item.kind === "study" && favorites.includes(item.id);
                    return (
                      <div
                        key={item.key}
                        id={`picker-opt-${idx}`}
                        role="option"
                        aria-selected={isHighlighted}
                        data-picker-idx={idx}
                        onMouseEnter={() => setActiveIndex(idx)}
                        className={cn(
                          "flex items-start justify-between gap-2 rounded-[6px] border px-2.5 py-2 transition-colors",
                          isHighlighted
                            ? "border-[#9ac7e5]/55 bg-[#233341]"
                            : "border-transparent bg-[#10171d]/45 hover:bg-[#233341]/60",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="text-[11.5px] font-semibold text-[#f1f5f9]">{item.label}</strong>
                            <span className={cn("rounded border px-1.5 py-0.2 font-mono text-[8.5px]", badgeClass(item.badgeTone))}>
                              {item.badge}
                            </span>
                            {isActiveOverlay && (
                              <span className="inline-flex items-center gap-0.5 text-[9px] font-medium text-emerald-300">
                                <Check className="h-2.5 w-2.5" /> On chart
                              </span>
                            )}
                            {studyMatches.length > 0 && (
                              <span className="text-[9px] text-[#9ac7e5]">×{studyMatches.length}</span>
                            )}
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[10px] text-[#a6b7c7]">{item.description}</p>
                        </div>
                        <div className="flex flex-shrink-0 items-center gap-1 pt-0.5">
                          {item.kind === "study" && (
                            <button
                              type="button"
                              aria-label={`${isFav ? "Unfavorite" : "Favorite"} ${item.label}`}
                              onClick={() => toggleFavorite(item.id)}
                              className={cn("rounded p-1 text-[#7d90a3] hover:text-amber-300", isFav && "text-amber-300")}
                            >
                              <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                            </button>
                          )}
                          {item.kind === "study" && studyMatches[0] && (
                            <button
                              type="button"
                              aria-label={`Edit ${studyMatches[0].name}`}
                              onClick={() => setInspector({ kind: "study", id: studyMatches[0].id })}
                              className="rounded border border-[#344b5f] px-1.5 py-0.5 text-[10px] text-[#c4d2de] hover:border-[#9ac7e5]/50 hover:text-[#f1f5f9]"
                            >
                              Edit
                            </button>
                          )}
                          {item.kind === "overlay" && item.id === BIG_TRADES_OVERLAY_ID && (
                            <button
                              type="button"
                              aria-label="Inspect Big Orders"
                              onClick={() => setInspector({ kind: "big-orders" })}
                              className="rounded border border-[#344b5f] px-1.5 py-0.5 text-[10px] text-[#c4d2de] hover:border-[#9ac7e5]/50 hover:text-[#f1f5f9]"
                            >
                              Edit
                            </button>
                          )}
                          {item.kind === "overlay" && item.def.category === "options" && onOpenOptionsHub && (
                            <button
                              type="button"
                              onClick={() => { onOpenOptionsHub(); onOpenChange(false); }}
                              className="rounded border border-[#344b5f] px-1.5 py-0.5 text-[10px] text-[#c4d2de] hover:border-[#9ac7e5]/50"
                            >
                              Hub
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => addOrToggleItem(item)}
                            className={cn(
                              "rounded border px-2 py-0.5 text-[10px] font-medium transition-colors",
                              isActiveOverlay
                                ? "border-rose-400/40 bg-rose-500/12 text-rose-200 hover:bg-rose-500/22"
                                : "border-[#9ac7e5]/45 bg-[#538bb2]/22 text-[#f1f5f9] hover:bg-[#538bb2]/36",
                            )}
                          >
                            {isActiveOverlay ? "Remove" : "Add"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
              {browseItems.length === 0 && (
                <p className="py-6 text-center text-[11px] text-[#a6b7c7]">
                  No indicators or overlays match &ldquo;{query}&rdquo;.
                </p>
              )}
            </div>

            {/* Compact Workflow Presets Footer */}
            <div className="border-t border-[#344b5f]/70 bg-[#10171d]/75 px-3 py-1.5">
              <button
                type="button"
                onClick={() => setShowPresets(v => !v)}
                className="flex w-full items-center justify-between text-[10.5px] font-medium text-[#a6b7c7] hover:text-[#f1f5f9]"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3 w-3 text-[#9ac7e5]" />
                  Workflow presets
                </span>
                {showPresets ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>
              {showPresets && (
                <div className="mt-1.5 flex flex-wrap gap-1.5 pb-1">
                  {WORKFLOW_BUNDLES.map(bundle => (
                    <button
                      key={bundle.id}
                      type="button"
                      onClick={() => applyPreset(bundle.id)}
                      title={bundle.description}
                      className="rounded border border-[#344b5f] bg-[#233341]/70 px-2 py-1 text-[10px] font-medium text-[#d5e0ea] hover:border-[#9ac7e5]/50 hover:bg-[#538bb2]/25"
                    >
                      {bundle.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function CompactStudyInspector({
  study,
  onSave,
  onReset,
  onRemove,
}: {
  study: IndicatorInstance;
  onSave: (next: IndicatorInstance) => void;
  onReset: () => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(study);
  const [error, setError] = useState("");
  const def = INDICATOR_LIBRARY.find(item => item.id === draft.definitionId);

  return (
    <form
      className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[11px] scroll-thin"
      data-testid="study-inspector-form"
      onSubmit={event => {
        event.preventDefault();
        try {
          validateStudy(draft);
          onSave(draft);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }}
    >
      <div>
        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#89a0b4]">Study inspector · {study.kind}</span>
        <h3 className="text-[13px] font-semibold text-[#f1f5f9]">{study.name}</h3>
      </div>
      <label className="block space-y-1 text-[#a6b7c7]">
        <span>Display name</span>
        <input
          maxLength={80}
          value={draft.name}
          onChange={e => setDraft(cur => ({ ...cur, name: e.target.value }))}
          className="w-full rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 text-[#f1f5f9] focus:border-[#9ac7e5] focus:outline-none"
        />
      </label>
      <label className="flex items-center gap-2 text-[#c4d2de]">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={e => setDraft(cur => ({ ...cur, enabled: e.target.checked }))}
        />
        Visible on chart
      </label>
      {(def?.inputs ?? []).map(input => (
        <label key={input.id} className="block space-y-1 text-[#a6b7c7]">
          <span>{input.label}</span>
          <input
            aria-label={input.label}
            type="number"
            min={input.min}
            max={input.max}
            step={input.step}
            value={String(draft.inputs[input.id] ?? "")}
            onChange={e => setDraft(cur => ({
              ...cur,
              inputs: { ...cur.inputs, [input.id]: e.target.value === "" ? NaN : Number(e.target.value) },
            }))}
            className="w-full rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 font-mono text-[#f1f5f9] focus:border-[#9ac7e5] focus:outline-none"
          />
        </label>
      ))}
      <div className="space-y-2">
        {draft.outputs.map((output, index) => (
          <div key={output.id} className="flex items-center justify-between gap-2 rounded border border-[#344b5f]/65 bg-[#10171d]/55 px-2.5 py-1.5">
            <span className="text-[#d5e0ea]">{output.label}</span>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label={`${output.label} color`}
                value={output.color}
                onChange={e => setDraft(cur => ({
                  ...cur,
                  outputs: cur.outputs.map((item, i) => i === index ? { ...item, color: e.target.value } : item),
                }))}
                className="h-5 w-7 cursor-pointer rounded border border-[#344b5f] bg-transparent"
              />
              <label className="flex items-center gap-1 text-[10px] text-[#a6b7c7]">
                <input
                  type="checkbox"
                  checked={output.visible}
                  onChange={e => setDraft(cur => ({
                    ...cur,
                    outputs: cur.outputs.map((item, i) => i === index ? { ...item, visible: e.target.checked } : item),
                  }))}
                />
                Show
              </label>
            </div>
          </div>
        ))}
      </div>
      {error && <p className="text-[10.5px] text-rose-300" role="alert">{error}</p>}
      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onReset}
            className="flex items-center gap-1 rounded border border-[#344b5f] px-2 py-1 text-[10.5px] text-[#a6b7c7] hover:text-[#f1f5f9]"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
          <button
            type="button"
            onClick={onRemove}
            className="flex items-center gap-1 rounded border border-rose-400/35 bg-rose-500/10 px-2 py-1 text-[10.5px] text-rose-200 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3 w-3" />
            Remove
          </button>
        </div>
        <button
          type="submit"
          className="rounded border border-[#9ac7e5]/55 bg-[#538bb2]/30 px-3 py-1 text-[11px] font-semibold text-[#f1f5f9] hover:bg-[#538bb2]/45"
        >
          Apply
        </button>
      </div>
    </form>
  );
}

function BigOrdersInspector({
  overlay,
  settings,
  coverage,
  resolvedThreshold,
  onSetOverlay,
  onRemoveOverlay,
  onBackfill,
  archived,
  onNotice,
}: {
  overlay?: ChartOverlayInstance;
  settings: BigTradesOverlaySettings;
  coverage: BigOrdersCoverageReport | null;
  resolvedThreshold: number | null;
  onSetOverlay?: (overlay: ChartOverlayInstance) => void;
  onRemoveOverlay?: (id: string) => void;
  onBackfill?: () => void;
  archived?: boolean;
  onNotice: (msg: string) => void;
}) {
  const isOn = Boolean(overlay?.visible);
  const mode: BigTradesDetectionMode = settings.detectionMode === "burst_clusters" ? "burst_clusters" : "large_trades";
  const applyPatch = (patch: Partial<BigTradesOverlaySettings>) => {
    const base = overlay ?? createBigTradesOverlay();
    onSetOverlay?.({
      ...base,
      visible: true,
      settings: sanitizeBigTradesSettings({ ...settings, ...patch }),
    });
  };
  const effectiveThreshold = resolvedThreshold ?? settings.minimumNotional;

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[11px] scroll-thin" data-testid="big-orders-inspector">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#89a0b4]">Order Flow Inspector</span>
          <h3 className="text-[13px] font-semibold text-[#f1f5f9]">Big Orders</h3>
        </div>
        <button
          type="button"
          onClick={() => {
            if (isOn) {
              onRemoveOverlay?.(BIG_TRADES_OVERLAY_ID);
              onNotice("Disabled Big Orders.");
            } else {
              onSetOverlay?.(createSmartBigTradesOverlay(settings.minimumNotional, Boolean(settings.autoThreshold)));
              onNotice("Enabled Big Orders.");
            }
          }}
          className={cn(
            "rounded border px-2.5 py-1 text-[10.5px] font-semibold",
            isOn
              ? "border-rose-400/40 bg-rose-500/12 text-rose-200 hover:bg-rose-500/22"
              : "border-[#9ac7e5]/50 bg-[#538bb2]/25 text-[#f1f5f9] hover:bg-[#538bb2]/40",
          )}
        >
          {isOn ? "Disable" : "Enable"}
        </button>
      </div>

      {/* Detection Method */}
      <div className="space-y-1.5 rounded-[6px] border border-[#344b5f]/70 bg-[#10171d]/60 p-2.5">
        <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#89a0b4]">Detection method</div>
        <div className="grid grid-cols-2 gap-1.5">
          {([
            { id: "large_trades", label: "Large Trades", sub: "Single prints" },
            { id: "burst_clusters", label: "Burst Clusters", sub: "Grouped prints" },
          ] as const).map(opt => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={mode === opt.id}
              onClick={() => applyPatch({ detectionMode: opt.id })}
              className={cn(
                "rounded border px-2 py-1.5 text-left transition-colors",
                mode === opt.id
                  ? "border-[#9ac7e5] bg-[#538bb2]/28 text-[#f1f5f9]"
                  : "border-[#344b5f] bg-[#18232d] text-[#a6b7c7] hover:text-[#f1f5f9]",
              )}
            >
              <div className="text-[11px] font-semibold">{opt.label}</div>
              <div className="text-[9.5px] opacity-80">{opt.sub}</div>
            </button>
          ))}
        </div>
        {mode === "burst_clusters" ? (
          <div className="mt-2 space-y-2 border-t border-white/[0.08] pt-2">
            <p className="text-[10px] leading-relaxed text-[#a6b7c7]">
              Groups same-side prints within a time window and price step using VWAP price. A cluster represents cumulative aggressive flow — not a single exchange order.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 text-[10px] text-[#a6b7c7]">
                <span>Window (ms)</span>
                <input
                  type="number"
                  min={50}
                  max={60_000}
                  step={50}
                  value={settings.aggregationWindowMs}
                  onChange={e => applyPatch({ aggregationWindowMs: Number(e.target.value) })}
                  className="w-full rounded border border-[#344b5f] bg-[#18232d] px-2 py-1 font-mono text-[#f1f5f9]"
                />
              </label>
              <label className="space-y-1 text-[10px] text-[#a6b7c7]">
                <span>Price group (ticks)</span>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step={1}
                  value={settings.priceGroupTicks ?? 0}
                  onChange={e => applyPatch({ priceGroupTicks: Number(e.target.value) })}
                  className="w-full rounded border border-[#344b5f] bg-[#18232d] px-2 py-1 font-mono text-[#f1f5f9]"
                />
              </label>
            </div>
          </div>
        ) : (
          <p className="text-[10px] leading-relaxed text-[#a6b7c7]">
            Evaluates each exchange trade print individually. On Binance, provider `aggTrades` batch simultaneous fills at one price and are explicitly labeled as batched.
          </p>
        )}
      </div>

      {/* Threshold */}
      <div className="space-y-2 rounded-[6px] border border-[#344b5f]/70 bg-[#10171d]/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#89a0b4]">Threshold</span>
          <span className="font-mono text-[10px] text-[#9ac7e5]">
            {settings.autoThreshold ? `Auto → ${formatCompactUsd(effectiveThreshold)}` : `≥ ${formatCompactUsd(settings.minimumNotional)}`}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {BIG_ORDER_PRESETS.map(p => {
            const active = isOn && Boolean(settings.autoThreshold) === p.auto && settings.minimumNotional === p.min;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPatch({ minimumNotional: p.min, autoThreshold: p.auto })}
                className={cn(
                  "rounded border px-2 py-0.5 font-mono text-[10px] transition-colors",
                  active
                    ? "border-emerald-400/60 bg-emerald-500/18 text-emerald-200 font-semibold"
                    : "border-[#344b5f] bg-[#18232d] text-[#a6b7c7] hover:text-[#f1f5f9]",
                )}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        <label className="flex items-center justify-between gap-2 text-[10.5px] text-[#c4d2de]">
          <span>Custom floor (USD)</span>
          <input
            type="number"
            min={0}
            step={5_000}
            value={settings.minimumNotional}
            onChange={e => applyPatch({ minimumNotional: Number(e.target.value), autoThreshold: false })}
            className="w-28 rounded border border-[#344b5f] bg-[#18232d] px-2 py-1 text-right font-mono text-[#f1f5f9]"
          />
        </label>
      </div>

      {/* Trade Coverage */}
      <div className="space-y-2 rounded-[6px] border border-[#344b5f]/70 bg-[#10171d]/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#89a0b4]">Trade coverage</span>
          {coverage && (
            <span className={cn("rounded border px-1.5 py-0.2 font-mono text-[9px]", coverageToneClass(coverage.state))}>
              {coverage.label}
            </span>
          )}
        </div>
        {coverage ? (
          <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[10px] text-[#a6b7c7]">
            <span>Venue</span><span className="text-right text-[#f1f5f9]">{coverage.venueLabel}</span>
            <span>Granularity</span><span className="text-right text-[#f1f5f9]">{coverage.granularityLabel}</span>
            <span>Window</span><span className="text-right font-mono text-[#f1f5f9]">{formatUtcShort(coverage.earliestMs)} → {formatUtcShort(coverage.latestMs)}</span>
            <span>Events / hits</span><span className="text-right font-mono text-[#f1f5f9]">{coverage.tradeCount.toLocaleString()} / {coverage.matchedCount}</span>
            <span className="col-span-2 mt-1 text-[10px] leading-snug text-[#c4d2de]">{coverage.detail}</span>
          </div>
        ) : (
          <p className="text-[10px] text-[#a6b7c7]">Enable Big Orders to load trade-event coverage for this chart.</p>
        )}
        {!archived && onBackfill && (coverage?.canBackfill ?? true) && (
          <button
            type="button"
            disabled={coverage?.state === "loading"}
            onClick={onBackfill}
            className="flex w-full items-center justify-center gap-1.5 rounded border border-[#9ac7e5]/45 bg-[#538bb2]/20 px-2.5 py-1 text-[10.5px] font-medium text-[#f1f5f9] hover:bg-[#538bb2]/34 disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3 w-3", coverage?.state === "loading" && "animate-spin")} />
            {coverage?.state === "loading" ? "Backfilling visible range…" : "Backfill visible range"}
          </button>
        )}
      </div>
    </div>
  );
}
