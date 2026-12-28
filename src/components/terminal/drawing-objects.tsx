"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Bell, BellRing, Copy, Eye, EyeOff, Lock, Trash2, Unlock, X } from "lucide-react";
import type { DrawingObject } from "@/lib/chart/contracts";
import { DRAWING_LABELS } from "@/lib/chart/drawings/contracts";
import { drawingToAlertCondition, useAlerts } from "@/stores/alerts";
import { useWorkspace } from "@/stores/workspace";
import { cn } from "@/lib/utils";

export function DrawingObjects({
  drawings,
  symbol,
  onSelect,
  onUpdate,
  onDuplicate,
  onDelete,
  onClearUnlocked,
  onClose,
}: {
  drawings: DrawingObject[];
  symbol?: string;
  onSelect: (id: string) => void;
  onUpdate: (id: string, patch: Partial<DrawingObject>) => void;
  onDuplicate?: (id: string) => void;
  onDelete?: (id: string) => void;
  onClearUnlocked?: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const workspaceSymbol = useWorkspace((s) => s.symbol);
  const rules = useAlerts((s) => s.rules);
  const toggleDrawingAlert = useAlerts((s) => s.toggleDrawingAlert);
  const activeSymbol = symbol ?? workspaceSymbol;

  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...drawings]
      .sort((a, b) => b.zOrder - a.zOrder)
      .filter((drawing) => {
        if (!q) return true;
        const label = DRAWING_LABELS[drawing.type].toLowerCase();
        const note = drawing.style.text?.toLowerCase() ?? "";
        return label.includes(q) || note.includes(q);
      });
  }, [drawings, query]);

  const moveOrder = (drawing: DrawingObject, delta: number) => {
    onUpdate(drawing.id, { zOrder: drawing.zOrder + delta });
  };

  return (
    <aside
      className="zt-drawing-object-list min-w-[260px] max-w-[320px] rounded-md border border-white/10 bg-[#0b0d16]/95 p-2 shadow-2xl backdrop-blur-md"
      aria-label="Drawing objects"
    >
      <header className="mb-1.5 flex items-center justify-between gap-2 border-b border-white/[0.08] pb-1.5">
        <b className="text-[11px] font-semibold tracking-wide text-foreground">Drawing objects</b>
        <div className="flex items-center gap-1">
          {onClearUnlocked && drawings.some((d) => !d.locked) && (
            <button
              type="button"
              onClick={onClearUnlocked}
              className="rounded px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/15"
              title="Remove all unlocked drawings"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawing objects"
            className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>
      {drawings.length > 0 && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter objects…"
          aria-label="Filter drawing objects"
          className="mb-1.5 w-full rounded border border-white/10 bg-[#121524] px-2 py-1 text-[10px] text-foreground placeholder:text-muted-foreground focus:border-[#a78bfa]/60 focus:outline-none"
        />
      )}
      {sorted.length === 0 && (
        <p className="py-2 text-center text-[10px] text-muted-foreground">
          {drawings.length === 0 ? "No drawings on this chart." : "No matching objects."}
        </p>
      )}
      <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
        {sorted.map((drawing) => {
          const label = DRAWING_LABELS[drawing.type];
          const armed = rules.some((rule) => rule.drawingId === drawing.id && rule.enabled);
          const alertable = drawingToAlertCondition(drawing) !== null;
          return (
            <div
              key={drawing.id}
              data-drawing-id={drawing.id}
              className="flex items-center gap-1 rounded border border-white/[0.06] bg-white/[0.02] px-1.5 py-1 text-[10px] hover:border-[#a78bfa]/35"
            >
              <button
                type="button"
                onClick={() => onSelect(drawing.id)}
                className="min-w-0 flex-1 truncate text-left font-medium text-foreground hover:text-[#c4b5fd]"
                title={drawing.style.text || label}
              >
                {drawing.style.text?.trim() || label}
              </button>
              <button
                type="button"
                aria-label={`Move ${label} forward`}
                onClick={() => moveOrder(drawing, 1)}
                className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                title="Bring forward"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={`Move ${label} backward`}
                onClick={() => moveOrder(drawing, -1)}
                className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                title="Send backward"
              >
                <ArrowDown className="h-3 w-3" />
              </button>
              {alertable && (
                <button
                  type="button"
                  aria-label={`${armed ? "Remove" : "Arm"} alert for ${label}`}
                  onClick={() => void toggleDrawingAlert(activeSymbol, drawing)}
                  className={cn(
                    "grid h-5 w-5 place-items-center rounded transition-colors",
                    armed
                      ? "bg-[#a78bfa]/20 text-[#c4b5fd]"
                      : "text-muted-foreground hover:bg-white/10 hover:text-foreground",
                  )}
                  title={armed ? "Remove line-cross alert" : "Add line-cross alert"}
                >
                  {armed ? <BellRing className="h-3 w-3" /> : <Bell className="h-3 w-3" />}
                </button>
              )}
              <button
                type="button"
                aria-label={`${drawing.hidden ? "Show" : "Hide"} ${label}`}
                onClick={() => onUpdate(drawing.id, { hidden: !drawing.hidden })}
                className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
              >
                {drawing.hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              </button>
              <button
                type="button"
                aria-label={`${drawing.locked ? "Unlock" : "Lock"} ${label}`}
                onClick={() => onUpdate(drawing.id, { locked: !drawing.locked })}
                className={cn(
                  "grid h-5 w-5 place-items-center rounded hover:bg-white/10",
                  drawing.locked ? "text-amber-400" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {drawing.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
              </button>
              {onDuplicate && (
                <button
                  type="button"
                  aria-label={`Duplicate ${label}`}
                  onClick={() => onDuplicate(drawing.id)}
                  className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground"
                >
                  <Copy className="h-3 w-3" />
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  disabled={drawing.locked}
                  aria-label={`Delete ${label}`}
                  onClick={() => onDelete(drawing.id)}
                  className="grid h-5 w-5 place-items-center rounded text-muted-foreground hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
