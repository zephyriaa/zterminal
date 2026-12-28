"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  isTauriRuntime,
  paperCancelOrderNative,
  paperFlattenPositionNative,
  paperGetStateNative,
  paperOnTickNative,
  paperPlaceOrderNative,
  paperResetAccountNative,
  paperToggleKillSwitchNative,
  type PaperAccountStateNative,
  type PaperFillNative,
  type PaperOrderNative,
  type PaperPositionNative,
  type PlacePaperOrderRequestNative,
} from "@/lib/desktop/runtime";
import { legacyWorkspaceStorage } from "@/lib/workspaces/route-storage";

const DEFAULT_INITIAL_CASH = 100_000;
const DEFAULT_FEE_BPS = 4;
const DEFAULT_SLIPPAGE_BPS = 1;
const MAX_NOTIONAL = 500_000;

export function normalizePaperSymbol(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/[-_]SWAP$/, "")
    .replace(/[^A-Z0-9]/g, "");
}

export function createInitialPaperState(initialCash = DEFAULT_INITIAL_CASH): PaperAccountStateNative {
  return {
    mode: "paper",
    cash: initialCash,
    equity: initialCash,
    unrealizedPnl: 0,
    realizedPnl: 0,
    totalFees: 0,
    killSwitch: false,
    feeBps: DEFAULT_FEE_BPS,
    slippageBps: DEFAULT_SLIPPAGE_BPS,
    positions: [],
    openOrders: [],
    fills: [],
    updatedAtMs: Date.now(),
  };
}

function recomputeSummary(state: PaperAccountStateNative): PaperAccountStateNative {
  let unrealized = 0;
  let posValue = 0;
  const positions = state.positions
    .filter((p) => Math.abs(p.qty) > 1e-10)
    .map((p) => {
      const u = (p.lastMarkPrice - p.avgEntryPrice) * p.qty;
      unrealized += u;
      posValue += p.qty * p.lastMarkPrice;
      return { ...p, unrealizedPnl: u, notionalUsd: Math.abs(p.qty * p.lastMarkPrice) };
    });
  return {
    ...state,
    positions,
    unrealizedPnl: unrealized,
    equity: state.cash + posValue,
  };
}

function applyFillLocal(
  state: PaperAccountStateNative,
  orderId: string,
  symbol: string,
  side: "buy" | "sell",
  qty: number,
  price: number,
  tsMs: number,
): { state: PaperAccountStateNative; fill: PaperFillNative } {
  const notional = qty * price;
  const fee = (notional * state.feeBps) / 10_000;
  const delta = side === "buy" ? qty : -qty;
  const existing = state.positions.find((p) => p.symbol === symbol);
  const oldQty = existing?.qty ?? 0;
  const oldEntry = existing?.avgEntryPrice ?? 0;
  const newQty = oldQty + delta;

  let realized = 0;
  let newEntry = 0;
  if (oldQty === 0 || (oldQty > 0) === (delta > 0)) {
    newEntry = (Math.abs(oldQty) * oldEntry + qty * price) / Math.abs(newQty);
  } else {
    const closed = Math.min(Math.abs(oldQty), qty);
    const dir = oldQty > 0 ? 1 : -1;
    realized = (price - oldEntry) * closed * dir;
    if (Math.abs(newQty) <= 1e-10) newEntry = 0;
    else if ((newQty > 0) !== (oldQty > 0)) newEntry = price;
    else newEntry = oldEntry;
  }

  const nextPositions: PaperPositionNative[] = state.positions.filter((p) => p.symbol !== symbol);
  if (Math.abs(newQty) > 1e-10) {
    nextPositions.push({
      symbol,
      qty: newQty,
      avgEntryPrice: newEntry,
      lastMarkPrice: price,
      unrealizedPnl: (price - newEntry) * newQty,
      notionalUsd: Math.abs(newQty * price),
      updatedAtMs: tsMs,
    });
  }

  const cash = side === "buy" ? state.cash - notional - fee : state.cash + notional - fee;
  const fill: PaperFillNative = {
    id: `pf-${tsMs}-${state.fills.length}`,
    orderId,
    symbol,
    side,
    qty,
    price,
    fee,
    realizedPnl: realized,
    filledAtMs: tsMs,
  };

  return {
    fill,
    state: recomputeSummary({
      ...state,
      cash,
      realizedPnl: state.realizedPnl + realized,
      totalFees: state.totalFees + fee,
      positions: nextPositions,
      fills: [fill, ...state.fills].slice(0, 100),
      updatedAtMs: tsMs,
    }),
  };
}

