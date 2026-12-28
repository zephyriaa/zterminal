import type { OptionFlowPrint, OptionFlowSummary } from "@/lib/desktop/runtime";
import { parseDeribitInstrument } from "./deribit-adapter";

const MS_PER_DAY = 86_400_000;
const MS_PER_YEAR = 365.25 * MS_PER_DAY;
const SWEEP_WINDOW_MS = 500;
const SWEEP_MIN_PREMIUM_USD = 25_000;
const SWEEP_MIN_PRINTS = 3;
export const MAX_OPTIONS_FLOW_PRINTS = 500;

export function inferOptionsUnderlying(symbol: string): "BTC" | "ETH" | null {
  const clean = symbol.trim().toUpperCase().replace(/[_-]/g, "");
  if (clean.startsWith("BTC")) return "BTC";
  if (clean.startsWith("ETH")) return "ETH";
  return null;
}

function normalCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * absX);
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const y = 1 - poly * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * y);
}

function bsDelta(spot: number, strike: number, t: number, iv: number, optionType: "call" | "put"): number {
  if (t <= 1e-6 || iv <= 1e-4) {
    return optionType === "call" ? (spot >= strike ? 1 : 0) : (spot <= strike ? -1 : 0);
  }
  const denom = iv * Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * t) / denom;
  return optionType === "call" ? normalCdf(d1) : normalCdf(d1) - 1;
}

/** Pure-TS Deribit option trade parser matching `src-tauri/src/options_flow.rs`. */
export function parseDeribitOptionTrade(val: unknown): OptionFlowPrint | null {
  if (!val || typeof val !== "object") return null;
  const row = val as Record<string, unknown>;
  const instrument = typeof row.instrument_name === "string" ? row.instrument_name : "";
  const parsed = parseDeribitInstrument(instrument);
  if (!parsed) return null;
  const side = String(row.direction ?? "").toLowerCase();
  if (side !== "buy" && side !== "sell") return null;
  const contracts = Number(row.amount);
  const priceCoin = Number(row.price);
  const indexPrice = Number(row.index_price);
  const tsMs = Number(row.timestamp);
  if (![contracts, priceCoin, indexPrice, tsMs].every(Number.isFinite) || contracts <= 0 || priceCoin < 0 || indexPrice <= 0) {
    return null;
  }
  const ivPct = Number(row.iv);
  const iv = Number.isFinite(ivPct) && ivPct > 0 ? ivPct / 100 : 0;
  const premiumUsd = contracts * priceCoin * indexPrice;
  const dteDays = parsed.expiryTimestamp > tsMs ? (parsed.expiryTimestamp - tsMs) / MS_PER_DAY : 0;
  const tYears = (dteDays * MS_PER_DAY) / MS_PER_YEAR;
  const deltaNotionalUsd = contracts * indexPrice * Math.abs(bsDelta(indexPrice, parsed.strike, tYears, iv, parsed.type));
  const blockTradeId = typeof row.block_trade_id === "string" && row.block_trade_id.trim() ? row.block_trade_id : null;
  const sentiment = (parsed.type === "call" && side === "buy") || (parsed.type === "put" && side === "sell")
    ? "bullish"
    : "bearish";
  const moneyness = Math.abs(parsed.strike - indexPrice) / indexPrice <= 0.02
    ? "ATM"
    : parsed.type === "call"
      ? (parsed.strike < indexPrice ? "ITM" : "OTM")
      : (parsed.strike > indexPrice ? "ITM" : "OTM");
  const tradeId = row.trade_id != null ? String(row.trade_id) : `${instrument}:${tsMs}`;
  return {
    id: tradeId,
    underlying: parsed.underlying,
    instrument,
    expiryMs: parsed.expiryTimestamp,
    dteDays,
    strike: parsed.strike,
    optionType: parsed.type,
    side,
    contracts,
    priceCoin,
    indexPrice,
    premiumUsd,
    iv,
    deltaNotionalUsd,
    isBlock: blockTradeId !== null,
    isSweep: false,
    blockTradeId,
    sentiment,
    moneyness,
    tsMs,
  };
}

export function appendOptionPrint(prints: readonly OptionFlowPrint[], incoming: OptionFlowPrint): OptionFlowPrint[] {
  if (prints.some(p => p.id === incoming.id)) return [...prints];
  let isSweep = incoming.isSweep;
  if (!incoming.isBlock && !isSweep) {
    let count = 1;
    let totalPrem = incoming.premiumUsd;
    for (let i = prints.length - 1; i >= 0; i--) {
      const existing = prints[i];
      if (incoming.tsMs - existing.tsMs > SWEEP_WINDOW_MS) break;
      if (existing.side === incoming.side && existing.optionType === incoming.optionType && existing.strike === incoming.strike) {
        count++;
        totalPrem += existing.premiumUsd;
      }
    }
    if (count >= SWEEP_MIN_PRINTS && totalPrem >= SWEEP_MIN_PREMIUM_USD) isSweep = true;
  }
  const next = [...prints, { ...incoming, isSweep }];
  return next.length > MAX_OPTIONS_FLOW_PRINTS ? next.slice(next.length - MAX_OPTIONS_FLOW_PRINTS) : next;
}

export function summarizeOptionFlow(underlying: string, prints: readonly OptionFlowPrint[]): OptionFlowSummary {
  let callPrem = 0;
  let putPrem = 0;
  let blockCount = 0;
  let sweepCount = 0;
  let updatedAtMs = 0;
  for (const p of prints) {
    if (p.optionType === "call") callPrem += p.premiumUsd;
    else putPrem += p.premiumUsd;
    if (p.isBlock) blockCount++;
    if (p.isSweep) sweepCount++;
    if (p.tsMs > updatedAtMs) updatedAtMs = p.tsMs;
  }
  return {
    underlying,
    totalCallPremiumUsd: callPrem,
    totalPutPremiumUsd: putPrem,
    netPremiumUsd: callPrem - putPrem,
    blockCount,
    sweepCount,
    callPutRatio: putPrem > 0 ? callPrem / putPrem : callPrem,
    updatedAtMs,
  };
}
