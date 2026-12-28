"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Wallet,
} from "lucide-react";
import { usePaperTrading } from "@/stores/paper-trading";
import { useWorkspace } from "@/stores/workspace";
import { useResearch } from "@/stores/research";
import { useMarketStream } from "@/hooks/use-market-stream";
import { useWorkspaceDock } from "./workspace-dock-controller";
import {
  getCachedBars,
  listCachedDatasets,
  purgeDataset,
  type DatasetMetadata,
} from "@/lib/market/bar-cache";
import {
  archiveMarketBarsNative,
  createWorkspaceNative,
  importHistory,
  isTauriRuntime,
  loadScene,
} from "@/lib/desktop/runtime";
import { TIMEFRAME_SECONDS, type Timeframe } from "@/lib/market/types";
import { cn } from "@/lib/utils";

const NOTIONAL_PRESETS = [1_000, 5_000, 10_000, 25_000];

function fmtUsd(value: number, signed = false): string {
  const abs = Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) return value >= 0 ? `+$${abs}` : `-$${abs}`;
  return value < 0 ? `-$${abs}` : `$${abs}`;
}

export function PaperTradingPanel() {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [qtyInput, setQtyInput] = useState("0.1");
  const [limitInput, setLimitInput] = useState("");
  const [activeTab, setActiveTab] = useState<"positions" | "orders" | "fills" | "archive">("positions");
  const [datasets, setDatasets] = useState<DatasetMetadata[]>([]);
  const [archiveMsg, setArchiveMsg] = useState<string | null>(null);

  const symbol = useWorkspace((s) => s.symbol);
  const timeframe = useWorkspace((s) => s.timeframe);
  const dock = useWorkspaceDock();
  const stream = useMarketStream(symbol, { trades: 1, depth: true });
  const livePrice = stream.lastTrade?.price ?? stream.derivatives?.markPrice ?? null;
  const bestBid = stream.quote?.bid ?? livePrice;
  const bestAsk = stream.quote?.ask ?? livePrice;
  const midPrice = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : livePrice;

  const {
    account,
    busy,
    lastError,
    lastMessage,
    refresh,
    placeOrder,
    cancelOrder,
    onTick,
    flattenPosition,
    toggleKillSwitch,
    resetAccount,
  } = usePaperTrading();

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!bestBid || !bestAsk) return;
    void onTick(symbol, bestBid, bestAsk, Date.now());
  }, [bestAsk, bestBid, onTick, symbol]);

  const loadArchiveList = useCallback(async () => {
    const list = await listCachedDatasets();
    setDatasets(list);
  }, []);

  useEffect(() => {
    if (activeTab === "archive") void loadArchiveList();
  }, [activeTab, loadArchiveList]);

  const refPrice = useMemo(() => {
    if (orderType === "limit") {
      const p = Number(limitInput);
      if (Number.isFinite(p) && p > 0) return p;
    }
    return side === "buy" ? (bestAsk ?? livePrice ?? 0) : (bestBid ?? livePrice ?? 0);
  }, [bestAsk, bestBid, limitInput, livePrice, orderType, side]);

  const qty = Number(qtyInput);
  const estNotional = Number.isFinite(qty) && qty > 0 && refPrice > 0 ? qty * refPrice : 0;
  const estFee = (estNotional * account.feeBps) / 10_000;

  const applyNotional = (usd: number) => {
    const p = refPrice > 0 ? refPrice : livePrice ?? 0;
    if (p <= 0) return;
    setQtyInput((usd / p).toFixed(p >= 1000 ? 4 : 2));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const currentPrice = side === "buy" ? (bestAsk ?? livePrice ?? refPrice) : (bestBid ?? livePrice ?? refPrice);
    if (!currentPrice || currentPrice <= 0) return;
    await placeOrder({
      symbol,
      side,
      orderType,
      qty,
      ...(orderType === "limit" ? { limitPrice: Number(limitInput) } : {}),
      currentPrice,
    });
  };

  const loadDatasetForReplay = async (ds: DatasetMetadata) => {
    setArchiveMsg("Loading archived segment…");
    try {
      const tf = (ds.timeframe in TIMEFRAME_SECONDS ? ds.timeframe : "1m") as Timeframe;
      const bars = await getCachedBars(ds.symbol, tf, ds.earliestMs, ds.latestMs, ds.source);
      if (!bars.length) {
        setArchiveMsg("No bars returned for this segment.");
        return;
      }
      useWorkspace.getState().setSymbol(ds.symbol);
      useWorkspace.getState().setTimeframe(tf);
      setArchiveMsg(`Loaded ${bars.length} archived ${ds.symbol} (${tf}) bars into Bar Replay.`);
      // Trigger chart reload from archived segment via research chartResult snapshot so replay works offline.
      useResearch.setState({
        chartResult: {
          dataset: {
            provider: ds.source === "gateio" ? "gateio" : "binance",
            symbol: ds.symbol,
            timeframe: tf,
            from: bars[0].t,
            to: bars[bars.length - 1].t,
            bars,
          },
          config: { multiplier: 1, tickSize: 0.01, quantityStep: 0.0001 },
          bars,
          trades: [],
        } as never,
      });
      dock.openPanel("chart");
      window.dispatchEvent(new Event("zterminal:enable-replay"));
    } catch (err) {
      setArchiveMsg(err instanceof Error ? err.message : "Failed to load archived bars.");
    }
  };

  const handleCsvImport = async (file: File | null) => {
    if (!file) return;
    if (!isTauriRuntime()) {
      setArchiveMsg("Native CSV SegmentStore import runs in ZTerminal desktop.");
      return;
    }
    try {
      const csv = await file.text();
      const wsId = `archive-${Date.now()}`;
      const intervalMs = TIMEFRAME_SECONDS[timeframe] * 1000;
      await createWorkspaceNative(wsId, file.name);
      const imported = await importHistory(wsId, 1, {
        csv,
        sourceName: file.name,
        symbol,
        intervalMs,
        tickSize: 0.01,
        quantityStep: 0.0001,
      });
      if (imported) {
        const bars = await loadScene(wsId, 0, 2000);
        if (bars?.length) {
          await archiveMarketBarsNative({
            provider: "custom_csv",
            symbol,
            timeframe,
            intervalMs,
            tickSize: 0.01,
            quantityStep: 0.0001,
            bars,
          });
        }
        setArchiveMsg(`Imported ${file.name} (${bars?.length ?? 0} bars) into local SegmentStore.`);
        await loadArchiveList();
      }
    } catch (err) {
      setArchiveMsg(err instanceof Error ? err.message : "CSV import failed.");
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#080a12] text-foreground">
      {/* Safety Banner + Account Summary */}
      <div className="border-b border-white/[0.08] bg-[#0b0e18] px-3 py-2">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Wallet className="h-3.5 w-3.5 text-[#c4b5fd]" />
            <span className="font-mono text-[10px] font-bold tracking-wider text-[#d8ccff]">
              PAPER TRADING · LOCAL RUST ENGINE · NO LIVE ORDERS
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void toggleKillSwitch()}
              className={cn(
                "flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold transition-colors",
                account.killSwitch
                  ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20",
              )}
              aria-pressed={account.killSwitch}
            >
              {account.killSwitch ? <ShieldAlert className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
              <span>{account.killSwitch ? "Kill Switch ON" : "Armed"}</span>
            </button>
            <button
              type="button"
              onClick={() => void resetAccount()}
              className="grid h-6 w-6 place-items-center rounded border border-white/10 text-muted-foreground hover:bg-white/10 hover:text-foreground"
              title="Reset paper account to $100,000"
              aria-label="Reset paper account"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-5 gap-2 font-mono-num text-[10px]">
          <Metric label="Equity" value={fmtUsd(account.equity)} />
          <Metric label="Cash" value={fmtUsd(account.cash)} />
          <Metric
            label="Unrealized"
            value={fmtUsd(account.unrealizedPnl, true)}
            tone={account.unrealizedPnl >= 0 ? "pos" : "neg"}
          />
          <Metric
            label="Realized"
            value={fmtUsd(account.realizedPnl, true)}
            tone={account.realizedPnl >= 0 ? "pos" : "neg"}
          />
          <Metric label="Fees" value={fmtUsd(account.totalFees)} />
        </div>
      </div>

      {/* Order Ticket */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="grid grid-cols-2 gap-2 border-b border-white/[0.08] bg-[#0d111e] p-3 text-[11px]"
      >
        <div className="col-span-2 flex items-center justify-between gap-2">
          <div className="flex overflow-hidden rounded border border-white/10">
            <button
              type="button"
              onClick={() => setSide("buy")}
              className={cn(
                "px-4 py-1 text-[11px] font-semibold transition-colors",
                side === "buy" ? "bg-emerald-600 text-white" : "bg-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              Buy / Long
            </button>
            <button
              type="button"
              onClick={() => setSide("sell")}
              className={cn(
                "px-4 py-1 text-[11px] font-semibold transition-colors",
                side === "sell" ? "bg-rose-600 text-white" : "bg-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              Sell / Short
            </button>
          </div>
          <div className="flex overflow-hidden rounded border border-white/10">
            <button
              type="button"
              onClick={() => setOrderType("market")}
              className={cn(
                "px-3 py-1 text-[10px] font-medium",
                orderType === "market" ? "bg-[#a78bfa]/25 text-[#e4dcff]" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Market
            </button>
            <button
              type="button"
              onClick={() => {
                setOrderType("limit");
                if (!limitInput && midPrice) setLimitInput(String(midPrice));
              }}
              className={cn(
                "px-3 py-1 text-[10px] font-medium",
                orderType === "limit" ? "bg-[#a78bfa]/25 text-[#e4dcff]" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Limit
            </button>
          </div>
        </div>

        <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
          <span>Quantity ({symbol})</span>
          <input
            type="number"
            step="any"
            value={qtyInput}
            onChange={(e) => setQtyInput(e.target.value)}
            className="rounded border border-white/10 bg-[#070910] px-2 py-1 font-mono-num text-[11px] text-foreground focus:border-[#a78bfa]/60 focus:outline-none"
          />
        </label>

        {orderType === "limit" ? (
          <label className="flex flex-col gap-1 text-[10px] text-muted-foreground">
            <span className="flex items-center justify-between">
              <span>Limit Price</span>
              <span className="flex gap-1">
                {bestBid && (
                  <button type="button" onClick={() => setLimitInput(String(bestBid))} className="text-[9px] text-emerald-300 hover:underline">
                    Bid
                  </button>
                )}
                {midPrice && (
                  <button type="button" onClick={() => setLimitInput(String(midPrice))} className="text-[9px] text-[#c4b5fd] hover:underline">
                    Mid
                  </button>
                )}
                {bestAsk && (
                  <button type="button" onClick={() => setLimitInput(String(bestAsk))} className="text-[9px] text-rose-300 hover:underline">
                    Ask
                  </button>
                )}
              </span>
            </span>
            <input
              type="number"
              step="any"
              value={limitInput}
              onChange={(e) => setLimitInput(e.target.value)}
              className="rounded border border-white/10 bg-[#070910] px-2 py-1 font-mono-num text-[11px] text-foreground focus:border-[#a78bfa]/60 focus:outline-none"
            />
          </label>
        ) : (
          <div className="flex flex-col justify-end font-mono-num text-[10px] text-muted-foreground">
            <span>Est. Fill: {refPrice > 0 ? refPrice.toLocaleString(undefined, { maximumFractionDigits: 4 }) : "Awaiting quote"}</span>
            <span>Notional: {fmtUsd(estNotional)} · Fee: {fmtUsd(estFee)}</span>
          </div>
        )}

        <div className="col-span-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {NOTIONAL_PRESETS.map((usd) => (
              <button
                key={usd}
                type="button"
                onClick={() => applyNotional(usd)}
                className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono-num text-[9.5px] text-muted-foreground hover:border-[#a78bfa]/40 hover:text-foreground"
              >
                ${usd / 1000}K
              </button>
            ))}
            {[25, 50].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => applyNotional((Math.max(0, account.cash) * pct) / 100)}
                className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono-num text-[9.5px] text-muted-foreground hover:border-[#a78bfa]/40 hover:text-foreground"
              >
                {pct}%
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={busy || account.killSwitch || !refPrice}
            className={cn(
              "rounded px-4 py-1.5 text-[11px] font-semibold text-white transition-colors disabled:opacity-40",
              side === "buy" ? "bg-emerald-600 hover:bg-emerald-500" : "bg-rose-600 hover:bg-rose-500",
            )}
          >
            {side === "buy" ? `Paper Buy ${symbol}` : `Paper Sell ${symbol}`}
          </button>
        </div>

        {(lastError || lastMessage) && (
          <p role={lastError ? "alert" : "status"} className={cn("col-span-2 text-[10px]", lastError ? "text-rose-300" : "text-[#c4b5fd]")}>
            {lastError ?? lastMessage}
          </p>
        )}
      </form>

      {/* Bottom Sub-Tabs */}
      <div className="flex items-center gap-1 border-b border-white/[0.08] bg-[#0b0e18] px-3 py-1.5 text-[10px]">
        {(
          [
            ["positions", `Positions (${account.positions.length})`],
            ["orders", `Open Orders (${account.openOrders.length})`],
            ["fills", `Fills (${account.fills.length})`],
            ["archive", "Local Archive"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={cn(
              "rounded px-2 py-1 font-medium transition-colors",
              activeTab === id ? "bg-[#a78bfa]/20 text-[#e4dcff]" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 text-[10.5px]">
        {activeTab === "positions" && (
          account.positions.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground">No open paper positions.</p>
          ) : (
            <div className="space-y-1.5">
              {account.positions.map((pos) => (
                <div key={pos.symbol} className="flex items-center justify-between gap-2 rounded border border-white/[0.07] bg-[#0e1220] px-2.5 py-2 font-mono-num">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-foreground">{pos.symbol}</span>
                      <span className={cn("rounded px-1 text-[9px]", pos.qty > 0 ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300")}>
                        {pos.qty > 0 ? "LONG" : "SHORT"} {Math.abs(pos.qty).toFixed(4)}
                      </span>
                    </div>
                    <p className="text-[9.5px] text-muted-foreground">
                      Entry {pos.avgEntryPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })} · Mark {pos.lastMarkPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={pos.unrealizedPnl >= 0 ? "text-emerald-400" : "text-rose-400"}>
                      {fmtUsd(pos.unrealizedPnl, true)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void flattenPosition(pos.symbol, pos.lastMarkPrice)}
                      className="rounded border border-white/15 px-2 py-0.5 text-[9.5px] text-foreground hover:bg-white/10"
                    >
                      Flatten
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        )}

        {activeTab === "orders" && (
          account.openOrders.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground">No working paper limit orders.</p>
          ) : (
            <div className="space-y-1.5">
              {account.openOrders.map((ord) => (
                <div key={ord.id} className="flex items-center justify-between gap-2 rounded border border-white/[0.07] bg-[#0e1220] px-2.5 py-2 font-mono-num">
                  <div>
                    <span className={ord.side === "buy" ? "text-emerald-400" : "text-rose-400"}>{ord.side.toUpperCase()}</span>{" "}
                    <span className="font-bold text-foreground">{ord.symbol}</span>{" "}
                    <span className="text-muted-foreground">{ord.qty} @ {ord.limitPrice?.toLocaleString()}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void cancelOrder(ord.id)}
                    className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[9.5px] text-rose-200 hover:bg-rose-500/20"
                  >
                    Cancel
                  </button>
                </div>
              ))}
            </div>
          )
        )}

        {activeTab === "fills" && (
          account.fills.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground">No paper fills yet.</p>
          ) : (
            <div className="space-y-1">
              {account.fills.map((fill) => (
                <div key={fill.id} className="flex items-center justify-between gap-2 rounded border border-white/[0.05] bg-white/[0.02] px-2 py-1.5 font-mono-num text-[10px]">
                  <div>
                    <span className={fill.side === "buy" ? "text-emerald-400" : "text-rose-400"}>{fill.side.toUpperCase()}</span>{" "}
                    <b>{fill.symbol}</b> {fill.qty} @ {fill.price.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                  </div>
                  <div className="text-right">
                    {Math.abs(fill.realizedPnl) > 0 && (
                      <span className={cn("mr-2", fill.realizedPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                        {fmtUsd(fill.realizedPnl, true)}
                      </span>
                    )}
                    <span className="text-muted-foreground">fee {fmtUsd(fill.fee)}</span>
                  </div>
                </div>
              ))}
            </div>
          )
        )}

        {activeTab === "archive" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Archive className="h-3.5 w-3.5 text-[#c4b5fd]" />
                <span>SegmentStore bar archive ({datasets.length})</span>
              </div>
              <div className="flex items-center gap-1.5">
                <label className="flex cursor-pointer items-center gap-1 rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] hover:bg-white/10">
                  <Upload className="h-3 w-3" />
                  <span>Import CSV</span>
                  <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void handleCsvImport(e.target.files?.[0] ?? null)} />
                </label>
                <button
                  type="button"
                  onClick={() => void loadArchiveList()}
                  className="grid h-6 w-6 place-items-center rounded border border-white/10 text-muted-foreground hover:text-foreground"
                  aria-label="Refresh archive list"
                >
                  <RefreshCw className="h-3 w-3" />
                </button>
              </div>
            </div>
            {archiveMsg && <p role="status" className="text-[10px] text-[#c4b5fd]">{archiveMsg}</p>}
            {datasets.length === 0 ? (
              <p className="rounded border border-dashed border-white/10 p-4 text-center text-muted-foreground">
                No archived segments yet. Click &ldquo;Archive&rdquo; inside the chart Bar Replay bar to save candles locally.
              </p>
            ) : (
              datasets.map((ds) => (
                <div key={ds.id} className="flex items-center justify-between gap-2 rounded border border-white/[0.07] bg-[#0e1220] px-2.5 py-2 font-mono-num">
                  <div className="min-w-0">
                    <div className="font-bold text-foreground">{ds.symbol} · {ds.timeframe} <span className="text-[9px] text-muted-foreground">({ds.source})</span></div>
                    <div className="text-[9.5px] text-muted-foreground">
                      {ds.count.toLocaleString()} bars · {new Date(ds.earliestMs).toLocaleDateString()} → {new Date(ds.latestMs).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void loadDatasetForReplay(ds)}
                      className="flex items-center gap-1 rounded bg-[#9ac7e5] px-2 py-1 text-[9.5px] font-semibold text-[#142532] hover:bg-[#b4d7ee]"
                    >
                      <Play className="h-2.5 w-2.5" />
                      <span>Load Replay</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void purgeDataset(ds.id).then(loadArchiveList)}
                      className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-rose-500/20 hover:text-rose-300"
                      aria-label={`Delete archive ${ds.id}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: "pos" | "neg" }) {
  return (
    <div className="rounded border border-white/[0.06] bg-white/[0.02] px-2 py-1">
      <div className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={cn("font-semibold", tone === "pos" ? "text-emerald-400" : tone === "neg" ? "text-rose-400" : "text-foreground")}>
        {value}
      </div>
    </div>
  );
}
