import type { MarketProvider, ProviderId, TradeEvent } from "./types";
import { tradeGranularity } from "./trade-units";
import { fetchPublicInstrument, publicFetch } from "./public-data";
import { GATEIO_REST_URL, normalizeGateioSymbol } from "./gateio";

export interface NormalizedTradeEvent extends TradeEvent {
  eventId: string;
  granularity: "individual" | "aggregate";
  source: "historical" | "live";
}

export interface TradeCoverageRange {
  from: number;
  to: number;
}

export interface VenueTradeCoverage {
  provider: MarketProvider;
  symbol: string;
  supported: boolean;
  granularity: "individual" | "aggregate" | "unknown";
  loading: boolean;
  earliestMs: number | null;
  latestMs: number | null;
  fetchedRanges: TradeCoverageRange[];
  tradeCount: number;
  error: string | null;
  capped: boolean;
}

export type BigOrdersCoverageState =
  | "loading"
  | "covered"
  | "partial"
  | "no_matching_trades"
  | "no_trade_history"
  | "unavailable";

export interface BigOrdersCoverageReport {
  state: BigOrdersCoverageState;
  label: string;
  detail: string;
  venueLabel: string;
  granularityLabel: string;
  earliestMs: number | null;
  latestMs: number | null;
  tradeCount: number;
  matchedCount: number;
  resolvedThreshold: number;
  canBackfill: boolean;
}

export const SUPPORTED_HISTORICAL_TRADE_PROVIDERS = ["gateio", "binance"] as const;
export type HistoricalTradeProvider = (typeof SUPPORTED_HISTORICAL_TRADE_PROVIDERS)[number];

export function supportsHistoricalTrades(provider: string | null | undefined): provider is HistoricalTradeProvider {
  return provider === "gateio" || provider === "binance";
}

export function historicalTradeGranularity(provider: string | null | undefined): "individual" | "aggregate" | "unknown" {
  if (provider === "gateio") return "individual";
  if (provider === "binance") return "aggregate";
  return "unknown";
}

export function tradeVenueLabel(provider: string | null | undefined): string {
  switch (provider) {
    case "gateio": return "Gate.io";
    case "binance": return "Binance";
    case "bybit": return "Bybit";
    case "okx": return "OKX";
    case "hyperliquid": return "Hyperliquid";
    case "coinbase": return "Coinbase";
    case "mock": return "Simulated";
    default: return provider ? String(provider) : "Unknown";
  }
}

export function tradeGranularityLabel(granularity: "individual" | "aggregate" | "unknown"): string {
  if (granularity === "individual") return "Individual exchange prints";
  if (granularity === "aggregate") return "Batched aggTrades (Binance)";
  return "Unknown granularity";
}

function stableTradeKey(trade: TradeEvent): string {
  const id = trade.eventId ?? String(trade.sequence);
  return `${trade.provider}:${trade.symbol}:${id}`;
}

export function normalizeToArchivedTrade(
  trade: TradeEvent,
  source: "historical" | "live" = "live",
): NormalizedTradeEvent {
  const gran = tradeGranularity(trade);
  return {
    ...trade,
    eventId: trade.eventId ?? String(trade.sequence),
    granularity: gran === "aggregate" ? "aggregate" : "individual",
    source,
  };
}

/**
 * Merges historical and live trade events with stable exchange-ID deduplication
 * and deterministic ordering (timestamp asc, sequence asc, eventId asc).
 */
export function mergeNormalizedTrades(
  existing: readonly TradeEvent[],
  incoming: readonly TradeEvent[],
  maxTrades = 25_000,
): TradeEvent[] {
  const map = new Map<string, TradeEvent>();
  for (const t of existing) {
    map.set(stableTradeKey(t), t);
  }
  for (const t of incoming) {
    const key = stableTradeKey(t);
    if (!map.has(key)) {
      map.set(key, t);
    }
  }
  const merged = [...map.values()].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    return String(a.eventId ?? "").localeCompare(String(b.eventId ?? ""));
  });
  return merged.length > maxTrades ? merged.slice(merged.length - maxTrades) : merged;
}

