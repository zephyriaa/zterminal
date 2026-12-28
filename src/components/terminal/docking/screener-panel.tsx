"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Cpu, Radar, RefreshCw, Search } from "lucide-react";
import {
  isTauriRuntime,
  screenMarketsNative,
  type ScreenerRowNative,
  type ScreenerSortField,
} from "@/lib/desktop/runtime";
import { fetchHyperliquidCatalogue } from "@/lib/market/hyperliquid";
import { useWorkspace } from "@/stores/workspace";
import { useMultiChart } from "@/stores/multi-chart";
import { useWorkspaceDock } from "./workspace-dock-controller";
import type { MarketProvider } from "@/lib/market/types";
import { cn } from "@/lib/utils";

type StrategyPreset = "all" | "squeeze" | "oi" | "movers" | "oversold" | "overbought";
type VenueFilter = "all" | "hyperliquid" | "binance" | "bybit";

export const SCREENER_PRESETS: readonly { id: StrategyPreset; label: string }[] = [
  { id: "all", label: "All" },
  { id: "squeeze", label: "Funding Squeeze" },
  { id: "oi", label: "High OI" },
  { id: "movers", label: "Top Movers" },
  { id: "oversold", label: "Oversold" },
  { id: "overbought", label: "Overbought" },
];

export function presetToFilter(preset: StrategyPreset): {
  sortBy: ScreenerSortField;
  descending: boolean;
  minAbsFundingApr?: number;
  minOiUsd?: number;
  rsiMax?: number;
  rsiMin?: number;
} {
  switch (preset) {
    case "squeeze":
      return { sortBy: "absFundingApr", descending: true, minAbsFundingApr: 25 };
    case "oi":
      return { sortBy: "openInterestUsd", descending: true, minOiUsd: 1_000_000 };
    case "movers":
      return { sortBy: "change24hPct", descending: true };
    case "oversold":
      return { sortBy: "rsi14", descending: false, rsiMax: 35 };
    case "overbought":
      return { sortBy: "rsi14", descending: true, rsiMin: 65 };
    case "all":
    default:
      return { sortBy: "volume24hUsd", descending: true };
  }
}

export function sortScreenerRows(
  rows: readonly ScreenerRowNative[],
  sortBy: ScreenerSortField,
  descending: boolean,
): ScreenerRowNative[] {
  const key = (row: ScreenerRowNative): number => {
    switch (sortBy) {
      case "volume24hUsd": return row.volume24hUsd;
      case "change24hPct": return row.change24hPct;
      case "openInterestUsd": return row.openInterestUsd ?? -1;
      case "fundingAprPct": return row.fundingAprPct ?? Number.NEGATIVE_INFINITY;
      case "absFundingApr": return row.fundingAprPct != null ? Math.abs(row.fundingAprPct) : -1;
      case "rsi14": return row.rsi14 ?? -1;
      case "relVolume": return row.relVolume ?? -1;
      case "price": return row.price;
    }
  };
  return [...rows].sort((a, b) => {
    const diff = key(a) - key(b);
    return descending ? -diff : diff;
  });
}

function fmtCompactUsd(val?: number | null): string {
  if (val == null || !Number.isFinite(val)) return "—";
  if (val >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e3) return `$${(val / 1e3).toFixed(0)}K`;
  return `$${val.toFixed(0)}`;
}

