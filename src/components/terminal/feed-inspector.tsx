"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { describeFeedState } from "@/lib/market/feed-state";
import type { FeedHealth, ProviderId } from "@/lib/market/types";
import { cn } from "@/lib/utils";

export function FeedInspector({ transport, provider, effectiveProvider, gatewayProvider, dataStatus, health, reason, hasHistoricalBars }: { transport?: "direct" | "gateway"; provider?: ProviderId; effectiveProvider?: ProviderId; gatewayProvider?: ProviderId; dataStatus: string; health: FeedHealth | null; reason?: string; hasHistoricalBars?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const feed = describeFeedState({ state: health?.state, dataStatus, hasHistoricalBars, reason: reason ?? health?.reason });
  const granularities = provider === "binance" || provider === "okx" ? "Aggregate public trades" : provider === "gateio" ? "Public trades" : provider === "bybit" ? "Individual public trades" : provider === "hyperliquid" ? "Public trades" : "Unavailable";
  const lastUpdate = health?.lastMessageAt ?? health?.updatedAt;
  return <div className="zt-feed-inspector absolute bottom-2 left-2 z-40 max-w-72 rounded-[5px] border hairline bg-panel/92 px-2 py-1 font-mono text-[9px] shadow-sm backdrop-blur" aria-label="Feed inspector">
    <button type="button" className="flex min-h-6 w-full items-center justify-between gap-2.5" aria-expanded={expanded} aria-label={expanded ? "Minimize feed details" : "Expand feed details"} onClick={() => setExpanded(value => !value)}><span className="text-muted-foreground">{provider ?? "FEED"}</span><span className={cn(feed.tone === "pos" ? "text-pos" : feed.tone === "neg" ? "text-neg" : "text-warn")}>{feed.label}</span>{expanded ? <ChevronDown size={12} /> : <ChevronUp size={12} />}</button>
    <div hidden={!expanded} className={cn("mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-muted-foreground", !expanded && "hidden")}><span>Selected</span><span className="text-right text-foreground">{provider ?? "unavailable"}</span><span>Effective</span><span className="text-right text-foreground">{effectiveProvider ?? "unavailable"}</span><span>Transport</span><span className="text-right text-foreground">{transport === "direct" ? "Direct exchange" : gatewayProvider ? `${gatewayProvider} gateway` : "Gateway unavailable"}</span><span>State</span><span className="text-right text-foreground">{feed.label}{feed.retrying ? " (retrying)" : ""}</span>{feed.historicalNote && <><span>History</span><span className="text-right text-foreground">{feed.historicalNote}</span></>}<span>Latency</span><span className="text-right text-foreground">{health?.latencyMs == null ? "—" : `${Math.round(health.latencyMs)} ms`}</span><span>Last update</span><span className="text-right text-foreground">{lastUpdate ? new Date(lastUpdate).toLocaleTimeString() : "—"}</span><span>Trades</span><span className="text-right text-foreground">{granularities}</span>{reason || health?.reason ? <><span>Reason</span><span className="text-right text-warn">{reason ?? health?.reason}</span></> : null}</div>
    {expanded && transport === "direct" && <button type="button" className="mt-2 flex min-h-7 items-center gap-1 text-foreground" onClick={() => window.dispatchEvent(new Event("zterminal:reconnect-feed"))}><RefreshCw size={12} />Reconnect feed</button>}
  </div>;
}