export function mergeCoverageRanges(ranges: readonly TradeCoverageRange[]): TradeCoverageRange[] {
  const valid = ranges
    .filter(r => Number.isFinite(r.from) && Number.isFinite(r.to) && r.to > r.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (!valid.length) return [];
  const out: TradeCoverageRange[] = [{ ...valid[0] }];
  for (let i = 1; i < valid.length; i++) {
    const prev = out[out.length - 1];
    const next = valid[i];
    if (next.from <= prev.to + 60_000) {
      prev.to = Math.max(prev.to, next.to);
    } else {
      out.push({ ...next });
    }
  }
  return out;
}

export interface GateioRawTrade {
  id: number | string;
  contract?: string;
  create_time?: number | string;
  create_time_ms?: number | string;
  size: number | string;
  price: number | string;
}

/**
 * Normalizes a Gate.io futures REST trade record.
 * Note: Gate.io REST `create_time_ms` is returned in fractional seconds (e.g. 1798491604.919).
 */
export function normalizeGateioHistoricalTrade(
  raw: GateioRawTrade,
  nativeSymbol: string,
  contractMultiplier: number,
): NormalizedTradeEvent | null {
  if (!raw || raw.id == null || raw.price == null || raw.size == null) return null;
  if (!Number.isFinite(contractMultiplier) || contractMultiplier <= 0) return null;
  const price = Number(raw.price);
  const signedSize = Number(raw.size);
  const rawTs = Number(raw.create_time_ms ?? raw.create_time);
  const seq = Number(raw.id);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(signedSize) || signedSize === 0 || !Number.isFinite(rawTs) || !Number.isSafeInteger(seq) || seq < 0) {
    return null;
  }
  const timestamp = rawTs < 1e12 ? Math.round(rawTs * 1000) : Math.round(rawTs);
  return {
    type: "trade",
    provider: "gateio",
    environment: "live",
    symbol: raw.contract || nativeSymbol,
    exchange: "GATEIO",
    timestamp,
    sequence: seq,
    eventId: String(raw.id),
    price,
    quantity: Math.abs(signedSize),
    side: signedSize >= 0 ? "buy" : "sell",
    quantityUnit: "contracts",
    contractMultiplier,
    conditions: ["raw-trade"],
    granularity: "individual",
    source: "historical",
  };
}

export interface BinanceRawAggTrade {
  a: number;
  p: string | number;
  q: string | number;
  T: number;
  m: boolean;
}

/**
 * Normalizes a Binance USD-M Futures aggTrade record.
 * Explicitly labeled `aggregate` because Binance batches simultaneous fills at one price.
 */
export function normalizeBinanceAggTrade(
  raw: BinanceRawAggTrade,
  nativeSymbol: string,
): NormalizedTradeEvent | null {
  if (!raw || raw.a == null || raw.p == null || raw.q == null || raw.T == null || typeof raw.m !== "boolean") return null;
  const price = Number(raw.p);
  const quantity = Number(raw.q);
  const timestamp = Number(raw.T);
  const seq = Number(raw.a);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(timestamp) || !Number.isSafeInteger(seq) || seq < 0) {
    return null;
  }
  return {
    type: "trade",
    provider: "binance",
    environment: "live",
    symbol: nativeSymbol,
    exchange: "BINANCE",
    timestamp,
    sequence: seq,
    eventId: String(raw.a),
    price,
    quantity,
    side: raw.m ? "sell" : "buy",
    quantityUnit: "base",
    contractMultiplier: 1,
    conditions: ["aggregate-trade"],
    granularity: "aggregate",
    source: "historical",
  };
}

export function splitBinanceTradeWindows(fromMs: number, toMs: number, maxWindowMs = 55 * 60 * 1000, maxSlices = 6): TradeCoverageRange[] {
  const safeFrom = Math.max(0, Math.floor(fromMs));
  const safeTo = Math.floor(toMs);
  if (safeTo <= safeFrom) return [];
  const slices: TradeCoverageRange[] = [];
  let cursorEnd = safeTo;
  while (cursorEnd > safeFrom && slices.length < maxSlices) {
    const sliceStart = Math.max(safeFrom, cursorEnd - maxWindowMs);
    slices.push({ from: sliceStart, to: cursorEnd });
    cursorEnd = sliceStart - 1;
  }
  return slices.reverse();
}

export interface BackfillOptions {
  maxPages?: number;
  maxTrades?: number;
  signal?: AbortSignal;
  allowProxyFallback?: boolean;
  skipCache?: boolean;
  fetcher?: (input: string | URL, init?: RequestInit) => Promise<Response>;
}

