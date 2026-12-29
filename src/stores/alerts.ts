"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { DrawingObject } from "@/lib/chart/contracts";
import { DRAWING_LABELS } from "@/lib/chart/drawings/contracts";
import {
  clearTriggeredAlertsNative,
  deletePriceAlertNative,
  evaluatePriceAlertClosedBarNative,
  evaluatePriceAlertTickNative,
  getAlertDaemonStatusNative,
  isTauriRuntime,
  listPriceAlertsNative,
  listTriggeredAlertsNative,
  upsertPriceAlertNative,
  type AlertCondition,
  type AlertDaemonStatus,
  type AlertEvalMode,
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
    if (
      !prev ||
      !rule.enabled ||
      (rule.evalMode ?? "onEvent") !== "onEvent" ||
      normalizeAlertSymbol(rule.symbol) !== key
    ) {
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
      dedupKey: `${rule.id}:onEvent:${tsMs}:${firedDir}`,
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

/** Pure browser/test closed-bar alert evaluator matching Rust `AlertEngine::evaluate_closed_bar`. */
export function evaluateClosedBarsLocally(
  rules: readonly PriceAlertRule[],
  lastBarCloses: Record<string, { close: number; tsMs: number }>,
  symbol: string,
  open: number,
  high: number,
  low: number,
  close: number,
  closeTsMs: number,
): {
  nextRules: PriceAlertRule[];
  nextLastBarCloses: Record<string, { close: number; tsMs: number }>;
  triggered: AlertTriggerEvent[];
} {
  if (![open, high, low, close].every(Number.isFinite) || close <= 0) {
    return { nextRules: [...rules], nextLastBarCloses: lastBarCloses, triggered: [] };
  }
  const key = normalizeAlertSymbol(symbol);
  if (!key) {
    return { nextRules: [...rules], nextLastBarCloses: lastBarCloses, triggered: [] };
  }
  const prev = lastBarCloses[key];
  const triggered: AlertTriggerEvent[] = [];
  const nextRules = rules.map((rule) => {
    if (
      !rule.enabled ||
      rule.evalMode !== "onClosedBar" ||
      normalizeAlertSymbol(rule.symbol) !== key
    ) {
      return rule;
    }
    if (
      rule.lastTriggeredMs != null &&
      rule.cooldownMs > 0 &&
      closeTsMs - rule.lastTriggeredMs < rule.cooldownMs
    ) {
      return rule;
    }
    const currLevel = conditionLevelAt(rule.condition, closeTsMs);
    if (currLevel == null) return rule;
    const prevLevel = prev ? (conditionLevelAt(rule.condition, prev.tsMs) ?? currLevel) : currLevel;
    const prevRef = prev ? prev.close : open;
    const crossedAbove = (prevRef <= prevLevel && close > currLevel) || (low <= currLevel && close > currLevel);
    const crossedBelow = (prevRef >= prevLevel && close < currLevel) || (high >= currLevel && close < currLevel);
    const dir = rule.condition.direction;
    const firedDir =
      dir === "above"
        ? crossedAbove ? "above" : null
        : dir === "below"
          ? crossedBelow ? "below" : null
          : crossedAbove ? "above" : crossedBelow ? "below" : null;
    if (!firedDir) return rule;
    const label = rule.name.trim() || rule.symbol;
    const verb = firedDir === "above" ? "closed above" : "closed below";
    triggered.push({
      ruleId: rule.id,
      symbol: key,
      name: label,
      drawingId: rule.drawingId ?? null,
      triggerPrice: close,
      levelPrice: currLevel,
      direction: firedDir,
      message: `${label} ${verb} ${currLevel.toFixed(2)} (close ${close.toFixed(2)})`,
      triggeredAtMs: closeTsMs,
      dedupKey: `${rule.id}:closedBar:${closeTsMs}:${firedDir}`,
    });
    return {
      ...rule,
      lastTriggeredMs: closeTsMs,
      enabled: rule.once ? false : rule.enabled,
    };
  });
  return {
    nextRules,
    nextLastBarCloses: { ...lastBarCloses, [key]: { close, tsMs: closeTsMs } },
    triggered,
  };
}

export function deriveBrowserDaemonStatus(
  rules: readonly PriceAlertRule[],
  feedConnected = true,
): AlertDaemonStatus {
  const armedRuleCount = rules.filter((r) => r.enabled).length;
  const state = armedRuleCount === 0 ? "sleeping" : feedConnected ? "armed" : "disconnected";
  return { state, armedRuleCount, feedConnected };
}

function isDuplicateTrigger(history: readonly AlertTriggerEvent[], event: AlertTriggerEvent): boolean {
  return history.some((h) =>
    event.dedupKey && h.dedupKey
      ? h.dedupKey === event.dedupKey
      : h.ruleId === event.ruleId && h.triggeredAtMs === event.triggeredAtMs,
  );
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
  lastBarCloses: Record<string, { close: number; tsMs: number }>;
  daemonStatus: AlertDaemonStatus;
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
    evalMode?: AlertEvalMode;
    cooldownMs?: number;
  }) => Promise<PriceAlertRule>;
  deleteRule: (id: string) => Promise<void>;
  toggleRuleEnabled: (id: string) => Promise<void>;
  toggleDrawingAlert: (symbol: string, drawing: DrawingObject) => Promise<boolean>;
  evaluateTick: (symbol: string, price: number, tsMs: number) => Promise<AlertTriggerEvent[]>;
  evaluateClosedBar: (
    symbol: string,
    open: number,
    high: number,
    low: number,
    close: number,
    closeTsMs: number,
  ) => Promise<AlertTriggerEvent[]>;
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
      lastBarCloses: {},
      daemonStatus: { state: "sleeping", armedRuleCount: 0, feedConnected: true },
      soundEnabled: true,
      hydrated: false,

      hydrateAlerts: async () => {
        if (isTauriRuntime()) {
          try {
            const [rules, history, daemonStatus] = await Promise.all([
              listPriceAlertsNative(),
              listTriggeredAlertsNative(),
              getAlertDaemonStatusNative(),
            ]);
            const nextRules = rules ?? get().rules;
            set({
              rules: nextRules,
              history: history ?? get().history,
              daemonStatus: daemonStatus ?? deriveBrowserDaemonStatus(nextRules),
              hydrated: true,
            });
            return;
          } catch {
            /* Fall back to persisted local browser state. */
          }
        }
        set({
          daemonStatus: deriveBrowserDaemonStatus(get().rules),
          hydrated: true,
        });
      },

      upsertRule: async (rule) => {
        const normalizedRule: PriceAlertRule = { ...rule, evalMode: rule.evalMode ?? "onEvent" };
        const nextRule = isTauriRuntime()
          ? (await upsertPriceAlertNative(normalizedRule).catch(() => normalizedRule)) ?? normalizedRule
          : normalizedRule;
        set((state) => {
          const exists = state.rules.some((item) => item.id === nextRule.id);
          const rules = exists
            ? state.rules.map((item) => (item.id === nextRule.id ? nextRule : item))
            : [nextRule, ...state.rules];
          return {
            rules,
            daemonStatus: isTauriRuntime() ? state.daemonStatus : deriveBrowserDaemonStatus(rules),
          };
        });
        if (isTauriRuntime()) {
          void getAlertDaemonStatusNative()
            .then((status) => {
              if (status) set({ daemonStatus: status });
            })
            .catch(() => {});
        }
        return nextRule;
      },

      createQuickAlert: async ({
        symbol,
        name,
        level,
        direction,
        once,
        evalMode = "onEvent",
        cooldownMs = 15_000,
      }) => {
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
          evalMode,
        };
        return get().upsertRule(rule);
      },

      deleteRule: async (id) => {
        if (isTauriRuntime()) {
          await deletePriceAlertNative(id).catch(() => {});
        }
        set((state) => {
          const rules = state.rules.filter((item) => item.id !== id);
          return {
            rules,
            daemonStatus: isTauriRuntime() ? state.daemonStatus : deriveBrowserDaemonStatus(rules),
          };
        });
        if (isTauriRuntime()) {
          void getAlertDaemonStatusNative()
            .then((status) => {
              if (status) set({ daemonStatus: status });
            })
            .catch(() => {});
        }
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
                if (!isDuplicateTrigger(get().history, event)) get().recordTrigger(event);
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
          set({
            rules: nextRules,
            lastPrices: nextLastPrices,
            daemonStatus: deriveBrowserDaemonStatus(nextRules),
          });
          for (const event of triggered) get().recordTrigger(event);
        } else {
          set({ lastPrices: nextLastPrices });
        }
        return triggered;
      },

      evaluateClosedBar: async (symbol, open, high, low, close, closeTsMs) => {
        if (!get().rules.some((r) => r.enabled && r.evalMode === "onClosedBar")) return [];
        if (isTauriRuntime()) {
          try {
            const events =
              (await evaluatePriceAlertClosedBarNative(symbol, open, high, low, close, closeTsMs)) ?? [];
            if (events.length) {
              const refreshed = await listPriceAlertsNative().catch(() => null);
              if (refreshed) set({ rules: refreshed });
              for (const event of events) {
                if (!isDuplicateTrigger(get().history, event)) get().recordTrigger(event);
              }
            }
            return events;
          } catch {
            /* Fall back to local evaluation below. */
          }
        }
        const { nextRules, nextLastBarCloses, triggered } = evaluateClosedBarsLocally(
          get().rules,
          get().lastBarCloses,
          symbol,
          open,
          high,
          low,
          close,
          closeTsMs,
        );
        if (triggered.length) {
          set({
            rules: nextRules,
            lastBarCloses: nextLastBarCloses,
            daemonStatus: deriveBrowserDaemonStatus(nextRules),
          });
          for (const event of triggered) get().recordTrigger(event);
        } else {
          set({ lastBarCloses: nextLastBarCloses });
        }
        return triggered;
      },

      recordTrigger: (event) => {
        set((state) => {
          if (isDuplicateTrigger(state.history, event)) return state;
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
