"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useMarketStream } from "@/hooks/use-market-stream";
import { useWorkspace } from "@/stores/workspace";
import { useShallow } from "zustand/react/shallow";
import { useMarketContract } from "@/hooks/use-market-contract";
import { pricePrecision } from "@/lib/market/contracts";
import { chartDocumentKey, PRIMARY_CHART_ID } from "@/lib/chart/contracts";
import { CHART_OVERLAY_SCHEMA_VERSION } from "@/lib/chart/overlays/contracts";
import { DEFAULT_ORDER_FLOW_SETTINGS, ORDER_FLOW_CONTEXT_ID, sanitizeOrderFlowSettings } from "@/lib/market/order-flow-context";
import { describeFeedState } from "@/lib/market/feed-state";
import { useChartDocuments } from "@/stores/chart-documents";
import type { DepthLevel, Timeframe } from "@/lib/market/types";
import { OrderFlowContext } from "./order-flow-context";

export interface OrderbookLadderRow {
  side: "buy" | "sell";
  price: number;
  size: number;
  cumSize: number;
  depthPct: number;
}

export interface OrderbookLadder {
  asks: OrderbookLadderRow[];
  bids: OrderbookLadderRow[];
  bestAsk: number | null;
  bestBid: number | null;
  spread: number | null;
  mid: number | null;
  spreadBps: number | null;
  maxCumSize: number;
}

export function buildOrderbookLadder(levels: readonly DepthLevel[], maxLevels = 12): OrderbookLadder {
  const askMap = new Map<number, number>();
  const bidMap = new Map<number, number>();
  for (const level of levels) {
    if (!Number.isFinite(level.price) || level.price <= 0 || !Number.isFinite(level.size) || level.size <= 0) {
      continue;
    }
    const target = level.side === "sell" ? askMap : bidMap;
    target.set(level.price, (target.get(level.price) ?? 0) + level.size);
  }
  const rawAsks = Array.from(askMap, ([price, size]) => ({ side: "sell" as const, price, size }))
    .sort((a, b) => a.price - b.price)
    .slice(0, maxLevels);
  const rawBids = Array.from(bidMap, ([price, size]) => ({ side: "buy" as const, price, size }))
    .sort((a, b) => b.price - a.price)
    .slice(0, maxLevels);

  let askCum = 0;
  const asksAsc = rawAsks.map(level => {
    askCum += level.size;
    return { side: level.side, price: level.price, size: level.size, cumSize: askCum };
  });

  let bidCum = 0;
  const bidsDesc = rawBids.map(level => {
    bidCum += level.size;
    return { side: level.side, price: level.price, size: level.size, cumSize: bidCum };
  });

  const maxCumSize = Math.max(askCum, bidCum, 0);
  const pct = (cumSize: number) => {
    if (maxCumSize <= 0) return 0;
    if (!Number.isFinite(maxCumSize)) {
      return Number.isFinite(cumSize) ? Math.min(100, Math.max(0, (cumSize / Number.MAX_VALUE) * 100)) : 100;
    }
    return Math.min(100, Math.max(0, (cumSize / maxCumSize) * 100));
  };

  const asks = asksAsc.reverse().map(row => ({ ...row, depthPct: pct(row.cumSize) }));
  const bids = bidsDesc.map(row => ({ ...row, depthPct: pct(row.cumSize) }));

  const bestAsk = rawAsks[0]?.price ?? null;
  const bestBid = rawBids[0]?.price ?? null;
  const spread = bestAsk != null && bestBid != null ? bestAsk - bestBid : null;
  const mid = bestAsk != null && bestBid != null ? (bestAsk + bestBid) / 2 : null;
  const spreadBps = spread != null && mid != null && mid > 0 ? (spread / mid) * 10_000 : null;

  return { asks, bids, bestAsk, bestBid, spread, mid, spreadBps, maxCumSize };
}