export interface BackfillResult {
  trades: NormalizedTradeEvent[];
  coverage: VenueTradeCoverage;
}

const DB_NAME = "zterminal-trade-archive-v1";
const DB_VERSION = 1;
const STORE_NAME = "trades";
const MAX_CACHED_PER_KEY = 10_000;
const memoryCache = new Map<string, { trades: NormalizedTradeEvent[]; ranges: TradeCoverageRange[]; updatedAt: number }>();

function hasIndexedDb() {
  return typeof window !== "undefined" && typeof indexedDB !== "undefined";
}

let tradeDbPromise: Promise<IDBDatabase> | null = null;
function openTradeDb(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) return Promise.reject(new Error("IndexedDB unavailable"));
  if (!tradeDbPromise) {
    tradeDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); tradeDbPromise = null; };
        resolve(req.result);
      };
      req.onerror = () => { tradeDbPromise = null; reject(req.error); };
      req.onblocked = () => { tradeDbPromise = null; reject(new Error("Trade cache blocked")); };
    });
  }
  return tradeDbPromise;
}

async function readCachedTradeBucket(key: string): Promise<{ trades: NormalizedTradeEvent[]; ranges: TradeCoverageRange[] } | null> {
  const mem = memoryCache.get(key);
  if (mem) return { trades: mem.trades, ranges: mem.ranges };
  if (!hasIndexedDb()) return null;
  try {
    const db = await openTradeDb();
    const record = await new Promise<{ trades?: NormalizedTradeEvent[]; ranges?: TradeCoverageRange[]; updatedAt?: number } | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (record && Array.isArray(record.trades) && Array.isArray(record.ranges)) {
      memoryCache.set(key, { trades: record.trades, ranges: record.ranges, updatedAt: record.updatedAt ?? Date.now() });
      return { trades: record.trades, ranges: record.ranges };
    }
  } catch { /* Non-fatal cache miss. */ }
  return null;
}

