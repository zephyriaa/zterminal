"use client";

import { useMemo, useState } from "react";
import { Eye, EyeOff, Search, Settings2, Sparkles, Star, Trash2 } from "lucide-react";
import { useStudies } from "@/stores/studies";
import { useWorkspaceDock } from "./docking/workspace-dock-controller";
import { INDICATOR_LIBRARY, searchIndicators, validateStudy, type IndicatorInstance } from "@/lib/indicator-library";
import {
  BIG_TRADES_OVERLAY_ID,
  createBigTradesOverlay,
  createDefaultOverlay,
  createSmartBigTradesOverlay,
  OVERLAY_REGISTRY,
  sanitizeBigTradesSettings,
  searchOverlays,
  WORKFLOW_BUNDLES,
  type ChartOverlayInstance,
  type OverlayDefinition,
} from "@/lib/chart/overlays/contracts";
import type { ChartStudy } from "./terminal-chart";

export type IndicatorToggleId = "vwap" | "ema20" | "ema50" | "volume" | "profile";
type LegacyProps = { layers?: Record<IndicatorToggleId, boolean>; customStudies?: ChartStudy[]; onToggleLayer?: (id: IndicatorToggleId) => void; onCreate?: (study: ChartStudy) => void; onUpdate?: (study: ChartStudy) => void; onRemove?: (id: string) => void };
type BrowserProps = LegacyProps & { overlays?: ChartOverlayInstance[]; onSetOverlay?: (overlay: ChartOverlayInstance) => void; onRemoveOverlay?: (overlayId: string) => void };

const CATEGORIES = ["All", "Favorites", "Order Flow", "Options Flow", "Derivatives", "Momentum", "Trend", "Volatility", "Volume", "On chart"] as const;
const OVERLAY_CATEGORY_MAP: Record<string, OverlayDefinition["category"][]> = {
  "Order Flow": ["order-flow", "liquidity"],
  "Options Flow": ["options"],
  "Derivatives": ["derivatives"],
};