export function ScreenerPanel() {
  const [venue, setVenue] = useState<VenueFilter>("all");
  const [preset, setPreset] = useState<StrategyPreset>("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<ScreenerSortField>("volume24hUsd");
  const [descending, setDescending] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [rows, setRows] = useState<ScreenerRowNative[]>([]);
  const [telemetry, setTelemetry] = useState<{ scanned: number; computeMs: number; cores: number } | null>(null);

  const dock = useWorkspaceDock();

  const runScan = useCallback(async () => {
    setLoading(true);
    setError(null);
    setWarnings([]);
    const presetCfg = presetToFilter(preset);
    const activeSort = sortBy;
    const activeDesc = descending;
    try {
      if (isTauriRuntime()) {
        const venues = venue === "all" ? ["hyperliquid", "binance", "bybit"] : [venue];
        const resp = await screenMarketsNative(venues, {
          venue: venue === "all" ? undefined : venue,
          search: search.trim() || undefined,
          minAbsFundingApr: presetCfg.minAbsFundingApr,
          minOiUsd: presetCfg.minOiUsd,
          rsiMin: presetCfg.rsiMin,
          rsiMax: presetCfg.rsiMax,
          sortBy: activeSort,
          descending: activeDesc,
          limit: 150,
        });
        if (resp) {
          setRows(resp.rows);
          setWarnings(resp.warnings);
          setTelemetry({
            scanned: resp.scannedCount,
            computeMs: resp.computeUs / 1000,
            cores: resp.threadsUsed,
          });
          setLoading(false);
          return;
        }
      }
      // Browser fallback: scan Hyperliquid public catalogue locally.
      const started = performance.now();
      const hl = await fetchHyperliquidCatalogue();
      const mapped: ScreenerRowNative[] = hl.map((c) => {
        const chg = c.prevDayPrice > 0 ? ((c.markPrice - c.prevDayPrice) / c.prevDayPrice) * 100 : 0;
        const apr = c.fundingHourly * 24 * 365 * 100;
        return {
          venue: "hyperliquid",
          symbol: c.coin,
          price: c.markPrice,
          change24hPct: chg,
          volume24hUsd: c.dayNtlVlm,
          openInterestUsd: c.openInterest * c.markPrice,
          fundingAprPct: apr,
          trend: chg >= 2 ? "bullish" : chg <= -2 ? "bearish" : "neutral",
          signal: Math.abs(apr) >= 40 ? "Funding Squeeze" : Math.abs(chg) >= 6 ? "Breakout" : "Neutral",
        };
      });
      setRows(sortScreenerRows(mapped, activeSort, activeDesc).slice(0, 150));
      setTelemetry({ scanned: hl.length, computeMs: performance.now() - started, cores: 1 });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Screener scan failed.");
    } finally {
      setLoading(false);
    }
  }, [descending, preset, search, sortBy, venue]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => void runScan(), 30_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, runScan]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (venue !== "all" && r.venue !== venue) return false;
      if (q && !r.symbol.toLowerCase().includes(q) && !r.venue.includes(q)) return false;
      return true;
    });
    return sortScreenerRows(filtered, sortBy, descending);
  }, [descending, rows, search, sortBy, venue]);

  const toggleSort = (field: ScreenerSortField) => {
    if (sortBy === field) setDescending((d) => !d);
    else {
      setSortBy(field);
      setDescending(field !== "rsi14");
    }
  };

  const selectPreset = (next: StrategyPreset) => {
    setPreset(next);
    const cfg = presetToFilter(next);
    setSortBy(cfg.sortBy);
    setDescending(cfg.descending);
  };

  const openSymbol = (row: ScreenerRowNative) => {
    const targetSymbol = row.symbol;
    const ws = useWorkspace.getState();
    ws.setSymbol(targetSymbol);
    if (!ws.aggregated && ["hyperliquid", "binance", "bybit"].includes(row.venue)) {
      ws.setMarketProvider(row.venue as MarketProvider);
    }
    const mc = useMultiChart.getState();
    mc.setPaneSymbol(mc.activePaneIndex, targetSymbol);
    dock.openPanel("chart");
  };

  const sortHeader = (label: string, field: ScreenerSortField, right = true) => (
    <th className={cn("sticky top-0 z-10 bg-[#0b0e18] px-2 py-1.5 font-medium text-muted-foreground", right ? "text-right" : "text-left")}>
      <button
        type="button"
        onClick={() => toggleSort(field)}
        className={cn("inline-flex items-center gap-0.5 hover:text-foreground", sortBy === field && "text-[#c4b5fd]")}
      >
        <span>{label}</span>
        {sortBy === field && (descending ? <ArrowDown className="h-2.5 w-2.5" /> : <ArrowUp className="h-2.5 w-2.5" />)}
      </button>
    </th>
  );

  return (
    <div className="flex h-full w-full flex-col bg-[#080a12] text-foreground">
      {/* Header & Telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0b0e18] px-3 py-2">
        <div className="flex items-center gap-2">
          <Radar className="h-4 w-4 text-[#c4b5fd]" />
          <span className="text-[11px] font-semibold tracking-wide text-foreground">Multi-Core Market Screener</span>
          {telemetry && (
            <span className="inline-flex items-center gap-1 rounded border border-[#a78bfa]/30 bg-[#a78bfa]/10 px-1.5 py-0.5 font-mono-num text-[9.5px] text-[#d8ccff]">
              <Cpu className="h-2.5 w-2.5" />
              Scanned {telemetry.scanned} · {telemetry.computeMs.toFixed(1)}ms · {telemetry.cores} core{telemetry.cores === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
            <span>Auto 30s</span>
          </label>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runScan()}
            className="flex items-center gap-1 rounded border border-white/10 bg-white/[0.04] px-2 py-1 text-[10px] text-foreground hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Venue, Presets & Search */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] bg-[#0d111e] px-3 py-2 text-[10px]">
        <div className="flex items-center gap-0.5 rounded border border-white/10 p-0.5">
          {(["all", "hyperliquid", "binance", "bybit"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setVenue(v)}
              className={cn(
                "rounded px-2 py-0.5 font-medium capitalize transition-colors",
                venue === v ? "bg-[#a78bfa]/25 text-[#e4dcff]" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {v === "all" ? "All Venues" : v}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {SCREENER_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPreset(p.id)}
              className={cn(
                "rounded-full border px-2 py-0.5 font-medium transition-colors",
                preset === p.id
                  ? "border-[#a78bfa]/50 bg-[#a78bfa]/20 text-[#e4dcff]"
                  : "border-white/10 text-muted-foreground hover:border-white/25 hover:text-foreground",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="relative ml-auto min-w-[160px]">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter ticker…"
            aria-label="Filter screener ticker"
            className="w-full rounded border border-white/10 bg-[#070910] py-1 pl-7 pr-2 text-[10px] text-foreground placeholder:text-muted-foreground focus:border-[#a78bfa]/60 focus:outline-none"
          />
        </div>
      </div>

      {error && <p role="alert" className="bg-rose-500/10 px-3 py-1.5 text-[10px] text-rose-200">{error}</p>}
      {warnings.length > 0 && <p role="status" className="bg-amber-500/10 px-3 py-1 text-[9.5px] text-amber-200">{warnings.join(" · ")}</p>}

      {/* Results Table */}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse font-mono-num text-[10.5px]">
          <thead>
            <tr className="border-b border-white/[0.08]">
              <th className="sticky top-0 z-10 bg-[#0b0e18] px-3 py-1.5 text-left font-medium text-muted-foreground">Symbol</th>
              <th className="sticky top-0 z-10 bg-[#0b0e18] px-2 py-1.5 text-left font-medium text-muted-foreground">Venue</th>
              {sortHeader("Price", "price")}
              {sortHeader("24h %", "change24hPct")}
              {sortHeader("24h Vol", "volume24hUsd")}
              {sortHeader("Open Int", "openInterestUsd")}
              {sortHeader("Funding APR", "fundingAprPct")}
              {sortHeader("RSI 14", "rsi14")}
              <th className="sticky top-0 z-10 bg-[#0b0e18] px-3 py-1.5 text-left font-medium text-muted-foreground">Signal</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-3 py-8 text-center text-muted-foreground">
                  {loading ? "Scanning live perpetual markets in Rust…" : "No symbols match your filter."}
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => (
                <tr
                  key={`${row.venue}:${row.symbol}`}
                  onClick={() => openSymbol(row)}
                  className="cursor-pointer border-b border-white/[0.04] transition-colors hover:bg-[#a78bfa]/10"
                >
                  <td className="px-3 py-1.5 font-semibold text-foreground">{row.symbol}</td>
                  <td className="px-2 py-1.5">
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] uppercase text-muted-foreground">
                      {row.venue === "hyperliquid" ? "HL DEX" : row.venue}
                    </span>
                  </td>
                  <td className="px-2 py-1.5 text-right text-foreground">
                    {row.price.toLocaleString(undefined, { maximumFractionDigits: row.price >= 100 ? 2 : 5 })}
                  </td>
                  <td className={cn("px-2 py-1.5 text-right", row.change24hPct >= 0 ? "text-emerald-400" : "text-rose-400")}>
                    {row.change24hPct >= 0 ? "+" : ""}{row.change24hPct.toFixed(2)}%
                  </td>
                  <td className="px-2 py-1.5 text-right text-muted-foreground">{fmtCompactUsd(row.volume24hUsd)}</td>
                  <td className="px-2 py-1.5 text-right text-muted-foreground">{fmtCompactUsd(row.openInterestUsd)}</td>
                  <td className={cn("px-2 py-1.5 text-right", row.fundingAprPct == null ? "text-muted-foreground" : row.fundingAprPct >= 0 ? "text-emerald-300" : "text-rose-300")}>
                    {row.fundingAprPct == null ? "—" : `${row.fundingAprPct >= 0 ? "+" : ""}${row.fundingAprPct.toFixed(1)}%`}
                  </td>
                  <td className={cn("px-2 py-1.5 text-right", row.rsi14 == null ? "text-muted-foreground" : row.rsi14 <= 30 ? "text-emerald-400 font-bold" : row.rsi14 >= 70 ? "text-rose-400 font-bold" : "text-foreground")}>
                    {row.rsi14 == null ? "—" : row.rsi14.toFixed(1)}
                  </td>
                  <td className="px-3 py-1.5">
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[9px] font-medium",
                        row.signal === "Funding Squeeze"
                          ? "bg-amber-500/20 text-amber-200"
                          : row.signal === "Oversold"
                            ? "bg-emerald-500/20 text-emerald-200"
                            : row.signal === "Overbought"
                              ? "bg-rose-500/20 text-rose-200"
                              : row.signal === "Vol Spike" || row.signal === "Breakout"
                                ? "bg-[#a78bfa]/25 text-[#e4dcff]"
                                : "bg-white/[0.05] text-muted-foreground",
                      )}
                    >
                      {row.signal}
                    </span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
