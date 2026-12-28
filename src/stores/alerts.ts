"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { DrawingObject } from "@/lib/chart/contracts";
import { DRAWING_LABELS } from "@/lib/chart/drawings/contracts";
import {
  clearTriggeredAlertsNative,
  deletePriceAlertNative,
  evaluatePriceAlertTickNative,
  isTauriRuntime,
  listPriceAlertsNative,
  listTriggeredAlertsNative,
  upsertPriceAlertNative,
  type AlertCondition,
  type AlertTriggerEvent,
  type CrossDirection,
  type PriceAlertRule,
} from "@/lib/desktop/runtime";
import { legacyWorkspaceStorage } from "@/lib/workspaces/route-storage";

const MAX_HISTORY = 100;

export function normalizeAlertSymbol(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/[-_]SWAP$/, "")
    .replace(/[^A-Z0-9]/g, "");
}

export function conditionLevelAt(condition: AlertCondition, tsMs: number): number | null {
  if (condition.kind === "horizontalCross") {
    return Number.isFinite(condition.level) && condition.level > 0 ? condition.level : null;
  }
  if (
    condition.t1Ms === condition.t2Ms ||
    !Number.isFinite(condition.p1) ||
    !Number.isFinite(condition.p2)
  ) {
    return null;
  }
  const ratio = (tsMs - condition.t1Ms) / (condition.t2Ms - condition.t1Ms);
  const level = condition.p1 + (condition.p2 - condition.p1) * ratio;
  return Number.isFinite(level) && level > 0 ? level : null;
}

/** Converts a supported chart drawing into a line-cross alert condition. */
export function drawingToAlertCondition(
  drawing: DrawingObject,
  direction: CrossDirection = "either",
): AlertCondition | null {
  const first = drawing.anchors[0];
  if (!first || !Number.isFinite(first.price) || first.price <= 0) return null;

  if (
    drawing.type === "horizontal-line" ||
    drawing.type === "horizontal-ray" ||
    drawing.type === "long-position" ||
    drawing.type === "short-position"
  ) {
    return { kind: "horizontalCross", level: first.price, direction };
  }

  if (
    drawing.type === "trend-line" ||
    drawing.type === "ray" ||
    drawing.type === "extended-line"
  ) {
    const second = drawing.anchors[1];
    if (
      !second ||
      !Number.isFinite(second.price) ||
      second.price <= 0 ||
      !Number.isFinite(first.time) ||
      !Number.isFinite(second.time) ||
      first.time === second.time
    ) {
      return null;
    }
    return {
      kind: "trendlineCross",
      t1Ms: first.time,
      p1: first.price,
      t2Ms: second.time,
      p2: second.price,
      direction,
    };
  }

  return null;
}

/** Pure browser/test alert evaluator matching the Rust `AlertEngine` semantics. */
export function evaluateAlertsLocally(
  rules: readonly PriceAlertRule[],
  lastPrices: Record<string, { price: number; tsMs: number }>,
  symbol: string,
  price: number,
  tsMs: number,
): {
  nextRules: PriceAlertRule[];
  nextLastPrices: Record<string, { price: number; tsMs: number }>;
  triggered: AlertTriggerEvent[];
} {
  if (!Number.isFinite(price) || price <= 0) {
    return { nextRules: [...rules], nextLastPrices: lastPrices, triggered: [] };
  }
  const key = normalizeAlertSymbol(symbol);
  if (!key) {
    return { nextRules: [...rules], nextLastPrices: lastPrices, triggered: [] };
  }

  const prev = lastPrices[key];
  const triggered: AlertTriggerEvent[] = [];
  const nextRules = rules.map((rule) => {
    if (!prev || !rule.enabled || normalizeAlertSymbol(rule.symbol) !== key) {
      return rule;
    }
    if (rule.lastTriggeredMs != null && rule.cooldownMs > 0 && tsMs - rule.lastTriggeredMs < rule.cooldownMs) {
      return rule;
    }
    const prevLevel = conditionLevelAt(rule.condition, prev.tsMs);
    const currLevel = conditionLevelAt(rule.condition, tsMs);
    if (prevLevel == null || currLevel == null) return rule;

    const crossedAbove = prev.price <= prevLevel && price > currLevel;
    const crossedBelow = prev.price >= prevLevel && price < currLevel;
    const dir = rule.condition.direction;
    const firedDir =
      dir === "above"
        ? crossedAbove ? "above" : null
        : dir === "below"
          ? crossedBelow ? "below" : null
          : crossedAbove ? "above" : crossedBelow ? "below" : null;

    if (!firedDir) return rule;

    const label = rule.name.trim() || rule.symbol;
    const verb = firedDir === "above" ? "crossed above" : "crossed below";
    triggered.push({
      ruleId: rule.id,
      symbol: key,
      name: label,
      drawingId: rule.drawingId ?? null,
      triggerPrice: price,
      levelPrice: currLevel,
      direction: firedDir,
      message: `${label} ${verb} ${currLevel.toFixed(2)} (last ${price.toFixed(2)})`,
      triggeredAtMs: tsMs,
    });
    return {
      ...rule,
      lastTriggeredMs: tsMs,
      enabled: rule.once ? false : rule.enabled,
    };
  });

  return {
    nextRules,
    nextLastPrices: { ...lastPrices, [key]: { price, tsMs } },
    triggered,
  };
}