export function IndicatorsBrowser(props: BrowserProps) {
  const dock = useWorkspaceDock();
  const { instances, favorites, recent, add, update, remove, toggleFavorite } = useStudies();
  const [filter, setFilter] = useState<string>("All");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [activeSearchIdx, setActiveSearchIdx] = useState(0);
  const [presetUndo, setPresetUndo] = useState<{ label: string; previousOverlays: ChartOverlayInstance[] } | null>(null);
  const overlays = props.overlays ?? [];

  const filteredIndicators = useMemo(() => {
    if (filter === "Order Flow" || filter === "Options Flow" || filter === "Derivatives" || filter === "On chart") return [];
    return searchIndicators(query)
      .filter(item => filter === "All" || (filter === "Favorites" && favorites.includes(item.id)) || (filter === "Recent" && recent.includes(item.id)) || item.category === filter)
      .sort((a, b) => filter === "Recent" ? recent.indexOf(a.id) - recent.indexOf(b.id) : 0);
  }, [favorites, filter, query, recent]);

  const filteredOverlays = useMemo(() => {
    if (filter === "Favorites" || filter === "Recent" || filter === "Trend" || filter === "Momentum" || filter === "Volatility" || filter === "Volume" || filter === "On chart") return [];
    const matched = searchOverlays(query).filter(item => item.id !== "order-flow.context");
    if (filter === "All") return matched;
    const allowed = OVERLAY_CATEGORY_MAP[filter] ?? [];
    return matched.filter(item => allowed.includes(item.category));
  }, [filter, query]);

  const activeOverlays = overlays.filter(o => o.visible);

  const study = instances.find(item => item.id === editing);
  if (study) return <StudySettings study={study} onSave={next => { update(next); setEditing(null); }} onCancel={() => setEditing(null)} />;

  const addIndicator = (id: string) => {
    if (instances.length >= 50) { setNotice("The chart supports up to 50 indicator instances."); return; }
    add(id);
    setNotice(`${INDICATOR_LIBRARY.find(item => item.id === id)?.name ?? "Indicator"} added to chart.`);
  };

  const toggleOverlay = (def: OverlayDefinition) => {
    const existing = overlays.find(o => o.id === def.id && o.visible);
    if (existing) {
      props.onRemoveOverlay?.(def.id);
      setNotice(`${def.label} removed from chart.`);
    } else {
      const created = createDefaultOverlay(def.id);
      if (created) props.onSetOverlay?.(created);
      setNotice(`${def.label} added to chart.`);
    }
  };

  const applyBundle = (bundleId: string) => {
    const bundle = WORKFLOW_BUNDLES.find(b => b.id === bundleId);
    if (!bundle) return;
    const previousOverlays = structuredClone(overlays.filter(o => o.visible));
    for (const def of OVERLAY_REGISTRY) {
      if (bundle.overlayIds.includes(def.id as never)) {
        const created = createDefaultOverlay(def.id);
        if (created) props.onSetOverlay?.(created);
      } else {
        props.onRemoveOverlay?.(def.id);
      }
    }
    setPresetUndo({ label: bundle.label, previousOverlays });
    setNotice(`Applied ${bundle.label} preset.`);
  };

  const undoBundle = () => {
    if (!presetUndo) return;
    const restoreIds = new Set(presetUndo.previousOverlays.map(o => o.id));
    for (const def of OVERLAY_REGISTRY) {
      if (!restoreIds.has(def.id)) props.onRemoveOverlay?.(def.id);
    }
    for (const prev of presetUndo.previousOverlays) props.onSetOverlay?.(prev);
    setNotice(`Restored overlays prior to ${presetUndo.label}.`);
    setPresetUndo(null);
  };

  return <div className="zt-study-browser">
    <div className="zt-study-search"><Search size={14} /><input autoFocus aria-label="Search indicators" placeholder="Search RSI, Big Orders, Heatmap, CVD, Options, GEX…" value={query} onChange={event => { setQuery(event.target.value); setActiveSearchIdx(0); }} onKeyDown={event => {
      const combined = [
        ...filteredIndicators.map(item => ({ kind: "study" as const, id: item.id })),
        ...filteredOverlays.map(item => ({ kind: "overlay" as const, def: item })),
      ];
      if (event.key === "ArrowDown" && combined.length) {
        event.preventDefault();
        setActiveSearchIdx(i => (i + 1) % combined.length);
        return;
      }
      if (event.key === "ArrowUp" && combined.length) {
        event.preventDefault();
        setActiveSearchIdx(i => (i - 1 + combined.length) % combined.length);
        return;
      }
      if (event.key === "Enter" && combined[activeSearchIdx]) {
        event.preventDefault();
        const picked = combined[activeSearchIdx];
        if (picked.kind === "study") addIndicator(picked.id);
        else toggleOverlay(picked.def);
        return;
      }
      if (event.key !== "Escape") return;
      if (query) { setQuery(""); setActiveSearchIdx(0); } else dock.focusPanel("chart");
    }} /></div>
    <div className="px-2 pt-2 pb-1 flex flex-wrap gap-1" aria-label="Quick workflow presets">
      {WORKFLOW_BUNDLES.map(bundle => (
        <button
          key={bundle.id}
          type="button"
          onClick={() => applyBundle(bundle.id)}
          title={bundle.description}
          className="flex items-center gap-1 rounded-[5px] border border-[#344b5f] bg-[#233341]/50 px-2 py-1 text-[10px] font-medium text-[#c4d2de] hover:border-[#9ac7e5]/45 hover:bg-[#538bb2]/20 transition-colors"
        >
          <Sparkles size={11} className="text-[#9ac7e5]" />
          {bundle.label}
        </button>
      ))}
      {presetUndo && (
        <button
          type="button"
          onClick={undoBundle}
          className="rounded-[5px] border border-[#9ac7e5]/45 bg-[#538bb2]/22 px-2 py-1 text-[10px] font-semibold text-[#f1f5f9] hover:bg-[#538bb2]/36"
        >
          Undo {presetUndo.label}
        </button>
      )}
    </div>
    <div className="zt-study-filters" aria-label="Indicator categories">{CATEGORIES.map(value => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}{value === "On chart" ? ` (${instances.length + activeOverlays.length})` : ""}</button>)}</div>
    <p className="zt-study-help">100% local compute. Zero server calls. Settings persist automatically with this chart.</p>
    <p className="sr-only" aria-live="polite">{notice}</p>
    <div className="zt-study-list">
      {filter === "On chart" ? (
        <>
          {activeOverlays.map(item => {
            const def = OVERLAY_REGISTRY.find(d => d.id === item.id);
            return (
              <article key={item.id} className="zt-study-row">
                <div className="zt-study-row-top"><strong>{def?.label ?? item.id}</strong><span>overlay</span></div>
                <div className="zt-study-row-bottom">
                  <span>{def?.category ?? "order-flow"} / live</span>
                  <button type="button" onClick={() => props.onRemoveOverlay?.(item.id)} aria-label={`Remove ${def?.label ?? item.id}`}><Trash2 size={14} /></button>
                </div>
              </article>
            );
          })}
          {instances.map(item => <ActiveStudyRow key={item.id} item={item} onToggle={() => update({ ...item, enabled: !item.enabled })} onEdit={() => setEditing(item.id)} onRemove={() => remove(item.id)} />)}
          {!instances.length && !activeOverlays.length && <p className="p-4 text-muted-foreground">No indicators or overlays active yet. Pick one above or click a Quick Preset.</p>}
        </>
      ) : (
        <>
          {filteredOverlays.map(def => def.id === BIG_TRADES_OVERLAY_ID
            ? <BigTradesControl key={def.id} overlays={overlays} onSet={props.onSetOverlay} onRemove={props.onRemoveOverlay} />
            : (
              <article key={def.id} className="zt-study-row" data-selected={overlays.some(o => o.id === def.id && o.visible)}>
                <div className="zt-study-row-top">
                  <strong>{def.label}</strong>
                  <span className="uppercase text-[10px] tracking-wider text-muted-foreground">{def.category}</span>
                </div>
                <p>{def.description}</p>
                <div className="zt-study-row-bottom">
                  <span>{def.requires.join(", ")} · local</span>
                  <div className="flex gap-1.5">
                    {def.category === "options" && (
                      <button type="button" onClick={() => dock.openPanel("gex")}>Hub</button>
                    )}
                    <button type="button" onClick={() => toggleOverlay(def)}>
                      {overlays.some(o => o.id === def.id && o.visible) ? "Remove" : "+ Add"}
                    </button>
                  </div>
                </div>
              </article>
            )
          )}
          {filter === "Order Flow" && (
            <article className="zt-study-row">
              <strong>Live order-flow context panel</strong>
              <p>CVD, delta, footprint, observed trade profile, book metrics, and absorption/sweep details.</p>
              <button type="button" onClick={() => dock.openPanel("orderbook")}>Open Order Book / Context</button>
            </article>
          )}
          {filteredIndicators.map(item => <article key={item.id} className="zt-study-row"><div className="zt-study-row-top"><strong>{item.name}</strong><button type="button" aria-label={`${favorites.includes(item.id) ? "Unfavorite" : "Favorite"} ${item.name}`} aria-pressed={favorites.includes(item.id)} onClick={() => toggleFavorite(item.id)}><Star size={13} fill={favorites.includes(item.id) ? "currentColor" : "none"} /></button></div><p>{item.description}</p><div className="zt-study-row-bottom"><span>{item.category} / {item.display}</span><button type="button" onClick={() => addIndicator(item.id)} aria-label={`Add ${item.name}`}>+ Add</button></div></article>)}
          {!filteredOverlays.length && !filteredIndicators.length && <p className="p-4 text-muted-foreground">No supported indicators or overlays match this search.</p>}
        </>
      )}
    </div>
  </div>;
}

