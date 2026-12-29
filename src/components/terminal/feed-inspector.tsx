"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { describeChannelStatuses, describeFeedState } from "@/lib/market/feed-state";
import type { FeedHealth, ProviderId } from "@/lib/market/types";
import { cn } from "@/lib/utils";

function toneClass(tone: "pos" | "warn" | "neg" | "muted" | "research") {
  if (tone === "pos") return "text-pos";
  if (tone === "neg") return "text-neg";
  if (tone === "research") return "text-[#9ac7e5]";
  if (tone === "muted") return "text-muted-foreground";
  return "text-warn";
}

export function FeedInspector({
  transport,
  provider,
  effectiveProvider,
  gatewayProvider,
  streamState,
  dataStatus,
  tradeStatus,
  depthStatus,
  depthEnabled = false,
  candlesStatus,
  candlesVenueScope,
  barCount,
  tradeCount,
  health,
  reason,
  hasHistoricalBars,
}: {
  transport?: "direct" | "gateway";
  provider?: ProviderId;
  effectiveProvider?: ProviderId;
  gatewayProvider?: ProviderId;
  streamState?: string;
  dataStatus: string;
  tradeStatus?: string;
  depthStatus?: string;
  depthEnabled?: boolean;
  candlesStatus?: string;
  candlesVenueScope?: string;
  barCount?: number;
  tradeCount?: number;
  health: FeedHealth | null;
  reason?: string;
  hasHistoricalBars?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const effectiveStreamState = streamState ?? health?.state;
  const feed = describeFeedState({
    state: effectiveStreamState,
    dataStatus,
    hasHistoricalBars,
    reason: reason ?? health?.reason,
  });
  const venueName = provider === "gateio"
    ? "Gate.io"
    : provider === "binance"
      ? "Binance"
      : provider === "bybit"
        ? "Bybit"
        : provider === "okx"
          ? "OKX"
          : provider === "hyperliquid"
            ? "Hyperliquid"
            : provider ?? "Unavailable";
  const granularity =
    provider === "binance" || provider === "okx"
      ? "Aggregate public trades"
      : provider === "gateio"
        ? "Individual public trades"
        : provider === "bybit"
          ? "Individual public trades"
          : provider === "hyperliquid"
            ? "Public trades"
            : "Unavailable";
  const channels = describeChannelStatuses({
    candles: {
      status: candlesStatus ?? (hasHistoricalBars ? "HISTORICAL" : undefined),
      venueScope: candlesVenueScope ?? venueName,
      barCount,
    },
    trades: {
      status: tradeStatus ?? dataStatus,
      streamState: effectiveStreamState,
      venue: venueName,
      granularity,
      tradeCount,
      reason: reason ?? health?.reason,
    },
    depth: {
      status: depthStatus,
      venue: venueName,
      enabled: depthEnabled,
      reason: health?.streams?.depth.reason ?? health?.reason,
    },
    connectorError:
      dataStatus === "UNAVAILABLE" || dataStatus === "DEGRADED" || dataStatus === "DISCONNECTED"
        ? (reason ?? health?.reason ?? null)
        : null,
  });
  const lastUpdate = health?.lastMessageAt ?? health?.updatedAt;

  return (
    <div
      className="zt-feed-inspector absolute bottom-2 left-2 z-40 max-w-80 rounded-[5px] border hairline bg-panel/94 px-2 py-1 font-mono text-[9px] shadow-sm backdrop-blur"
      aria-label="Feed inspector"
      data-testid="feed-inspector"
    >
      <button
        type="button"
        className="flex min-h-6 w-full items-center justify-between gap-2.5"
        aria-expanded={expanded}
        aria-label={expanded ? "Minimize feed details" : "Expand feed details"}
        onClick={() => setExpanded(value => !value)}
      >
        <span className="text-muted-foreground">{channels.candles.venue === venueName ? venueName : `${venueName} flow`}</span>
        <span className="flex items-center gap-1.5">
          <span className={toneClass(channels.candles.tone)} title="Candles status">C:{channels.candles.label}</span>
          <span className="text-muted-foreground/60">·</span>
          <span className={toneClass(channels.trades.tone)} title="Live trades status">T:{channels.trades.label}</span>
          <span className="text-muted-foreground/60">·</span>
          <span className={toneClass(channels.depth.tone)} title="L2 depth status">D:{channels.depth.label}</span>
        </span>
        {expanded ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
      </button>
      <div hidden={!expanded} className={cn("mt-1.5 space-y-1.5 border-t border-white/[0.08] pt-1.5 text-muted-foreground", !expanded && "hidden")}>
        <div className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5">
          <span>Candles</span>
          <span className={cn("text-right", toneClass(channels.candles.tone))}>
            {channels.candles.label} · {channels.candles.venue}
          </span>
          <span>Trades</span>
          <span className={cn("text-right", toneClass(channels.trades.tone))}>
            {channels.trades.label} · {channels.trades.venue} ({granularity})
          </span>
          <span>Depth (L2)</span>
          <span className={cn("text-right", toneClass(channels.depth.tone))}>
            {channels.depth.label} · {channels.depth.detail}
          </span>
          <span>Transport</span>
          <span className="text-right text-foreground">
            {transport === "direct" ? "Direct exchange WS" : gatewayProvider ? `${gatewayProvider} gateway` : "Gateway unavailable"}
          </span>
          <span>Effective</span>
          <span className="text-right text-foreground">{effectiveProvider ?? "unavailable"}</span>
          <span>Overall</span>
          <span className="text-right text-foreground">{feed.label}{feed.retrying ? " (retrying)" : ""}</span>
          <span>Latency</span>
          <span className="text-right text-foreground">{health?.latencyMs == null ? "—" : `${Math.round(health.latencyMs)} ms`}</span>
          <span>Last update</span>
          <span className="text-right text-foreground">{lastUpdate ? new Date(lastUpdate).toLocaleTimeString() : "—"}</span>
          {feed.historicalNote && (
            <>
              <span>History</span>
              <span className="text-right text-foreground">{feed.historicalNote}</span>
            </>
          )}
          {channels.connectorError && (
            <>
              <span>Connector</span>
              <span className="text-right text-warn">{channels.connectorError}</span>
            </>
          )}
        </div>
        {transport === "direct" && (
          <button
            type="button"
            className="flex min-h-6 w-full items-center justify-center gap-1 rounded border border-white/[0.12] bg-white/[0.04] px-2 py-0.5 text-foreground hover:bg-white/[0.08]"
            onClick={() => window.dispatchEvent(new Event("zterminal:reconnect-feed"))}
          >
            <RefreshCw size={11} />
            Reconnect live stream
          </button>
        )}
      </div>
    </div>
  );
}