function playAlertPing() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.23);
    setTimeout(() => void ctx.close().catch(() => {}), 350);
  } catch {
    /* WebAudio unavailable or blocked by autoplay policy. */
  }
}

function makeAlertId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `alert-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

interface AlertsState {
  rules: PriceAlertRule[];
  history: AlertTriggerEvent[];
  toasts: AlertTriggerEvent[];
  lastPrices: Record<string, { price: number; tsMs: number }>;
  soundEnabled: boolean;
  hydrated: boolean;
  hydrateAlerts: () => Promise<void>;
  upsertRule: (rule: PriceAlertRule) => Promise<PriceAlertRule>;
  createQuickAlert: (input: {
    symbol: string;
    name?: string;
    level: number;
    direction: CrossDirection;
    once: boolean;
    cooldownMs?: number;
  }) => Promise<PriceAlertRule>;
  deleteRule: (id: string) => Promise<void>;
  toggleRuleEnabled: (id: string) => Promise<void>;
  toggleDrawingAlert: (symbol: string, drawing: DrawingObject) => Promise<boolean>;
  evaluateTick: (symbol: string, price: number, tsMs: number) => Promise<AlertTriggerEvent[]>;
  recordTrigger: (event: AlertTriggerEvent) => void;
  dismissToast: (ruleId: string, triggeredAtMs: number) => void;
  clearHistory: () => Promise<void>;
  setSoundEnabled: (enabled: boolean) => void;
}

export const useAlerts = create<AlertsState>()(
  persist(
    (set, get) => ({
      rules: [],
      history: [],
      toasts: [],
      lastPrices: {},
      soundEnabled: true,
      hydrated: false,

      hydrateAlerts: async () => {
        if (isTauriRuntime()) {
          try {
            const [rules, history] = await Promise.all([
              listPriceAlertsNative(),
              listTriggeredAlertsNative(),
            ]);
            set({
              rules: rules ?? get().rules,
              history: history ?? get().history,
              hydrated: true,
            });
            return;
          } catch {
            /* Fall back to persisted local browser state. */
          }
        }
        set({ hydrated: true });
      },

      upsertRule: async (rule) => {
        const nextRule = isTauriRuntime()
          ? (await upsertPriceAlertNative(rule).catch(() => rule)) ?? rule
          : rule;
        set((state) => {
          const exists = state.rules.some((item) => item.id === nextRule.id);
          return {
            rules: exists
              ? state.rules.map((item) => (item.id === nextRule.id ? nextRule : item))
              : [nextRule, ...state.rules],
          };
        });
        return nextRule;
      },

      createQuickAlert: async ({ symbol, name, level, direction, once, cooldownMs = 15_000 }) => {
        const cleanSymbol = symbol.trim().toUpperCase();
        const rule: PriceAlertRule = {
          id: makeAlertId(),
          symbol: cleanSymbol,
          name: name?.trim() || `${cleanSymbol} ${direction} ${level.toLocaleString()}`,
          drawingId: null,
          condition: { kind: "horizontalCross", level, direction },
          once,
          enabled: true,
          cooldownMs: once ? 0 : cooldownMs,
          lastTriggeredMs: null,
          createdAtMs: Date.now(),
        };
        return get().upsertRule(rule);
      },

      deleteRule: async (id) => {
        if (isTauriRuntime()) {
          await deletePriceAlertNative(id).catch(() => {});
        }
        set((state) => ({
          rules: state.rules.filter((item) => item.id !== id),
        }));
      },

      toggleRuleEnabled: async (id) => {
        const existing = get().rules.find((item) => item.id === id);
        if (!existing) return;
        await get().upsertRule({ ...existing, enabled: !existing.enabled });
      },

      toggleDrawingAlert: async (symbol, drawing) => {
        const existing = get().rules.find((item) => item.drawingId === drawing.id);
        if (existing) {
          await get().deleteRule(existing.id);
          return false;
        }
        const condition = drawingToAlertCondition(drawing, "either");
        if (!condition) return false;
        const label =
          drawing.style.text?.trim() ||
          `${symbol.toUpperCase()} ${DRAWING_LABELS[drawing.type]}`;
        await get().upsertRule({
          id: makeAlertId(),
          symbol: symbol.trim().toUpperCase(),
          name: label,
          drawingId: drawing.id,
          condition,
          once: false,
          enabled: true,
          cooldownMs: 30_000,
          lastTriggeredMs: null,
          createdAtMs: Date.now(),
        });
        return true;
      },

      evaluateTick: async (symbol, price, tsMs) => {
        if (!get().rules.some((r) => r.enabled)) return [];
        if (isTauriRuntime()) {
          try {
            const events = (await evaluatePriceAlertTickNative(symbol, price, tsMs)) ?? [];
            if (events.length) {
              const refreshed = await listPriceAlertsNative().catch(() => null);
              if (refreshed) set({ rules: refreshed });
              for (const event of events) {
                const alreadySeen = get().history.some(
                  (h) => h.ruleId === event.ruleId && h.triggeredAtMs === event.triggeredAtMs,
                );
                if (!alreadySeen) get().recordTrigger(event);
              }
            }
            return events;
          } catch {
            /* Fall back to local evaluation below. */
          }
        }
        const { nextRules, nextLastPrices, triggered } = evaluateAlertsLocally(
          get().rules,
          get().lastPrices,
          symbol,
          price,
          tsMs,
        );
        if (triggered.length) {
          set({ rules: nextRules, lastPrices: nextLastPrices });
          for (const event of triggered) get().recordTrigger(event);
        } else {
          set({ lastPrices: nextLastPrices });
        }
        return triggered;
      },

      recordTrigger: (event) => {
        set((state) => {
          const dup = state.history.some(
            (h) => h.ruleId === event.ruleId && h.triggeredAtMs === event.triggeredAtMs,
          );
          if (dup) return state;
          const nextRules = state.rules.map((r) =>
            r.id === event.ruleId
              ? { ...r, lastTriggeredMs: event.triggeredAtMs, enabled: r.once ? false : r.enabled }
              : r,
          );
          return {
            rules: nextRules,
            history: [event, ...state.history].slice(0, MAX_HISTORY),
            toasts: [event, ...state.toasts].slice(0, 5),
          };
        });
        if (get().soundEnabled) playAlertPing();
        setTimeout(() => {
          get().dismissToast(event.ruleId, event.triggeredAtMs);
        }, 7_000);
      },

      dismissToast: (ruleId, triggeredAtMs) => {
        set((state) => ({
          toasts: state.toasts.filter(
            (item) => !(item.ruleId === ruleId && item.triggeredAtMs === triggeredAtMs),
          ),
        }));
      },

      clearHistory: async () => {
        if (isTauriRuntime()) {
          await clearTriggeredAlertsNative().catch(() => {});
        }
        set({ history: [] });
      },

      setSoundEnabled: (soundEnabled) => set({ soundEnabled }),
    }),
    {
      name: "zterminal.alerts.v1",
      version: 1,
      storage: createJSONStorage(() => legacyWorkspaceStorage),
      skipHydration: true,
      partialize: (state) => ({
        rules: state.rules,
        history: state.history,
        soundEnabled: state.soundEnabled,
      }),
    },
  ),
);