/** Pure browser/test mirror of the Rust `PaperStore::place_order` state transition. */
export function applyLocalPaperOrder(
  current: PaperAccountStateNative,
  req: PlacePaperOrderRequestNative,
): { order: PaperOrderNative; fills: PaperFillNative[]; state: PaperAccountStateNative } {
  if (current.killSwitch) {
    throw new Error("Paper kill switch is engaged; disable it before placing orders");
  }
  const symbol = normalizePaperSymbol(req.symbol);
  if (!symbol || !Number.isFinite(req.qty) || req.qty <= 0 || !Number.isFinite(req.currentPrice) || req.currentPrice <= 0) {
    throw new Error("Enter a valid symbol, quantity, and positive price");
  }
  if (req.orderType === "limit" && (!req.limitPrice || !Number.isFinite(req.limitPrice) || req.limitPrice <= 0)) {
    throw new Error("Limit price is required for limit orders");
  }
  const checkPrice = req.orderType === "limit" ? req.limitPrice! : req.currentPrice;
  if (req.qty * checkPrice > MAX_NOTIONAL) {
    throw new Error(`Paper order notional exceeds $${MAX_NOTIONAL.toLocaleString()} risk limit`);
  }

  const tsMs = req.tsMs ?? Date.now();
  const orderId = `po-${tsMs}-${current.openOrders.length + current.fills.length}`;
  const fillNow =
    req.orderType === "market" ||
    (req.side === "buy" && req.limitPrice! >= req.currentPrice) ||
    (req.side === "sell" && req.limitPrice! <= req.currentPrice);

  if (!fillNow) {
    const order: PaperOrderNative = {
      id: orderId,
      symbol,
      side: req.side,
      orderType: req.orderType,
      qty: req.qty,
      limitPrice: req.limitPrice,
      status: "working",
      filledQty: 0,
      avgFillPrice: null,
      createdAtMs: tsMs,
      updatedAtMs: tsMs,
    };
    return {
      order,
      fills: [],
      state: {
        ...current,
        openOrders: [order, ...current.openOrders],
        updatedAtMs: tsMs,
      },
    };
  }

  const slip = current.slippageBps / 10_000;
  let fillPrice = req.side === "buy" ? req.currentPrice * (1 + slip) : req.currentPrice * (1 - slip);
  if (req.orderType === "limit" && req.limitPrice != null) {
    fillPrice = req.side === "buy" ? Math.min(fillPrice, req.limitPrice) : Math.max(fillPrice, req.limitPrice);
  }
  const applied = applyFillLocal(current, orderId, symbol, req.side, req.qty, fillPrice, tsMs);
  const order: PaperOrderNative = {
    id: orderId,
    symbol,
    side: req.side,
    orderType: req.orderType,
    qty: req.qty,
    limitPrice: req.limitPrice ?? null,
    status: "filled",
    filledQty: req.qty,
    avgFillPrice: fillPrice,
    createdAtMs: tsMs,
    updatedAtMs: tsMs,
  };
  return { order, fills: [applied.fill], state: applied.state };
}

/** Pure browser/test mirror of `PaperStore::on_price_tick`. */
export function applyLocalPaperTick(
  current: PaperAccountStateNative,
  symbol: string,
  bid: number,
  ask: number,
  tsMs: number,
): { filledCount: number; fills: PaperFillNative[]; state: PaperAccountStateNative } {
  const sym = normalizePaperSymbol(symbol);
  if (!sym || !Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
    return { filledCount: 0, fills: [], state: current };
  }
  const mid = (bid + ask) / 2;
  let next: PaperAccountStateNative = {
    ...current,
    positions: current.positions.map((p) => (p.symbol === sym ? { ...p, lastMarkPrice: mid, updatedAtMs: tsMs } : p)),
  };
  const remaining: PaperOrderNative[] = [];
  const fills: PaperFillNative[] = [];

  for (const ord of current.openOrders) {
    if (next.killSwitch || ord.symbol !== sym || ord.orderType !== "limit" || ord.limitPrice == null) {
      remaining.push(ord);
      continue;
    }
    const crossed = ord.side === "buy" ? ord.limitPrice >= ask : ord.limitPrice <= bid;
    if (!crossed) {
      remaining.push(ord);
      continue;
    }
    const execPrice = ord.side === "buy" ? Math.min(ask, ord.limitPrice) : Math.max(bid, ord.limitPrice);
    const applied = applyFillLocal(next, ord.id, sym, ord.side as "buy" | "sell", ord.qty, execPrice, tsMs);
    next = applied.state;
    fills.push(applied.fill);
  }

  return {
    filledCount: fills.length,
    fills,
    state: recomputeSummary({ ...next, openOrders: remaining, updatedAtMs: tsMs }),
  };
}

interface PaperTradingStore {
  account: PaperAccountStateNative;
  busy: boolean;
  lastError: string | null;
  lastMessage: string | null;
  refresh: () => Promise<void>;
  placeOrder: (req: PlacePaperOrderRequestNative) => Promise<boolean>;
  cancelOrder: (orderId: string) => Promise<void>;
  onTick: (symbol: string, bid: number, ask: number, tsMs: number) => Promise<void>;
  flattenPosition: (symbol: string, price: number) => Promise<void>;
  toggleKillSwitch: () => Promise<void>;
  resetAccount: (initialCash?: number) => Promise<void>;
}