function ActiveStudyRow({ item, onToggle, onEdit, onRemove }: { item: IndicatorInstance; onToggle: () => void; onEdit: () => void; onRemove: () => void }) {
  return <article className="zt-study-row"><div className="zt-study-row-top"><strong style={{ color: item.outputs[0]?.color }}>{item.name}</strong><span>{item.kind}</span></div><div className="zt-study-row-bottom"><span>{item.enabled ? `${item.paneId} / ${item.outputs.filter(output => output.visible).length} plots` : "Hidden"}</span><div className="flex gap-2"><button type="button" onClick={onToggle} aria-label={`${item.enabled ? "Hide" : "Show"} ${item.name}`}>{item.enabled ? <Eye size={14} /> : <EyeOff size={14} />}</button><button type="button" onClick={onEdit} aria-label={`Edit ${item.name}`}><Settings2 size={14} /></button><button type="button" onClick={onRemove} aria-label={`Remove ${item.name}`}><Trash2 size={14} /></button></div></div></article>;
}

const BIG_ORDER_PRESETS = [
  { label: "Auto", min: 50_000, auto: true },
  { label: "$25K", min: 25_000, auto: false },
  { label: "$100K", min: 100_000, auto: false },
  { label: "$500K", min: 500_000, auto: false },
  { label: "$1M", min: 1_000_000, auto: false },
];