export function OrderbookPanel() {
  const { symbol, activeWorkspaceId, timeframe, aggregated } = useWorkspace(
    useShallow(s => ({
      symbol: s.symbol,
      activeWorkspaceId: s.activeWorkspaceId,
      timeframe: s.timeframe,
      aggregated: s.aggregated,
    })),
  );
  const stream = useMarketStream(symbol, { trades: 2000, depth: true });
  const { depth, state, provider, dataStatus, reason } = stream;
  const contract = useMarketContract(symbol, provider);
  const seed = useMemo(() => ({ workspaceId: activeWorkspaceId, chartId: PRIMARY_CHART_ID, instrument: { provider, exchange: contract.exchange, product: contract.product, nativeSymbol: contract.verified ? contract.symbol : stream.nativeSymbol ?? symbol }, timeframe: timeframe as Timeframe }), [activeWorkspaceId, provider, contract, stream.nativeSymbol, symbol, timeframe]);
  const documentId = chartDocumentKey(activeWorkspaceId, PRIMARY_CHART_ID, seed.instrument);
  const document = useChartDocuments(current => current.documents[documentId]);
  const context = document?.overlays.find(overlay => overlay.id === ORDER_FLOW_CONTEXT_ID && overlay.type === "order-flow-context");
  const settings = useMemo(() => sanitizeOrderFlowSettings(context?.settings ?? DEFAULT_ORDER_FLOW_SETTINGS), [context?.settings]);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [stagedNote, setStagedNote] = useState("");
  useEffect(() => {
    let disposed = false;
    void Promise.resolve(useChartDocuments.persist.hasHydrated() ? undefined : useChartDocuments.persist.rehydrate()).then(() => { if (!disposed) setPreferencesReady(useChartDocuments.persist.hasHydrated()); });
    return () => { disposed = true; };
  }, []);
  const live = contract.verified === true && state === "connected" && (stream.depthStatus ?? dataStatus) === "LIVE";
  const ladder = useMemo(() => (live ? buildOrderbookLadder(depth, 12) : buildOrderbookLadder([], 12)), [depth, live]);
  const hasLevels = ladder.asks.length > 0 || ladder.bids.length > 0;
  const digits = Math.max(2, pricePrecision(contract.tickSize));

  const formatPrice = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const stagePrice = (price: number, side: "buy" | "sell") => {
    window.dispatchEvent(new CustomEvent("zterminal:stage-price", { detail: { symbol, price, side } }));
    const formatted = String(price);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(formatted).catch(() => {});
    }
    setStagedNote(`Staged ${formatPrice(price)} (${side === "buy" ? "Bid" : "Ask"})`);
  };

  const depthStreamState = stream.health?.streams?.depth.state;
  const feedState = describeFeedState({
    state,
    dataStatus: !live && depthStreamState === "GAP_DETECTED" ? "DEGRADED" : (stream.depthStatus ?? dataStatus),
    reason: stream.health?.streams?.depth.reason ?? reason,
  });
  const venueLabel = provider === "gateio" ? "Gate.io" : provider ? provider.toUpperCase() : "No venue";
  const emptyStatusTitle = !live
    ? !contract.verified
      ? "UNVERIFIED INSTRUMENT"
      : depthStreamState === "GAP_DETECTED"
        ? "DEPTH: GAP DETECTED"
        : `DEPTH: ${feedState.code}`
    : "No verified depth available";

  return (
    <section className="zt-orderbook overflow-y-auto" aria-label="Live order book" data-testid="orderbook-panel">
      <header>
        <div className="flex flex-col gap-0.5">
          <b>{symbol}</b>
          <span className="zt-ob-scope-chip">{venueLabel} L2 · Single venue{aggregated ? " · Chart uses 4 venues" : ""}</span>
        </div>
        <span className={`zt-feed-badge is-${feedState.tone}`}>{live ? "Live" : feedState.label}{feedState.retrying && !live ? " (retrying)" : ""}</span>
      </header>
      <span className="sr-only" aria-live="polite">{stagedNote}</span>
      {!hasLevels ? (
        <div className="zt-dock-empty" role="status">
          <b>{emptyStatusTitle}</b>
          <p>{stream.health?.streams?.depth.reason ?? reason ?? (!live ? "Exchange WebSocket disconnected or feed unavailable." : "Depth has not been verified for the selected venue and instrument.")}</p>
          {!live && (
            <div className="mt-2 flex flex-col items-center gap-2">
              <span className="text-[10px] text-muted-foreground">
                {feedState.retrying ? "Automatically retrying connection." : "Live depth is withheld while disconnected."}
              </span>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new Event("zterminal:reconnect-feed"))}
                className="rounded-md border border-white/[0.12] bg-white/[0.04] px-3 py-1 text-[11px] font-medium text-foreground hover:border-[#b5a2e8]/45 hover:bg-white/[0.08]"
              >
                Reconnect {venueLabel}
              </button>
            </div>
          )}
        </div>
      ) : (
        <table>
          <caption className="sr-only">Live bid and ask levels for {symbol}</caption>
          <thead>
            <tr>
              <th>Side</th>
              <th>Price</th>
              <th>Size</th>
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {ladder.asks.map(level => (
              <tr
                key={`sell-${level.price}`}
                className="zt-ob-row is-ask"
                style={{ "--ob-depth": `${level.depthPct.toFixed(1)}%` } as CSSProperties}
              >
                <td>Ask</td>
                <td>
                  <button
                    type="button"
                    className="zt-ob-price-btn"
                    onClick={() => stagePrice(level.price, level.side)}
                    aria-label={`Stage ask price ${formatPrice(level.price)}`}
                  >
                    {formatPrice(level.price)}
                  </button>
                </td>
                <td>{level.size.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td>
                <td>{level.cumSize.toLocaleString("en-US", { maximumFractionDigits: 4 })}</td>
              </tr>
            ))}
            {ladder.spread != null && ladder.mid != null && (
              <tr className="zt-ob-spread">
                <td colSpan={4}>
                  <div>
                    <span>Spread {ladder.spread.toLocaleString("en-US", { maximumFractionDigits: digits })} ({ladder.spreadBps?.toFixed(2) ?? "—"} bps)</span>
                    <b>Mid {formatPrice(ladder.mid)}</b>
                  </div>
                </td>
              </tr>
            )}
            {ladder.bids.map(level => (
              <tr
                key={`buy-${level.price}`}
                className="zt-ob-row is-bid"
                style={{ "--ob-depth": `${level.depthPct.toFixed(1)}%` } as CSSProperties}
              >
                <td>Bid</td>
                <td>
                  <button
                    type="button"
                    className="zt-ob-price-btn"
                    onClick={() => stagePrice(level.price, level.side)}
                    aria-label={`Stage bid price ${formatPrice(level.price)}`}
                  >
                    {formatPrice(level.price)}
                  </button>
                </td>
                <td>{level.size.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td>
                <td>{level.cumSize.toLocaleString("en-US", { maximumFractionDigits: 4 })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <OrderFlowContext scopeKey={documentId} stream={stream} contract={contract} settings={settings} visible={context?.visible === true} configurable={preferencesReady && (contract.verified === true || provider === "mock")}
        onChange={next => { const id = useChartDocuments.getState().ensure(seed); useChartDocuments.getState().setOverlay(id, { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id: ORDER_FLOW_CONTEXT_ID, type: "order-flow-context", visible: true, zIndex: 0, settings: next }); }}
        onVisible={() => { if (context) useChartDocuments.getState().setOverlay(documentId, { ...context, visible: !context.visible }); }}
        onRemove={() => useChartDocuments.getState().removeOverlay(documentId, ORDER_FLOW_CONTEXT_ID)} />
      <footer>{contract.verified ? `${contract.exchange} · ${contract.product} · Tick ${contract.tickSize}` : `${venueLabel} · Unverified metadata`}{stagedNote ? ` · ${stagedNote}` : ""}</footer>
    </section>
  );
}