export const usePaperTrading = create<PaperTradingStore>()(
  persist(
    (set, get) => ({
      account: createInitialPaperState(),
      busy: false,
      lastError: null,
      lastMessage: null,

      refresh: async () => {
        if (!isTauriRuntime()) return;
        try {
          const state = await paperGetStateNative();
          if (state) set({ account: state, lastError: null });
        } catch (err) {
          set({ lastError: err instanceof Error ? err.message : String(err) });
        }
      },

      placeOrder: async (req) => {
        set({ busy: true, lastError: null, lastMessage: null });
        try {
          if (isTauriRuntime()) {
            const outcome = await paperPlaceOrderNative(req);
            if (outcome) {
              set({
                account: outcome.state,
                busy: false,
                lastMessage:
                  outcome.order.status === "filled"
                    ? `Filled ${req.side.toUpperCase()} ${req.qty} ${outcome.order.symbol} @ ${outcome.order.avgFillPrice?.toLocaleString()}`
                    : `Working LIMIT ${req.side.toUpperCase()} ${req.qty} ${outcome.order.symbol} @ ${outcome.order.limitPrice?.toLocaleString()}`,
              });
              return true;
            }
          }
          const outcome = applyLocalPaperOrder(get().account, req);
          set({
            account: outcome.state,
            busy: false,
            lastMessage:
              outcome.order.status === "filled"
                ? `Filled ${req.side.toUpperCase()} ${req.qty} ${outcome.order.symbol} @ ${outcome.order.avgFillPrice?.toLocaleString()}`
                : `Working LIMIT ${req.side.toUpperCase()} ${req.qty} ${outcome.order.symbol} @ ${outcome.order.limitPrice?.toLocaleString()}`,
          });
          return true;
        } catch (err) {
          set({ busy: false, lastError: err instanceof Error ? err.message : String(err) });
          return false;
        }
      },

      cancelOrder: async (orderId) => {
        if (isTauriRuntime()) {
          await paperCancelOrderNative(orderId).catch(() => {});
          await get().refresh();
          return;
        }
        set((s) => ({
          account: {
            ...s.account,
            openOrders: s.account.openOrders.filter((o) => o.id !== orderId),
            updatedAtMs: Date.now(),
          },
        }));
      },

      onTick: async (symbol, bid, ask, tsMs) => {
        const acct = get().account;
        const sym = normalizePaperSymbol(symbol);
        const relevant =
          acct.positions.some((p) => p.symbol === sym) ||
          acct.openOrders.some((o) => o.symbol === sym);
        if (!relevant) return;
        if (isTauriRuntime()) {
          const outcome = await paperOnTickNative(symbol, bid, ask, tsMs).catch(() => null);
          if (outcome) set({ account: outcome.state });
          return;
        }
        const outcome = applyLocalPaperTick(acct, symbol, bid, ask, tsMs);
        set({ account: outcome.state });
      },

      flattenPosition: async (symbol, price) => {
        set({ busy: true, lastError: null });
        try {
          if (isTauriRuntime()) {
            const state = await paperFlattenPositionNative(symbol, price);
            if (state) {
              set({ account: state, busy: false, lastMessage: `Flattened ${normalizePaperSymbol(symbol)} position.` });
              return;
            }
          }
          const sym = normalizePaperSymbol(symbol);
          const pos = get().account.positions.find((p) => p.symbol === sym);
          if (pos) {
            const outcome = applyLocalPaperOrder(get().account, {
              symbol: sym,
              side: pos.qty > 0 ? "sell" : "buy",
              orderType: "market",
              qty: Math.abs(pos.qty),
              currentPrice: price,
            });
            set({ account: outcome.state, busy: false, lastMessage: `Flattened ${sym} position.` });
          } else {
            set({ busy: false });
          }
        } catch (err) {
          set({ busy: false, lastError: err instanceof Error ? err.message : String(err) });
        }
      },

      toggleKillSwitch: async () => {
        const nextEngaged = !get().account.killSwitch;
        if (isTauriRuntime()) {
          const state = await paperToggleKillSwitchNative(nextEngaged).catch(() => null);
          if (state) {
            set({ account: state, lastMessage: nextEngaged ? "Kill switch engaged." : "Kill switch released." });
            return;
          }
        }
        set((s) => ({
          account: {
            ...s.account,
            killSwitch: nextEngaged,
            openOrders: nextEngaged ? [] : s.account.openOrders,
            updatedAtMs: Date.now(),
          },
          lastMessage: nextEngaged ? "Kill switch engaged." : "Kill switch released.",
        }));
      },

      resetAccount: async (initialCash) => {
        if (isTauriRuntime()) {
          const state = await paperResetAccountNative(initialCash).catch(() => null);
          if (state) {
            set({ account: state, lastError: null, lastMessage: "Paper account reset." });
            return;
          }
        }
        set({ account: createInitialPaperState(initialCash), lastError: null, lastMessage: "Paper account reset." });
      },
    }),
    {
      name: "zterminal.paper-trading.v1",
      version: 1,
      storage: createJSONStorage(() => legacyWorkspaceStorage),
      skipHydration: true,
      partialize: (state) => ({ account: state.account }),
    },
  ),
);