function BigTradesControl({ overlays, onSet, onRemove }: { overlays: ChartOverlayInstance[]; onSet?: (overlay: ChartOverlayInstance) => void; onRemove?: (overlayId: string) => void }) {
  const existing = overlays.find(overlay => overlay.id === BIG_TRADES_OVERLAY_ID && overlay.type === "big-trades");
  const settings = sanitizeBigTradesSettings(existing?.settings);
  const update = (patch: Partial<typeof settings>) => {
    const base = existing ?? createBigTradesOverlay();
    onSet?.({ ...base, visible: true, settings: sanitizeBigTradesSettings({ ...settings, ...patch }) });
  };
  return <article className="zt-study-row" data-selected={existing?.visible === true}>
    <div className="zt-study-row-top"><strong>Big Orders</strong><span>{existing?.visible ? (settings.autoThreshold ? "Auto · On" : "On chart") : "Off"}</span></div>
    <p>Adaptive whale & institutional print bubbles with notional labels and multi-print burst rings.</p>
    <div className="mt-2 flex flex-wrap gap-1">
      {BIG_ORDER_PRESETS.map(p => {
        const active = existing?.visible && Boolean(settings.autoThreshold) === p.auto && settings.minimumNotional === p.min;
        return (
          <button
            key={p.label}
            type="button"
            onClick={() => onSet?.(createSmartBigTradesOverlay(p.min, p.auto))}
            className={`rounded-[4px] border px-2 py-0.5 text-[10px] font-mono ${active ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-300" : "border-white/[0.1] text-muted-foreground hover:text-foreground"}`}
          >
            {p.label}
          </button>
        );
      })}
    </div>
    <details className="mt-2">
      <summary className="cursor-pointer text-[10px] text-muted-foreground">Custom threshold & window</summary>
      <label className="mt-2 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">Minimum quote notional<input className="w-28" type="number" min={0} step={25_000} value={settings.minimumNotional} disabled={!existing?.visible} onChange={event => update({ minimumNotional: Number(event.target.value), autoThreshold: false })} /></label>
      <label className="mt-2 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">Aggregation window (ms)<input key={settings.aggregationWindowMs} className="w-28" type="number" min={50} max={60_000} step={50} defaultValue={settings.aggregationWindowMs} disabled={!existing?.visible} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={event => { const raw = event.currentTarget.value; if (!raw.trim() || !Number.isFinite(Number(raw))) { event.currentTarget.value = String(settings.aggregationWindowMs); return; } const value = sanitizeBigTradesSettings({ ...settings, aggregationWindowMs: Number(raw) }).aggregationWindowMs; event.currentTarget.value = String(value); update({ aggregationWindowMs: value }); }} /></label>
    </details>
    <div className="zt-study-row-bottom mt-2"><span>{settings.maxVisible} max bubbles / labels {settings.showLabels !== false ? "on" : "off"}</span><button type="button" onClick={() => existing?.visible ? onRemove?.(BIG_TRADES_OVERLAY_ID) : onSet?.(createSmartBigTradesOverlay())}>{existing?.visible ? "Remove" : "+ Add"}</button></div>
  </article>;
}

function StudySettings({ study, onSave, onCancel }: { study: IndicatorInstance; onSave: (next: IndicatorInstance) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(study);
  const [error, setError] = useState("");
  return <form className="zt-study-settings" onSubmit={event => { event.preventDefault(); try { validateStudy(draft); onSave(draft); } catch (cause) { setError((cause as Error).message); } }}><span className="text-[9px] uppercase tracking-widest text-muted-foreground">Indicator instance / {study.kind}</span><h3>{study.name}</h3><label>Name<input maxLength={80} value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} /></label><label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={event => setDraft(current => ({ ...current, enabled: event.target.checked }))} />Enabled on chart</label>{(INDICATOR_LIBRARY.find(item => item.id === draft.definitionId)?.inputs ?? []).map(input => <label key={input.id}>{input.label}<input type="number" min={input.min} max={input.max} step={input.step} value={String(draft.inputs[input.id] ?? "")} onChange={event => setDraft(current => ({ ...current, inputs: { ...current.inputs, [input.id]: event.target.value === "" ? NaN : Number(event.target.value) } }))} /></label>)}{Object.entries(draft.parameterSchema ?? {}).map(([id, parameter]) => <label key={id}>{id}<input type={parameter.kind === "boolean" ? "checkbox" : parameter.kind === "string" ? "text" : "number"} min={parameter.minimum ?? undefined} max={parameter.maximum ?? undefined} step={parameter.kind === "integer" ? 1 : "any"} checked={parameter.kind === "boolean" ? Boolean(draft.inputs[id]) : undefined} value={parameter.kind === "boolean" ? undefined : String(draft.inputs[id] ?? "")} onChange={event => setDraft(current => ({ ...current, inputs: { ...current.inputs, [id]: parameter.kind === "boolean" ? event.target.checked : parameter.kind === "string" ? event.target.value : event.target.value === "" ? NaN : Number(event.target.value) } }))} /></label>)}{draft.kind === "python" && <p>Apply changes, then run Preview in the Python workbench with these parameters to calculate a matching saved evaluation.</p>}{draft.outputs.map((output, index) => <fieldset className="zt-study-output" key={output.id}><legend>{output.label}</legend><label>Color<input type="color" value={output.color} onChange={event => setDraft(current => ({ ...current, outputs: current.outputs.map((item, itemIndex) => itemIndex === index ? { ...item, color: event.target.value } : item) }))} /></label><label className="flex items-center gap-2"><input type="checkbox" checked={output.visible} onChange={event => setDraft(current => ({ ...current, outputs: current.outputs.map((item, itemIndex) => itemIndex === index ? { ...item, visible: event.target.checked } : item) }))} />Plot visible</label></fieldset>)}{error ? <p role="alert">{error}</p> : null}<div className="zt-study-settings-actions"><button type="button" onClick={onCancel}>Cancel</button><button type="submit">Apply</button></div></form>;
}
