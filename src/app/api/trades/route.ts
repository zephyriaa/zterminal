import { NextRequest, NextResponse } from "next/server";
import { GATEIO_REST_URL, normalizeGateioSymbol } from "@/lib/market/gateio";
import { fetchInstrument } from "@/lib/market/instrument";
import {
  normalizeBinanceAggTrade,
  normalizeGateioHistoricalTrade,
  type BinanceRawAggTrade,
  type GateioRawTrade,
  type NormalizedTradeEvent,
} from "@/lib/market/historical-trades";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_WINDOW_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 15_000;
const cache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();

function cacheResponse(key: string, payload: Record<string, unknown>) {
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
  if (cache.size > 100) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

export async function GET(request: NextRequest) {
  const search = request.nextUrl.searchParams;
  const provider = (search.get("provider") ?? "").toLowerCase();
  const requestedSymbol = (search.get("symbol") ?? "").trim().toUpperCase();
  const rawFrom = Number(search.get("from"));
  const rawTo = Number(search.get("to"));
  const rawLimit = Number(search.get("limit") ?? 1000);
  const lastId = search.get("last_id");
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.floor(rawLimit))) : 1000;

  const fail = (error: string, status = 400) =>
    NextResponse.json({ provider, symbol: requestedSymbol, trades: [], error }, { status, headers: { "Cache-Control": "no-store" } });

  if (provider !== "gateio" && provider !== "binance") {
    return fail("Historical trade proxy supports gateio and binance only.", 422);
  }
  if (!requestedSymbol || !normalizeGateioSymbol(requestedSymbol)) {
    return fail("Invalid symbol.");
  }
  if (!Number.isFinite(rawFrom) || !Number.isFinite(rawTo) || rawFrom <= 0 || rawTo <= rawFrom) {
    return fail("Invalid from/to window.");
  }
  const safeTo = Math.min(Date.now(), Math.floor(rawTo));
  const safeFrom = Math.max(Math.floor(rawFrom), safeTo - MAX_WINDOW_MS);

  const cacheKey = `${provider}:${requestedSymbol}:${safeFrom}:${safeTo}:${limit}:${lastId ?? ""}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json({ ...cached.payload, cache: "server" }, { headers: { "Cache-Control": "no-store" } });
  }

  try {
    let trades: NormalizedTradeEvent[] = [];
    let nativeSymbol = requestedSymbol;

    if (provider === "gateio") {
      const contract = await fetchInstrument("gateio", requestedSymbol, request.signal);
      nativeSymbol = contract.symbol;
      const qs = new URLSearchParams({
        contract: nativeSymbol,
        from: String(Math.floor(safeFrom / 1000)),
        to: String(Math.ceil(safeTo / 1000)),
        limit: String(limit),
      });
      if (lastId && /^\d+$/.test(lastId)) qs.set("last_id", lastId);
      const res = await fetch(`${GATEIO_REST_URL}/futures/usdt/trades?${qs.toString()}`, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      });
      if (!res.ok) return fail(`Gate.io trades HTTP ${res.status}`, 502);
      const data = await res.json() as GateioRawTrade[];
      if (Array.isArray(data)) {
        trades = data
          .map(item => normalizeGateioHistoricalTrade(item, nativeSymbol, contract.multiplier))
          .filter((t): t is NormalizedTradeEvent => t !== null);
      }
    } else {
      nativeSymbol = requestedSymbol.replace(/[_-]/g, "");
      const qs = new URLSearchParams({
        symbol: nativeSymbol,
        startTime: String(safeFrom),
        endTime: String(safeTo),
        limit: String(limit),
      });
      const res = await fetch(`https://fapi.binance.com/fapi/v1/aggTrades?${qs.toString()}`, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      });
      if (!res.ok) return fail(`Binance aggTrades HTTP ${res.status}`, 502);
      const data = await res.json() as BinanceRawAggTrade[];
      if (Array.isArray(data)) {
        trades = data
          .map(item => normalizeBinanceAggTrade(item, nativeSymbol))
          .filter((t): t is NormalizedTradeEvent => t !== null);
      }
    }

    const payload = {
      provider,
      symbol: nativeSymbol,
      granularity: provider === "gateio" ? "individual" : "aggregate",
      from: safeFrom,
      to: safeTo,
      count: trades.length,
      trades,
      cache: "network",
    };
    cacheResponse(cacheKey, payload);
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Historical trade fetch failed", 502);
  }
}
