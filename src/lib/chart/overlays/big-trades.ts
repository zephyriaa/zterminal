import type { TradeEvent } from "@/lib/market/types";
import { tradeGranularity, tradeNotional } from "@/lib/market/trade-units";
import type { BigTradesDetectionMode, BigTradesOverlaySettings } from "./contracts";

export const BIG_TRADES_CALCULATION_VERSION = "1.2.0";

export type BigTradeCluster = {
  id: string;
  timestamp: number;
  firstTimestamp: number;
  lastTimestamp: number;
  price: number;
  side: "buy" | "sell";
  quantity: number;
  quantityUnit?: TradeEvent["quantityUnit"];
  notional: number;
  count: number;
  provider: TradeEvent["provider"];
  symbol: string;
  granularity: "individual" | "aggregate" | "unknown";
  eventGranularity: "individual" | "aggregate";
  method: BigTradesDetectionMode;
  windowMs: number;
  priceGroupTicks: number;
  eventIds?: string[];
  isBurst?: boolean;
};

export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0";
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(value >= 10_000_000_000 ? 0 : 1)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return `$${Math.round(value)}`;
}

export type BigTradesSnapshot = {
  calculationVersion: typeof BIG_TRADES_CALCULATION_VERSION;
  clusters: BigTradeCluster[];
  resolvedThreshold: number;
  candidateCount: number;
  inputTradeCount: number;
  method: BigTradesDetectionMode;
};

export type BigTradesDetectionResult = BigTradesSnapshot;

function priceBucket(price: number, step: number) {
  if (!Number.isFinite(price) || !Number.isFinite(step) || step <= 0) return price;
  const decimals = Math.max(0, Math.min(12, Math.ceil(-Math.log10(step)) + 2));
  return Number((Math.round(price / step) * step).toFixed(decimals));
}

function resolveEventGranularity(granularity: "individual" | "aggregate" | "unknown"): "individual" | "aggregate" {
  return granularity === "aggregate" ? "aggregate" : "individual";
}

function resolveAutoThreshold(notionals: number[], minimumNotional: number, autoThreshold: boolean): number {
  if (!autoThreshold || notionals.length < 10) return minimumNotional;
  const sorted = [...notionals].sort((a, b) => a - b);
  const p98 = sorted[Math.ceil((sorted.length - 1) * 0.98)] ?? 0;
  return Math.max(minimumNotional, p98);
}

/**
 * Evaluates normalized exchange prints as either:
 * - "large_trades": individual normalized prints (or exchange-batched aggTrades, explicitly labeled)
 * - "burst_clusters": same-side prints grouped by windowMs and optional tick price grouping (VWAP)
 */
