"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  BellOff,
  BellRing,
  Copy,
  Eye,
  EyeOff,
  Layers,
  Lock,
  Plus,
  Send,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { DRAWING_LABELS } from "@/lib/chart/drawings/contracts";
import type { DrawingObject } from "@/lib/chart/contracts";
import {
  isTauriRuntime,
  listenPriceAlertsNative,
  sendTestNotificationNative,
  type AlertEvalMode,
  type CrossDirection,
} from "@/lib/desktop/runtime";
import { drawingToAlertCondition, useAlerts } from "@/stores/alerts";
import { useChartDocuments } from "@/stores/chart-documents";
import { useWorkspace } from "@/stores/workspace";
import { useMarketStream } from "@/hooks/use-market-stream";
import { usePrimaryDocument } from "./use-primary-chart-document";
import { cn } from "@/lib/utils";

function formatAnchorPrice(drawing: DrawingObject): string {
  const first = drawing.anchors[0];
  if (!first || !Number.isFinite(first.price)) return "—";
  const second = drawing.anchors[1];
  if (second && Number.isFinite(second.price) && Math.abs(second.price - first.price) > 1e-8) {
    return `${first.price.toLocaleString(undefined, { maximumFractionDigits: 4 })} → ${second.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
  }
  return first.price.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

export function ObjectsAlertsPanel() {
  const [tab, setTab] = useState<"objects" | "alerts">("objects");
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [newSymbol, setNewSymbol] = useState("");
  const [newLevel, setNewLevel] = useState("");
  const [newDirection, setNewDirection] = useState<CrossDirection>("above");
  const [newEvalMode, setNewEvalMode] = useState<AlertEvalMode>("onEvent");
  const [newOnce, setNewOnce] = useState(true);
  const [newName, setNewName] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const { id: documentId, document, chartSymbol } = usePrimaryDocument();
  const workspaceSymbol = useWorkspace((s) => s.symbol);
  const stream = useMarketStream(chartSymbol || workspaceSymbol, { trades: 1, depth: false });
  const livePrice = stream.lastTrade?.price ?? stream.derivatives?.markPrice ?? null;

  const {
    rules,
    history,
    daemonStatus,
    soundEnabled,
    hydrateAlerts,
    createQuickAlert,
    deleteRule,
    toggleRuleEnabled,
    toggleDrawingAlert,
    clearHistory,
    setSoundEnabled,
  } = useAlerts();

  useEffect(() => {
    void hydrateAlerts();
  }, [hydrateAlerts]);

  useEffect(() => {
    if (!newSymbol) setNewSymbol(chartSymbol || workspaceSymbol);
  }, [chartSymbol, newSymbol, workspaceSymbol]);

  const drawings = document?.drawings ?? [];
  const filteredDrawings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...drawings]
      .sort((a, b) => b.zOrder - a.zOrder)
      .filter((drawing) => {
        if (!q) return true;
        return (
          DRAWING_LABELS[drawing.type].toLowerCase().includes(q) ||
          (drawing.style.text?.toLowerCase().includes(q) ?? false)
        );
      });
  }, [drawings, query]);

  const armedCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);
  const store = useChartDocuments.getState();

  const submitQuickAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    const level = Number(newLevel);
    const targetSymbol = (newSymbol || chartSymbol || workspaceSymbol).trim().toUpperCase();
    if (!targetSymbol || !Number.isFinite(level) || level <= 0) {
      setStatusMsg("Enter a valid symbol and positive target price.");
      return;
    }
    await createQuickAlert({
      symbol: targetSymbol,
      name: newName.trim() || undefined,
      level,
      direction: newDirection,
      evalMode: newEvalMode,
      once: newOnce,
    });
    setNewLevel("");
    setNewName("");
    setStatusMsg(
      `Armed ${newDirection} ${newEvalMode === "onClosedBar" ? "closed-bar " : ""}alert for ${targetSymbol} @ ${level.toLocaleString()}.`,
    );
  };

  const triggerTestOsAlert = async () => {
    try {
      const backend = await sendTestNotificationNative(
        "ZTerminal · Test Alert",
        `${chartSymbol || workspaceSymbol} native Linux notifications ready.`,
      );
      setStatusMsg(backend ? `Sent via ${backend}.` : "Desktop runtime required for OS notifications.");
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to send test OS notification.");
    }
  };

  const commitInlineLabel = (drawing: DrawingObject) => {
    store.updateDrawing(documentId, drawing.id, {
      style: { ...drawing.style, text: editingText.trim() },
    });
    setEditingId(null);
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#080a12] text-foreground">
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0b0e18] px-3 py-2">
        <div className="flex items-center gap-1 rounded border border-white/[0.08] bg-[#101423] p-0.5">
          <button
            type="button"
            onClick={() => setTab("objects")}
            className={cn(
              "flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors",
              tab === "objects"
                ? "bg-[#538bb2]/25 text-[#9ac7e5]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Object Tree ({drawings.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("alerts")}
            className={cn(
              "flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors",
              tab === "alerts"
                ? "bg-[#538bb2]/25 text-[#9ac7e5]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Bell className="h-3.5 w-3.5" />
            <span>Price & Line Alerts ({armedCount})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setSoundEnabled(!soundEnabled)}
          className="flex h-7 items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] px-2 text-[10px] text-muted-foreground hover:text-foreground"
          title={soundEnabled ? "Mute alert sound" : "Enable alert sound"}
          aria-pressed={soundEnabled}
        >
          {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          <span>{soundEnabled ? "Sound" : "Muted"}</span>
        </button>
      </div>

      {tab === "objects" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
          <div className="flex items-center gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search chart drawings…"
              aria-label="Search chart drawings"
              className="flex-1 rounded border border-white/[0.09] bg-[#101422] px-2.5 py-1.5 text-[11px] text-foreground placeholder:text-muted-foreground focus:border-[#a78bfa]/60 focus:outline-none"
            />
            <button
              type="button"
              disabled={!drawings.some((d) => !d.locked)}
              onClick={() => store.clearDrawings(documentId)}
              className="rounded border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[10px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
            >
              Clear Unlocked
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {filteredDrawings.length === 0 ? (
              <div className="grid h-40 place-items-center rounded border border-dashed border-white/10 text-center text-[11px] text-muted-foreground">
                <div>
                  <Layers className="mx-auto mb-1.5 h-5 w-5 opacity-50" />
                  <p>{drawings.length === 0 ? "No drawings on the active chart yet." : "No drawings match your search."}</p>
                </div>
              </div>
            ) : (
              filteredDrawings.map((drawing) => {
                const label = DRAWING_LABELS[drawing.type];
                const armed = rules.some((rule) => rule.drawingId === drawing.id && rule.enabled);
                const alertable = drawingToAlertCondition(drawing) !== null;
                return (
                  <div
                    key={drawing.id}
                    className="flex items-center gap-2 rounded-md border border-white/[0.07] bg-[#0e1220] px-2.5 py-2 text-[11px] transition-colors hover:border-[#a78bfa]/40"
                  >
                    <span
                      className="h-3 w-3 shrink-0 rounded-full border border-white/20"
                      style={{ backgroundColor: drawing.style.color }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      {editingId === drawing.id ? (
                        <input
                          autoFocus
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          onBlur={() => commitInlineLabel(drawing)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitInlineLabel(drawing);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          className="w-full rounded border border-[#a78bfa]/60 bg-[#070910] px-1.5 py-0.5 text-[11px] text-foreground focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onDoubleClick={() => {
                            setEditingId(drawing.id);
                            setEditingText(drawing.style.text ?? "");
                          }}
                          className="block max-w-full truncate text-left font-medium text-foreground hover:text-[#c4b5fd]"
                          title="Double-click to edit label"
                        >
                          {drawing.style.text?.trim() || label}
                        </button>
                      )}
                      <div className="flex items-center gap-2 font-mono-num text-[9.5px] text-muted-foreground">
                        <span>{label}</span>
                        <span>·</span>
                        <span>{formatAnchorPrice(drawing)}</span>
                        <span>·</span>
                        <span>z:{drawing.zOrder}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => store.updateDrawing(documentId, drawing.id, { zOrder: drawing.zOrder + 1 })}
                        className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                        title="Bring forward"
                        aria-label={`Move ${label} forward`}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => store.updateDrawing(documentId, drawing.id, { zOrder: drawing.zOrder - 1 })}
                        className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                        title="Send backward"
                        aria-label={`Move ${label} backward`}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      {alertable && (
                        <button
                          type="button"
                          onClick={() => void toggleDrawingAlert(chartSymbol || workspaceSymbol, drawing)}
                          className={cn(
                            "grid h-6 w-6 place-items-center rounded transition-colors",
                            armed
                              ? "bg-[#538bb2]/25 text-[#9ac7e5]"
                              : "text-muted-foreground hover:bg-white/10 hover:text-foreground",
                          )}
                          title={armed ? "Disarm line-cross alert" : "Arm line-cross alert"}
                          aria-label={`${armed ? "Remove" : "Arm"} alert for ${label}`}
                        >
                          {armed ? <BellRing className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => store.updateDrawing(documentId, drawing.id, { hidden: !drawing.hidden })}
                        className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                        aria-label={`${drawing.hidden ? "Show" : "Hide"} ${label}`}
                      >
                        {drawing.hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => store.updateDrawing(documentId, drawing.id, { locked: !drawing.locked })}
                        className={cn(
                          "grid h-6 w-6 place-items-center rounded hover:bg-white/10",
                          drawing.locked ? "text-amber-400" : "text-muted-foreground hover:text-foreground",
                        )}
                        aria-label={`${drawing.locked ? "Unlock" : "Lock"} ${label}`}
                      >
                        {drawing.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => store.duplicateDrawing(documentId, drawing.id)}
                        className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                        aria-label={`Duplicate ${label}`}
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={drawing.locked}
                        onClick={() => store.deleteDrawing(documentId, drawing.id)}
                        className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                        aria-label={`Delete ${label}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          <form
            onSubmit={(e) => void submitQuickAlert(e)}
            className="grid grid-cols-2 gap-2 rounded-md border border-[#344b5f]/70 bg-[#18232d] p-2.5 text-[11px]"
          >
            <div className="col-span-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-foreground">Quick Price Alert</span>
                <span
                  data-testid="alert-daemon-status"
                  className={cn(
                    "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9.5px] font-medium",
                    daemonStatus.state === "armed"
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : daemonStatus.state === "catchUpComplete"
                        ? "border-[#538bb2]/50 bg-[#538bb2]/20 text-[#9ac7e5]"
                        : daemonStatus.state === "disconnected"
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                          : "border-[#344b5f] bg-[#233341] text-[#a6b7c7]",
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      daemonStatus.state === "armed"
                        ? "bg-emerald-400"
                        : daemonStatus.state === "catchUpComplete"
                          ? "bg-[#9ac7e5]"
                          : daemonStatus.state === "disconnected"
                            ? "bg-amber-400"
                            : "bg-[#a6b7c7]",
                    )}
                    aria-hidden="true"
                  />
                  <span>
                    {daemonStatus.state === "armed"
                      ? "Armed"
                      : daemonStatus.state === "catchUpComplete"
                        ? "Catch-up complete"
                        : daemonStatus.state === "disconnected"
                          ? "Disconnected"
                          : "Sleeping"}
                  </span>
                </span>
              </div>
              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={() => void triggerTestOsAlert()}
                  className="flex items-center gap-1 rounded border border-[#538bb2]/50 bg-[#538bb2]/20 px-2 py-0.5 text-[10px] font-medium text-[#9ac7e5] hover:bg-[#538bb2]/30"
                >
                  <Send className="h-3 w-3" />
                  <span>Test OS Alert</span>
                </button>
              )}
            </div>
            <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
              Symbol
              <input
                value={newSymbol}
                onChange={(e) => setNewSymbol(e.target.value.toUpperCase())}
                placeholder="BTCUSDT"
                className="rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 font-mono-num text-[11px] text-foreground focus:border-[#9ac7e5] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
              Condition
              <select
                value={newDirection}
                onChange={(e) => setNewDirection(e.target.value as CrossDirection)}
                className="rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 text-[11px] text-foreground focus:border-[#9ac7e5] focus:outline-none"
              >
                <option value="above">Crossing Above</option>
                <option value="below">Crossing Below</option>
                <option value="either">Crossing Either</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
              <span className="flex items-center justify-between">
                <span>Target Price</span>
                {livePrice != null && (
                  <button
                    type="button"
                    onClick={() => setNewLevel(String(livePrice))}
                    className="text-[9.5px] text-[#9ac7e5] hover:underline"
                  >
                    Use Live ({livePrice.toLocaleString(undefined, { maximumFractionDigits: 2 })})
                  </button>
                )}
              </span>
              <input
                type="number"
                step="any"
                value={newLevel}
                onChange={(e) => setNewLevel(e.target.value)}
                placeholder="100000"
                className="rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 font-mono-num text-[11px] text-foreground focus:border-[#9ac7e5] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
              Trigger
              <select
                value={newEvalMode}
                onChange={(e) => setNewEvalMode(e.target.value as AlertEvalMode)}
                className="rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 text-[11px] text-foreground focus:border-[#9ac7e5] focus:outline-none"
              >
                <option value="onEvent">On tick</option>
                <option value="onClosedBar">On closed bar</option>
              </select>
            </label>
            <label className="col-span-2 flex flex-col gap-1 text-[10px] text-muted-foreground">
              Note (optional)
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Breakout level"
                className="rounded border border-[#344b5f] bg-[#10171d] px-2 py-1 text-[11px] text-foreground focus:border-[#9ac7e5] focus:outline-none"
              />
            </label>
            <div className="col-span-2 flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={newOnce}
                  onChange={(e) => setNewOnce(e.target.checked)}
                />
                <span>Trigger once (auto-disarm)</span>
              </label>
              <button
                type="submit"
                className="flex items-center gap-1 rounded bg-[#9ac7e5] px-3 py-1 text-[11px] font-semibold text-[#142532] hover:bg-[#b4d7ee]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Alert</span>
              </button>
            </div>
            {statusMsg && (
              <p role="status" className="col-span-2 text-[10px] text-[#9ac7e5]">
                {statusMsg}
              </p>
            )}
          </form>

          <section className="space-y-1.5">
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Active Rules ({rules.length})
            </h3>
            {rules.length === 0 ? (
              <p className="rounded border border-dashed border-white/10 p-3 text-center text-[11px] text-muted-foreground">
                No alerts configured. Arm one above or click the Bell on any chart drawing.
              </p>
            ) : (
              rules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex items-center gap-2 rounded-md border border-white/[0.07] bg-[#0e1220] px-2.5 py-2 text-[11px]"
                >
                  <button
                    type="button"
                    onClick={() => void toggleRuleEnabled(rule.id)}
                    className={cn(
                      "grid h-6 w-6 shrink-0 place-items-center rounded",
                      rule.enabled
                        ? "bg-[#538bb2]/25 text-[#9ac7e5]"
                        : "bg-white/5 text-muted-foreground",
                    )}
                    title={rule.enabled ? "Disable alert" : "Enable alert"}
                    aria-label={rule.enabled ? `Disable ${rule.name}` : `Enable ${rule.name}`}
                  >
                    {rule.enabled ? <BellRing className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">{rule.name}</span>
                      {rule.drawingId && (
                        <span className="rounded bg-[#a78bfa]/15 px-1 py-0.5 text-[9px] text-[#c4b5fd]">
                          DRAWING
                        </span>
                      )}
                      {rule.once && (
                        <span className="rounded bg-white/10 px-1 py-0.5 text-[9px] text-muted-foreground">
                          ONCE
                        </span>
                      )}
                    </div>
                    <p className="font-mono-num text-[9.5px] text-muted-foreground">
                      {rule.symbol} ·{" "}
                      {rule.condition.kind === "horizontalCross"
                        ? `${rule.condition.direction} ${rule.condition.level.toLocaleString()}`
                        : `trendline ${rule.condition.direction} (${rule.condition.p1.toFixed(2)} → ${rule.condition.p2.toFixed(2)})`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deleteRule(rule.id)}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-rose-500/20 hover:text-rose-300"
                    aria-label={`Delete alert ${rule.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Triggered History ({history.length})
              </h3>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => void clearHistory()}
                  className="text-[10px] text-muted-foreground hover:text-foreground"
                >
                  Clear log
                </button>
              )}
            </div>
            {history.length === 0 ? (
              <p className="rounded border border-dashed border-white/10 p-2.5 text-center text-[10px] text-muted-foreground">
                No triggered events recorded yet.
              </p>
            ) : (
              <div className="space-y-1">
                {history.slice(0, 30).map((evt, idx) => (
                  <div
                    key={`${evt.ruleId}-${evt.triggeredAtMs}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded border border-white/[0.06] bg-white/[0.02] px-2 py-1.5 font-mono-num text-[10px]"
                  >
                    <div className="min-w-0 flex-1">
                      <span className={evt.direction === "above" ? "text-emerald-400" : "text-rose-400"}>
                        {evt.direction === "above" ? "▲" : "▼"}
                      </span>{" "}
                      <span className="font-semibold text-foreground">{evt.symbol}</span>{" "}
                      <span className="text-muted-foreground">{evt.message}</span>
                    </div>
                    <span className="shrink-0 text-[9px] text-muted-foreground">
                      {new Date(evt.triggeredAtMs).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** Global toast host subscribed to Rust `price-alert-triggered` events. */
export function AlertToastHost() {
  const toasts = useAlerts((s) => s.toasts);
  const dismissToast = useAlerts((s) => s.dismissToast);
  const recordTrigger = useAlerts((s) => s.recordTrigger);
  const hydrateAlerts = useAlerts((s) => s.hydrateAlerts);

  useEffect(() => {
    void hydrateAlerts();
    let dispose: (() => void) | undefined;
    let active = true;
    void listenPriceAlertsNative((event) => {
      if (active) recordTrigger(event);
    }).then((unlisten) => {
      if (active) dispose = unlisten;
      else unlisten();
    });
    return () => {
      active = false;
      dispose?.();
    };
  }, [hydrateAlerts, recordTrigger]);

  if (!toasts.length) return null;
  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-[90] flex w-80 flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <div
          key={`${toast.ruleId}-${toast.triggeredAtMs}`}
          className="pointer-events-auto flex items-start gap-2 rounded-md border border-[#a78bfa]/40 bg-[#0d1020]/95 p-3 shadow-2xl backdrop-blur-md"
        >
          <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[#c4b5fd]" />
          <div className="min-w-0 flex-1 text-[11px]">
            <p className="font-semibold text-foreground">{toast.symbol} · {toast.name}</p>
            <p className="font-mono-num text-[10px] text-muted-foreground">{toast.message}</p>
          </div>
          <button
            type="button"
            onClick={() => dismissToast(toast.ruleId, toast.triggeredAtMs)}
            aria-label="Dismiss alert notification"
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
