"use client";

import Link from "next/link";
import { useState } from "react";

export type ExampleTrade = {
  id: string;
  side: string;
  entryTime: number;
  exitTime?: number | null;
  entryPrice: number | null;
  exitPrice: number | null;
  quantity: number | null;
  pnl: number | null;
  fees: number | null;
  status: string;
  exitReason?: string;
};

type TradeFilter = "all" | "winning" | "losing";

const formatNumber = (value: number | null | undefined) =>
  value == null ? "Unavailable" : value.toLocaleString("en-US", { maximumFractionDigits: 4 });

const formatUtc = (ts: number | null | undefined) =>
  ts == null ? "Open" : `${new Date(ts).toISOString().slice(0, 16).replace("T", " ")} UTC`;

export function ExampleReportInteractive({ trades }: { trades: ExampleTrade[] }) {
  const [filter, setFilter] = useState<TradeFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(trades[0]?.id ?? null);

  const visibleTrades = trades.filter(trade => {
    if (filter === "winning") return (trade.pnl ?? 0) > 0;
    if (filter === "losing") return (trade.pnl ?? 0) < 0;
    return true;
  });

  const selected = visibleTrades.find(t => t.id === selectedId) ?? visibleTrades[0] ?? null;

  return (
    <section className="space-y-4" aria-labelledby="example-trades-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="example-trades-heading" className="text-xl font-semibold">Trades and accounting</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-border p-0.5 text-xs" role="group" aria-label="Filter trades">
            {(["all", "winning", "losing"] as const).map(id => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={
                  filter === id
                    ? "rounded bg-[#538bb2]/28 px-2.5 py-1 font-medium text-[#f1f5f9]"
                    : "rounded px-2.5 py-1 text-muted-foreground hover:text-foreground"
                }
              >
                {id === "all" ? `All (${trades.length})` : id === "winning" ? "Winning" : "Losing"}
              </button>
            ))}
          </div>
          <Link
            href="/workspaces?open=sample"
            className="rounded-md border border-[#9ac7e5]/45 bg-[#538bb2]/20 px-3 py-1.5 text-xs font-medium text-[#f1f5f9] hover:bg-[#538bb2]/34"
          >
            Inspect in offline sample workspace →
          </Link>
        </div>
      </div>

      {selected && (
        <div
          className="rounded-lg border border-[#344b5f] bg-[#18232d] p-4 text-sm"
          role="region"
          aria-label="Selected trade fill details"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/60">
            <span className="font-semibold text-[#f1f5f9]">
              Selected Trade #{selected.id} · {selected.side.toUpperCase()} ({selected.status})
            </span>
            <span className={(selected.pnl ?? 0) >= 0 ? "font-mono text-emerald-400" : "font-mono text-rose-400"}>
              Net P&amp;L: {(selected.pnl ?? 0) >= 0 ? "+" : ""}{formatNumber(selected.pnl)}
            </span>
          </div>
          <dl className="mt-3 grid gap-3 sm:grid-cols-4 text-xs">
            <div><dt className="text-muted-foreground">Entry fill</dt><dd className="font-mono tabular-nums">{formatNumber(selected.entryPrice)} · {formatUtc(selected.entryTime)}</dd></div>
            <div><dt className="text-muted-foreground">Exit / mark</dt><dd className="font-mono tabular-nums">{formatNumber(selected.exitPrice)} · {formatUtc(selected.exitTime)}</dd></div>
            <div><dt className="text-muted-foreground">Quantity &amp; fees</dt><dd className="font-mono tabular-nums">{formatNumber(selected.quantity)} · fee {formatNumber(selected.fees)}</dd></div>
            <div><dt className="text-muted-foreground">Exit reason</dt><dd className="font-mono">{selected.exitReason ?? selected.status}</dd></div>
          </dl>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Trades from the fixed synthetic example</caption>
          <thead>
            <tr>
              {["Side", "Entry", "Exit / mark", "Quantity", "P&L", "Fees", "Status"].map(label => (
                <th className="border-b border-border p-2 font-medium" key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleTrades.map(trade => {
              const isSelected = selected?.id === trade.id;
              return (
                <tr
                  key={trade.id}
                  tabIndex={0}
                  onClick={() => setSelectedId(trade.id)}
                  onKeyDown={event => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelectedId(trade.id);
                    }
                  }}
                  aria-selected={isSelected}
                  className={
                    isSelected
                      ? "cursor-pointer bg-[#538bb2]/18 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9ac7e5]"
                      : "cursor-pointer hover:bg-white/[0.03] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#9ac7e5]"
                  }
                >
                  {[
                    trade.side,
                    formatNumber(trade.entryPrice),
                    formatNumber(trade.exitPrice),
                    formatNumber(trade.quantity),
                    formatNumber(trade.pnl),
                    formatNumber(trade.fees),
                    trade.status,
                  ].map((value, index) => (
                    <td className="border-b border-border p-2 tabular-nums" key={index}>{value}</td>
                  ))}
                </tr>
              );
            })}
            {!visibleTrades.length && (
              <tr>
                <td colSpan={7} className="border-b border-border p-4 text-center text-muted-foreground">
                  No trades match the selected filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