export function detectBigTrades(
  trades: readonly TradeEvent[],
  settings: BigTradesOverlaySettings,
  tickSize = 0,
): BigTradesDetectionResult {
  const method: BigTradesDetectionMode = settings.detectionMode === "burst_clusters" ? "burst_clusters" : "large_trades";
  const windowMs = Math.max(50, Math.round(settings.aggregationWindowMs || 250));
  const priceGroupTicks = Math.max(0, Math.round(settings.priceGroupTicks ?? 0));
  const priceStep = priceGroupTicks > 0 && Number.isFinite(tickSize) && tickSize > 0
    ? tickSize * priceGroupTicks
    : 0;

  let candidates: BigTradeCluster[] = [];
  let inputTradeCount = 0;

  if (method === "large_trades") {
    for (const trade of trades) {
      const quantity = Number.isFinite(trade.quantity) && trade.quantity > 0 ? trade.quantity : 0;
      const notional = tradeNotional(trade);
      if (notional == null) continue;
      if (!Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.timestamp) || !["buy", "sell"].includes(trade.side) || quantity <= 0 || quantity < settings.minimumQuantity) continue;
      inputTradeCount++;
      const gran = tradeGranularity(trade);
      const id = `${trade.provider}:${trade.symbol}:${trade.eventId ?? trade.sequence}:${trade.timestamp}`;
      candidates.push({
        id,
        timestamp: trade.timestamp,
        firstTimestamp: trade.timestamp,
        lastTimestamp: trade.timestamp,
        price: trade.price,
        side: trade.side,
        quantity,
        quantityUnit: trade.quantityUnit,
        notional,
        count: 1,
        provider: trade.provider,
        symbol: trade.symbol,
        granularity: gran,
        eventGranularity: resolveEventGranularity(gran),
        method: "large_trades",
        windowMs: 0,
        priceGroupTicks: 0,
        eventIds: trade.eventId ? [trade.eventId] : undefined,
        isBurst: false,
      });
    }
  } else {
    type Acc = BigTradeCluster & { notionalPriceSum: number };
    const grouped = new Map<string, Acc>();
    for (const trade of trades) {
      const quantity = Number.isFinite(trade.quantity) && trade.quantity > 0 ? trade.quantity : 0;
      const notional = tradeNotional(trade);
      if (notional == null) continue;
      if (!Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.timestamp) || !["buy", "sell"].includes(trade.side) || quantity <= 0 || quantity < settings.minimumQuantity) continue;
      inputTradeCount++;
      const timestamp = Math.floor(trade.timestamp / windowMs) * windowMs;
      const bucketPrice = priceStep > 0 ? priceBucket(trade.price, priceStep) : trade.price;
      const gran = tradeGranularity(trade);
      const key = `${trade.provider}:${trade.symbol}:${timestamp}:${bucketPrice}:${trade.side}:${gran}:${trade.quantityUnit ?? "legacy"}`;
      const current = grouped.get(key);
      if (current) {
        current.quantity += quantity;
        current.notional += notional;
        current.notionalPriceSum += notional * trade.price;
        current.price = priceGroupTicks === 1 && priceStep > 0
          ? bucketPrice
          : (current.notional > 0 ? current.notionalPriceSum / current.notional : current.price);
        current.count += 1;
        current.firstTimestamp = Math.min(current.firstTimestamp, trade.timestamp);
        current.lastTimestamp = Math.max(current.lastTimestamp, trade.timestamp);
        if (trade.eventId) {
          current.eventIds = current.eventIds ? [...current.eventIds, trade.eventId] : [trade.eventId];
        }
        continue;
      }
      grouped.set(key, {
        id: key,
        timestamp,
        firstTimestamp: trade.timestamp,
        lastTimestamp: trade.timestamp,
        price: priceGroupTicks === 1 && priceStep > 0 ? bucketPrice : trade.price,
        side: trade.side,
        quantity,
        quantityUnit: trade.quantityUnit,
        notional,
        notionalPriceSum: notional * trade.price,
        count: 1,
        provider: trade.provider,
        symbol: trade.symbol,
        granularity: gran,
        eventGranularity: resolveEventGranularity(gran),
        method: "burst_clusters",
        windowMs,
        priceGroupTicks,
        eventIds: trade.eventId ? [trade.eventId] : undefined,
      });
    }
    candidates = [...grouped.values()].map(({ notionalPriceSum: _sum, ...cluster }) => ({
      ...cluster,
      isBurst: cluster.count > 1,
    }));
  }

  const resolvedThreshold = resolveAutoThreshold(
    candidates.map(c => c.notional),
    settings.minimumNotional,
    Boolean(settings.autoThreshold),
  );

  const clusters = candidates
    .filter(cluster => cluster.notional >= resolvedThreshold)
    .sort((left, right) => left.timestamp - right.timestamp || left.price - right.price || left.side.localeCompare(right.side))
    .slice(-Math.max(10, Math.min(500, settings.maxVisible || 500)));

  return {
    calculationVersion: BIG_TRADES_CALCULATION_VERSION,
    clusters,
    resolvedThreshold,
    candidateCount: candidates.length,
    inputTradeCount,
    method,
  };
}

/**
 * Compatibility wrapper around detectBigTrades.
 * Deterministically groups observed exchange prints when detectionMode is "burst_clusters",
 * or preserves individual normalized prints when detectionMode is "large_trades".
 */
export function aggregateBigTrades(
  trades: readonly TradeEvent[],
  tickSize: number,
  settings: BigTradesOverlaySettings,
): BigTradesSnapshot {
  return detectBigTrades(
    trades,
    {
      ...settings,
      detectionMode: "burst_clusters",
      priceGroupTicks: settings.priceGroupTicks && settings.priceGroupTicks > 0 ? settings.priceGroupTicks : 1,
    },
    tickSize,
  );
}

/** A bounded mutable accumulator for the renderer's direct stream subscription. */
export class BigTradesBuffer {
  private readonly trades: TradeEvent[] = [];

  constructor(private readonly capacity = 10_000) {}

  push(trade: TradeEvent) {
    this.trades.push(trade);
    if (this.trades.length > this.capacity) this.trades.splice(0, this.trades.length - this.capacity);
  }

  snapshot(tickSize: number, settings: BigTradesOverlaySettings): BigTradesSnapshot {
    return detectBigTrades(this.trades, settings, tickSize);
  }

  clear() { this.trades.length = 0; }
}