async function writeCachedTradeBucket(key: string, trades: NormalizedTradeEvent[], ranges: TradeCoverageRange[]) {
  const trimmed = trades.slice(-MAX_CACHED_PER_KEY);
  const mergedRanges = mergeCoverageRanges(ranges);
  memoryCache.set(key, { trades: trimmed, ranges: mergedRanges, updatedAt: Date.now() });
  if (memoryCache.size > 16) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }
  if (!hasIndexedDb()) return;
  try {
    const db = await openTradeDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({ key, trades: trimmed, ranges: mergedRanges, updatedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* Ignore quota errors. */ }
}

async function fetchJsonWithProxyFallback(
  directUrl: string,
  proxyUrl: string | null,
  options: BackfillOptions,
): Promise<unknown> {
  const fetcher = options.fetcher ?? publicFetch;
  try {
    const res = await fetcher(directUrl, { signal: options.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (directError) {
    if (options.signal?.aborted) throw directError;
    const isBrowserWeb = typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window);
    if (proxyUrl && options.allowProxyFallback !== false && isBrowserWeb) {
      const res = await fetch(proxyUrl, { cache: "no-store", signal: options.signal ?? AbortSignal.timeout(20_000) });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? `Trade proxy HTTP ${res.status}`);
      }
      return await res.json();
    }
    throw directError;
  }
}

export async function fetchGateioHistoricalTrades(
  symbol: string,
  fromMs: number,
  toMs: number,
  options: BackfillOptions = {},
): Promise<{ trades: NormalizedTradeEvent[]; capped: boolean; nativeSymbol: string }> {
  const normalizedRoot = normalizeGateioSymbol(symbol);
  if (!normalizedRoot) throw new Error("Unsupported Gate.io symbol for historical trades.");
  const contract = await fetchPublicInstrument("gateio", symbol);
  const nativeSymbol = contract.symbol;
  const multiplier = contract.multiplier;
  if (!Number.isFinite(multiplier) || multiplier <= 0) {
    throw new Error(`Missing verified Gate.io contract multiplier for ${nativeSymbol}.`);
  }

  const maxPages = Math.min(8, Math.max(1, options.maxPages ?? 6));
  const maxTrades = Math.min(10_000, Math.max(100, options.maxTrades ?? 6_000));
  const fromSec = Math.max(1, Math.floor(fromMs / 1000));
  const toSec = Math.max(fromSec + 1, Math.ceil(toMs / 1000));

  const collected: NormalizedTradeEvent[] = [];
  let lastId: number | null = null;
  let capped = false;

  for (let page = 0; page < maxPages; page++) {
    options.signal?.throwIfAborted();
    const qs = new URLSearchParams({
      contract: nativeSymbol,
      from: String(fromSec),
      to: String(toSec),
      limit: "1000",
    });
    if (lastId != null) qs.set("last_id", String(lastId));
    const directUrl = `${GATEIO_REST_URL}/futures/usdt/trades?${qs.toString()}`;
    const proxyQs = new URLSearchParams({
      provider: "gateio",
      symbol: nativeSymbol,
      from: String(fromMs),
      to: String(toMs),
      limit: "1000",
    });
    if (lastId != null) proxyQs.set("last_id", String(lastId));
    const rawPayload = await fetchJsonWithProxyFallback(directUrl, `/api/trades?${proxyQs.toString()}`, options);
    const items = Array.isArray(rawPayload)
      ? rawPayload
      : (rawPayload && typeof rawPayload === "object" && Array.isArray((rawPayload as { trades?: unknown }).trades))
        ? (rawPayload as { trades: GateioRawTrade[] }).trades
        : [];
    if (!items.length) break;

    let oldestTs = Infinity;
    let minId = Infinity;
    for (const item of items as (GateioRawTrade | NormalizedTradeEvent)[]) {
      const normalized = "type" in item && item.type === "trade"
        ? (item as NormalizedTradeEvent)
        : normalizeGateioHistoricalTrade(item as GateioRawTrade, nativeSymbol, multiplier);
      if (!normalized) continue;
      if (normalized.timestamp >= fromMs && normalized.timestamp <= toMs) {
        collected.push(normalized);
      }
      if (normalized.timestamp < oldestTs) oldestTs = normalized.timestamp;
      if (normalized.sequence < minId) minId = normalized.sequence;
    }

    if (items.length < 1000 || oldestTs <= fromMs || !Number.isFinite(minId) || minId === lastId) {
      break;
    }
    if (collected.length >= maxTrades || page === maxPages - 1) {
      capped = true;
      break;
    }
    lastId = minId;
  }

  return {
    trades: mergeNormalizedTrades([], collected, maxTrades) as NormalizedTradeEvent[],
    capped,
    nativeSymbol,
  };
}

export async function fetchBinanceHistoricalTrades(
  symbol: string,
  fromMs: number,
  toMs: number,
  options: BackfillOptions = {},
): Promise<{ trades: NormalizedTradeEvent[]; capped: boolean; nativeSymbol: string }> {
  const nativeSymbol = symbol.trim().toUpperCase().replace(/[_-]/g, "");
  if (!/^[A-Z0-9]{4,24}$/.test(nativeSymbol)) {
    throw new Error("Unsupported Binance symbol for historical trades.");
  }
  const maxPages = Math.min(8, Math.max(1, options.maxPages ?? 6));
  const maxTrades = Math.min(10_000, Math.max(100, options.maxTrades ?? 6_000));
  const slices = splitBinanceTradeWindows(fromMs, toMs, 55 * 60 * 1000, maxPages);
  const collected: NormalizedTradeEvent[] = [];
  let capped = toMs - fromMs > 55 * 60 * 1000 * maxPages;

  for (const slice of slices) {
    options.signal?.throwIfAborted();
    const qs = new URLSearchParams({
      symbol: nativeSymbol,
      startTime: String(slice.from),
      endTime: String(slice.to),
      limit: "1000",
    });
    const directUrl = `https://fapi.binance.com/fapi/v1/aggTrades?${qs.toString()}`;
    const proxyQs = new URLSearchParams({
      provider: "binance",
      symbol: nativeSymbol,
      from: String(slice.from),
      to: String(slice.to),
      limit: "1000",
    });
    const rawPayload = await fetchJsonWithProxyFallback(directUrl, `/api/trades?${proxyQs.toString()}`, options);
    const items = Array.isArray(rawPayload)
      ? rawPayload
      : (rawPayload && typeof rawPayload === "object" && Array.isArray((rawPayload as { trades?: unknown }).trades))
        ? (rawPayload as { trades: BinanceRawAggTrade[] }).trades
        : [];
    if (items.length >= 1000) capped = true;
    for (const item of items as (BinanceRawAggTrade | NormalizedTradeEvent)[]) {
      const normalized = "type" in item && item.type === "trade"
        ? (item as NormalizedTradeEvent)
        : normalizeBinanceAggTrade(item as BinanceRawAggTrade, nativeSymbol);
      if (normalized && normalized.timestamp >= fromMs && normalized.timestamp <= toMs) {
        collected.push(normalized);
      }
    }
    if (collected.length >= maxTrades) {
      capped = true;
      break;
    }
  }

  return {
    trades: mergeNormalizedTrades([], collected, maxTrades) as NormalizedTradeEvent[],
    capped,
    nativeSymbol,
  };
}

export async function backfillHistoricalTrades(
  provider: MarketProvider | ProviderId,
  symbol: string,
  fromMs: number,
  toMs: number,
  options: BackfillOptions = {},
): Promise<BackfillResult> {
  const safeFrom = Math.max(0, Math.floor(fromMs));
  const safeTo = Math.min(Date.now(), Math.floor(toMs));
  const cleanSymbol = provider === "gateio"
    ? (normalizeGateioSymbol(symbol) ? (symbol.includes("_") ? symbol.toUpperCase() : `${symbol.toUpperCase().replace(/USDT$/, "")}_USDT`) : symbol.toUpperCase())
    : symbol.toUpperCase().replace(/[_-]/g, "");

  if (!supportsHistoricalTrades(provider)) {
    return {
      trades: [],
      coverage: {
        provider: provider as MarketProvider,
        symbol: cleanSymbol,
        supported: false,
        granularity: "unknown",
        loading: false,
        earliestMs: null,
        latestMs: null,
        fetchedRanges: [],
        tradeCount: 0,
        error: `Historical trade backfill is currently supported for Gate.io and Binance only (not ${tradeVenueLabel(provider)}).`,
        capped: false,
      },
    };
  }

  const cacheKey = `${provider}:${cleanSymbol}`;
  const cached = options.skipCache ? null : await readCachedTradeBucket(cacheKey);
  const existingTrades = cached?.trades ?? [];
  const existingRanges = cached?.ranges ?? [];

  if (existingRanges.some(r => r.from <= safeFrom + 60_000 && r.to >= safeTo - 60_000) && existingTrades.length > 0) {
    const earliestMs = existingTrades[0]?.timestamp ?? null;
    const latestMs = existingTrades.at(-1)?.timestamp ?? null;
    return {
      trades: existingTrades,
      coverage: {
        provider,
        symbol: cleanSymbol,
        supported: true,
        granularity: historicalTradeGranularity(provider),
        loading: false,
        earliestMs,
        latestMs,
        fetchedRanges: existingRanges,
        tradeCount: existingTrades.length,
        error: null,
        capped: false,
      },
    };
  }

  const fetched = provider === "gateio"
    ? await fetchGateioHistoricalTrades(cleanSymbol, safeFrom, safeTo, options)
    : await fetchBinanceHistoricalTrades(cleanSymbol, safeFrom, safeTo, options);

  const merged = mergeNormalizedTrades(existingTrades, fetched.trades, MAX_CACHED_PER_KEY) as NormalizedTradeEvent[];
  const nextRanges = mergeCoverageRanges([
    ...existingRanges,
    ...(fetched.trades.length ? [{ from: fetched.trades[0].timestamp, to: fetched.trades.at(-1)!.timestamp }] : [{ from: safeFrom, to: safeTo }]),
  ]);

  if (!options.skipCache && fetched.trades.length > 0) {
    await writeCachedTradeBucket(cacheKey, merged, nextRanges);
  }

  return {
    trades: merged,
    coverage: {
      provider,
      symbol: fetched.nativeSymbol,
      supported: true,
      granularity: historicalTradeGranularity(provider),
      loading: false,
      earliestMs: merged[0]?.timestamp ?? null,
      latestMs: merged.at(-1)?.timestamp ?? null,
      fetchedRanges: nextRanges,
      tradeCount: merged.length,
      error: null,
      capped: fetched.capped,
    },
  };
}

export function evaluateBigOrdersCoverage(input: {
  provider: MarketProvider | ProviderId;
  visibleFrom: number | null;
  visibleTo: number | null;
  coverage: VenueTradeCoverage | null;
  matchedCount: number;
  tradeCount: number;
  resolvedThreshold: number;
  isReplay?: boolean;
  isSnapshot?: boolean;
}): BigOrdersCoverageReport {
  const venueLabel = tradeVenueLabel(input.provider);
  const gran = input.coverage?.granularity ?? historicalTradeGranularity(input.provider);
  const granularityLabel = tradeGranularityLabel(gran);
  const canBackfill = !input.isSnapshot && supportsHistoricalTrades(input.provider);

  if (input.isSnapshot) {
    return {
      state: "no_trade_history",
      label: "No trade history",
      detail: "Archived OHLCV research dataset has no recorded trade events.",
      venueLabel,
      granularityLabel,
      earliestMs: null,
      latestMs: null,
      tradeCount: 0,
      matchedCount: 0,
      resolvedThreshold: input.resolvedThreshold,
      canBackfill: false,
    };
  }

  if (input.coverage?.loading) {
    return {
      state: "loading",
      label: "Backfilling…",
      detail: `Loading ${venueLabel} trade events for visible range…`,
      venueLabel,
      granularityLabel,
      earliestMs: input.coverage.earliestMs,
      latestMs: input.coverage.latestMs,
      tradeCount: input.tradeCount,
      matchedCount: input.matchedCount,
      resolvedThreshold: input.resolvedThreshold,
      canBackfill: false,
    };
  }

  if (input.coverage?.error && input.tradeCount === 0) {
    return {
      state: "unavailable",
      label: "Unavailable",
      detail: input.coverage.error,
      venueLabel,
      granularityLabel,
      earliestMs: null,
      latestMs: null,
      tradeCount: 0,
      matchedCount: 0,
      resolvedThreshold: input.resolvedThreshold,
      canBackfill,
    };
  }

  if (input.tradeCount === 0) {
    return {
      state: canBackfill ? "no_trade_history" : "unavailable",
      label: canBackfill ? "No trade history" : "Live only",
      detail: canBackfill
        ? input.isReplay
          ? `No trade archive covers this replay window. Backfill ${venueLabel} trades to replay markers.`
          : `No ${venueLabel} trade events loaded yet for this range.`
        : `${venueLabel} supports live trades only; select Gate.io or Binance for historical backfill.`,
      venueLabel,
      granularityLabel,
      earliestMs: null,
      latestMs: null,
      tradeCount: 0,
      matchedCount: 0,
      resolvedThreshold: input.resolvedThreshold,
      canBackfill,
    };
  }

  const earliestMs = input.coverage?.earliestMs ?? null;
  const latestMs = input.coverage?.latestMs ?? null;
  const fullyCovered =
    input.visibleFrom != null &&
    input.visibleTo != null &&
    earliestMs != null &&
    latestMs != null &&
    earliestMs <= input.visibleFrom + 60_000 &&
    latestMs >= input.visibleTo - 60_000;

  if (input.matchedCount === 0) {
    return {
      state: "no_matching_trades",
      label: "No matching trades",
      detail: `${input.tradeCount.toLocaleString()} ${venueLabel} trades checked; none ≥ $${Math.round(input.resolvedThreshold).toLocaleString()}.`,
      venueLabel,
      granularityLabel,
      earliestMs,
      latestMs,
      tradeCount: input.tradeCount,
      matchedCount: 0,
      resolvedThreshold: input.resolvedThreshold,
      canBackfill,
    };
  }

  if (!fullyCovered) {
    return {
      state: "partial",
      label: "Partial coverage",
      detail: `${input.matchedCount} markers from ${input.tradeCount.toLocaleString()} ${venueLabel} trades${input.coverage?.capped ? " (bounded window)" : ""}.`,
      venueLabel,
      granularityLabel,
      earliestMs,
      latestMs,
      tradeCount: input.tradeCount,
      matchedCount: input.matchedCount,
      resolvedThreshold: input.resolvedThreshold,
      canBackfill,
    };
  }

  return {
    state: "covered",
    label: "Covered",
    detail: `${input.matchedCount} markers from ${input.tradeCount.toLocaleString()} ${venueLabel} trades.`,
    venueLabel,
    granularityLabel,
    earliestMs,
    latestMs,
    tradeCount: input.tradeCount,
    matchedCount: input.matchedCount,
    resolvedThreshold: input.resolvedThreshold,
    canBackfill,
  };
}
