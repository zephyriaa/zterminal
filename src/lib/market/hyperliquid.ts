import {
  fetchHyperliquidBarsNative,
  fetchHyperliquidCatalogueNative,
  isTauriRuntime,
} from "@/lib/desktop/runtime";
import { chartHistoryRange, normalizeChartBars } from "./chart-data";
import { alignToTimeframe } from "./session";
import { TIMEFRAME_SECONDS, type Bar, type BarsResult, type ContractMetadata, type Timeframe } from "./types";

const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";

/** Normalizes symbols like `BTCUSDT`, `eth_usdt`, `SOL-USD-SWAP`, `HYPERLIQUID:HYPE` -> `"BTC"` / `"ETH"` / `"SOL"` / `"HYPE"`. */
export function normalizeHyperliquidCoin(input: string): string | null {
  const raw = input.trim().toUpperCase();
  const tail = raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1) : raw;
  let cleaned = tail
    .replace(/_PERP|-PERP|-SWAP|_SWAP/g, "")
    .replace(/[_-]/g, "");
  for (const suffix of ["USDT", "USDC", "USD"]) {
    if (cleaned.endsWith(suffix) && cleaned.length > suffix.length) {
      cleaned = cleaned.slice(0, -suffix.length);
      break;
    }
  }
  const coin = cleaned.replace(/[^A-Z0-9]/g, "");
  return coin.length > 0 && coin.length <= 16 ? coin : null;
}

export interface HyperliquidContractSummary {
  coin: string;
  markPrice: number;
  prevDayPrice: number;
  dayNtlVlm: number;
  openInterest: number;
  fundingHourly: number;
  tickSize: number;
  quantityStep: number;
}

export async function fetchHyperliquidCatalogue(): Promise<HyperliquidContractSummary[]> {
  if (isTauriRuntime()) {
    const native = await fetchHyperliquidCatalogueNative();
    if (native) return native;
  }
  const resp = await fetch(HYPERLIQUID_INFO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) throw new Error(`Hyperliquid catalogue HTTP ${resp.status}`);
  const data = (await resp.json()) as [{ universe?: { name: string; szDecimals?: number; isDelisted?: boolean }[] }, Record<string, string>[]];
  const universe = data?.[0]?.universe ?? [];
  const ctxs = data?.[1] ?? [];
  const out: HyperliquidContractSummary[] = [];
  for (let i = 0; i < Math.min(universe.length, ctxs.length); i++) {
    const asset = universe[i];
    const ctx = ctxs[i];
    if (!asset?.name || asset.isDelisted) continue;
    const markPrice = Number(ctx?.markPx ?? 0);
    if (!Number.isFinite(markPrice) || markPrice <= 0) continue;
    const szDecimals = Number.isFinite(asset.szDecimals) ? Math.min(8, Math.max(0, asset.szDecimals!)) : 4;
    out.push({
      coin: asset.name,
      markPrice,
      prevDayPrice: Number(ctx?.prevDayPx ?? markPrice) || markPrice,
      dayNtlVlm: Number(ctx?.dayNtlVlm ?? 0) || 0,
      openInterest: Number(ctx?.openInterest ?? 0) || 0,
      fundingHourly: Number(ctx?.funding ?? 0) || 0,
      tickSize: markPrice >= 10_000 ? 1 : markPrice >= 100 ? 0.01 : markPrice >= 1 ? 0.0001 : 0.00001,
      quantityStep: 10 ** -szDecimals,
    });
  }
  return out;
}

export async function fetchHyperliquidBarsResult(
  symbol: string,
  timeframe: Timeframe,
  toMs: number,
  count: number,
): Promise<BarsResult> {
  const coin = normalizeHyperliquidCoin(symbol);
  if (!coin) throw new Error(`Invalid Hyperliquid symbol: ${symbol}`);
  const range = chartHistoryRange(toMs, count, timeframe);
  let rawBars: Bar[] = [];

  if (isTauriRuntime()) {
    const native = await fetchHyperliquidBarsNative(coin, timeframe, range.from, toMs);
    if (native) rawBars = native;
  } else {
    const resp = await fetch(HYPERLIQUID_INFO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        type: "candleSnapshot",
        req: { coin, interval: timeframe, startTime: range.from, endTime: toMs },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) throw new Error(`Hyperliquid bars HTTP ${resp.status}`);
    const data = (await resp.json()) as { t: number; o: string; h: string; l: string; c: string; v: string }[];
    rawBars = (Array.isArray(data) ? data : []).map((d) => ({
      t: Number(d.t),
      o: Number(d.o),
      h: Number(d.h),
      l: Number(d.l),
      c: Number(d.c),
      v: Number(d.v),
    }));
  }

  const bars = normalizeChartBars(rawBars).filter(
    (bar) => bar.t >= range.from && bar.t < toMs && alignToTimeframe(bar.t, timeframe) === bar.t,
  );
  if (!bars.length) throw new Error(`Hyperliquid returned no valid candles for ${coin} (${timeframe})`);

  const lastPrice = bars[bars.length - 1].c;
  const tickSize = lastPrice >= 10_000 ? 1 : lastPrice >= 100 ? 0.01 : lastPrice >= 1 ? 0.0001 : 0.00001;
  const contract: ContractMetadata = {
    root: coin,
    symbol: coin,
    description: `${coin}/USD perpetual (Hyperliquid DEX)`,
    exchange: "HYPERLIQUID",
    product: "perpetual",
    tickSize,
    tickValue: tickSize,
    multiplier: 1,
    currency: "USD",
    session: "crypto",
    supportsDepth: true,
    supportsMBO: false,
    verified: true,
  };
  const retrievedAt = Date.now();
  return {
    symbol,
    canonicalSymbol: `${coin}USD`,
    nativeSymbol: coin,
    timeframe,
    selectedProvider: "hyperliquid",
    effectiveProvider: "hyperliquid",
    environment: "live",
    dataStatus: "HISTORICAL",
    contract,
    retrievedAt,
    sourceTimestamp: bars.at(-1)?.t ?? null,
    timestampUnit: "ms",
    integrity: "provider-ohlcv",
    cache: "network",
    requestedFrom: range.from,
    requestedTo: toMs,
    requestedCount: count,
    gapCount: Math.max(0, range.expected - bars.length),
    hasOpenCandle: bars.some((bar) => bar.t + TIMEFRAME_SECONDS[timeframe] * 1000 > retrievedAt),
    volumeUnit: "base",
    bars,
  };
}
