export type CanonicalFeedCode =
  | "LIVE"
  | "RECONNECTING"
  | "DISCONNECTED"
  | "DEGRADED"
  | "UNAVAILABLE"
  | "STALE"
  | "SIMULATED"
  | "ARCHIVED";

export interface FeedStateDescriptor {
  code: CanonicalFeedCode;
  label: string;
  retrying: boolean;
  historicalNote: string | null;
  tone: "pos" | "warn" | "neg" | "muted" | "research";
}

export interface FeedStateInput {
  state?: string | null;
  dataStatus?: string | null;
  hasHistoricalBars?: boolean;
  isArchived?: boolean;
  reason?: string | null;
}

/**
 * Single consistent feed-state vocabulary shared across Chart, Order Book,
 * and Feed Inspector so panels never contradict one another.
 */
export function describeFeedState(input: FeedStateInput): FeedStateDescriptor {
  if (input.isArchived) {
    return {
      code: "ARCHIVED",
      label: "Archived",
      retrying: false,
      historicalNote: "Immutable archived dataset",
      tone: "research",
    };
  }
  const status = (input.dataStatus ?? "").toUpperCase();
  const state = (input.state ?? "").toLowerCase();
  const hasHist = Boolean(input.hasHistoricalBars);
  const historicalNote = hasHist ? "Historical bars remain available" : null;

  if (status === "SIMULATED") {
    return { code: "SIMULATED", label: "Simulated", retrying: false, historicalNote: null, tone: "research" };
  }
  if (status === "LIVE" && (state === "connected" || state === "live")) {
    return { code: "LIVE", label: "Live", retrying: false, historicalNote: null, tone: "pos" };
  }
  if (state === "reconnecting" || state === "connecting") {
    return {
      code: "RECONNECTING",
      label: state === "connecting" ? "Connecting…" : "Reconnecting…",
      retrying: true,
      historicalNote,
      tone: "warn",
    };
  }
  if (status === "STALE" || state === "stale") {
    return { code: "STALE", label: "Stale", retrying: true, historicalNote, tone: "warn" };
  }
  if (status === "DEGRADED" || state === "degraded") {
    return { code: "DEGRADED", label: "Degraded", retrying: true, historicalNote, tone: "warn" };
  }
  if (status === "UNAVAILABLE" || state === "unavailable") {
    return { code: "UNAVAILABLE", label: "Unavailable", retrying: false, historicalNote, tone: "neg" };
  }
  return { code: "DISCONNECTED", label: "Disconnected", retrying: false, historicalNote, tone: "muted" };
}

/** Maps a live transport failure state to a depth-stream state (never "SYNCING"). */
export function depthStateForTransport(
  transportState: string,
  previousDepthState?: string,
): "LIVE" | "STALE" | "SYNCING" | "RESYNCING" | "DISCONNECTED" | "UNAVAILABLE" | "GAP_DETECTED" {
  if (previousDepthState === "LIVE" && transportState === "connected") return "LIVE";
  if (previousDepthState === "GAP_DETECTED") return "GAP_DETECTED";
  if (transportState === "degraded") return "UNAVAILABLE";
  if (transportState === "disconnected") return "DISCONNECTED";
  if (transportState === "reconnecting") return "RESYNCING";
  if (previousDepthState === "STALE") return "STALE";
  return "SYNCING";
}

export type ChannelStatusCode =
  | "LIVE"
  | "HISTORICAL"
  | "SYNCING"
  | "DEGRADED"
  | "STALE"
  | "OFF"
  | "UNAVAILABLE"
  | "DISCONNECTED";

export interface ChannelStatusItem {
  code: ChannelStatusCode;
  label: string;
  venue: string;
  detail: string;
  tone: "pos" | "warn" | "neg" | "muted" | "research";
}

export interface ChannelFeedStatuses {
  candles: ChannelStatusItem;
  trades: ChannelStatusItem;
  depth: ChannelStatusItem;
  connectorError: string | null;
}

export function describeChannelStatuses(input: {
  candles: {
    status?: string | null;
    venueScope: string;
    barCount?: number;
    reason?: string | null;
    isArchived?: boolean;
  };
  trades: {
    status?: string | null;
    streamState?: string | null;
    venue: string;
    granularity?: string | null;
    tradeCount?: number;
    reason?: string | null;
  };
  depth: {
    status?: string | null;
    venue: string;
    enabled: boolean;
    reason?: string | null;
  };
  connectorError?: string | null;
}): ChannelFeedStatuses {
  const cStatus = (input.candles.status ?? "").toUpperCase();
  const candles: ChannelStatusItem = input.candles.isArchived
    ? {
        code: "HISTORICAL",
        label: "Archived",
        venue: input.candles.venueScope,
        detail: `${(input.candles.barCount ?? 0).toLocaleString()} immutable bars`,
        tone: "research",
      }
    : cStatus === "LIVE"
      ? {
          code: "LIVE",
          label: "Live",
          venue: input.candles.venueScope,
          detail: input.candles.barCount ? `${input.candles.barCount.toLocaleString()} bars · live tail` : "Live OHLCV",
          tone: "pos",
        }
      : cStatus === "STALE"
        ? {
            code: "STALE",
            label: "Stale",
            venue: input.candles.venueScope,
            detail: input.candles.reason ?? "Cached historical bars; live update stale",
            tone: "warn",
          }
        : cStatus === "HISTORICAL" || (input.candles.barCount ?? 0) > 0
          ? {
              code: "HISTORICAL",
              label: "Historical",
              venue: input.candles.venueScope,
              detail: `${(input.candles.barCount ?? 0).toLocaleString()} bars loaded`,
              tone: "research",
            }
          : cStatus === "UNAVAILABLE"
            ? {
                code: "UNAVAILABLE",
                label: "Unavailable",
                venue: input.candles.venueScope,
                detail: input.candles.reason ?? "Candle history unavailable",
                tone: "neg",
              }
            : {
                code: "SYNCING",
                label: "Syncing",
                venue: input.candles.venueScope,
                detail: "Loading candle history",
                tone: "warn",
              };

  const tStatus = (input.trades.status ?? "").toUpperCase();
  const tState = (input.trades.streamState ?? "").toLowerCase();
  const granSuffix = input.trades.granularity ? ` · ${input.trades.granularity}` : "";
  const trades: ChannelStatusItem =
    tStatus === "LIVE" && (tState === "connected" || tState === "live" || tState === "")
      ? {
          code: "LIVE",
          label: "Live",
          venue: input.trades.venue,
          detail: `${input.trades.tradeCount ? `${input.trades.tradeCount.toLocaleString()} buffered` : "Streaming"}${granSuffix}`,
          tone: "pos",
        }
      : tState === "connecting" || tState === "reconnecting"
        ? {
            code: "SYNCING",
            label: tState === "connecting" ? "Connecting" : "Reconnecting",
            venue: input.trades.venue,
            detail: input.trades.reason ?? "Retrying live trade stream",
            tone: "warn",
          }
        : tStatus === "STALE" || tState === "stale"
          ? {
              code: "STALE",
              label: "Stale",
              venue: input.trades.venue,
              detail: input.trades.reason ?? "Live trades stale; not presented as live",
              tone: "warn",
            }
          : tStatus === "DEGRADED" || tState === "degraded"
            ? {
                code: "DEGRADED",
                label: "Degraded",
                venue: input.trades.venue,
                detail: input.trades.reason ?? "Trade feed degraded",
                tone: "warn",
              }
            : tStatus === "UNAVAILABLE" || tState === "unavailable"
              ? {
                  code: "UNAVAILABLE",
                  label: "Unavailable",
                  venue: input.trades.venue,
                  detail: input.trades.reason ?? "Live trades unavailable",
                  tone: "neg",
                }
              : {
                  code: "DISCONNECTED",
                  label: "Disconnected",
                  venue: input.trades.venue,
                  detail: input.trades.reason ?? "Live trades disconnected",
                  tone: "muted",
                };

  const dStatus = (input.depth.status ?? "").toUpperCase();
  const depth: ChannelStatusItem = !input.depth.enabled
    ? {
        code: "OFF",
        label: "Off",
        venue: input.depth.venue,
        detail: "Not subscribed on this view",
        tone: "muted",
      }
    : dStatus === "LIVE"
      ? {
          code: "LIVE",
          label: "Live",
          venue: input.depth.venue,
          detail: "Synchronized L2 book",
          tone: "pos",
        }
      : dStatus === "SYNCING" || dStatus === "RESYNCING"
        ? {
            code: "SYNCING",
            label: dStatus === "RESYNCING" ? "Resyncing" : "Syncing",
            venue: input.depth.venue,
            detail: input.depth.reason ?? "Building L2 snapshot",
            tone: "warn",
          }
        : dStatus === "STALE"
          ? {
              code: "STALE",
              label: "Stale",
              venue: input.depth.venue,
              detail: input.depth.reason ?? "Depth snapshot is stale",
              tone: "warn",
            }
          : dStatus === "DEGRADED" || dStatus === "GAP_DETECTED"
            ? {
                code: "DEGRADED",
                label: "Degraded",
                venue: input.depth.venue,
                detail: input.depth.reason ?? "Book gap or degraded depth stream",
                tone: "warn",
              }
            : dStatus === "DISCONNECTED"
              ? {
                  code: "DISCONNECTED",
                  label: "Disconnected",
                  venue: input.depth.venue,
                  detail: input.depth.reason ?? "Depth disconnected",
                  tone: "muted",
                }
              : {
                  code: "UNAVAILABLE",
                  label: "Unavailable",
                  venue: input.depth.venue,
                  detail: input.depth.reason ?? "Depth unavailable",
                  tone: "neg",
                };

  return {
    candles,
    trades,
    depth,
    connectorError: input.connectorError?.trim() ? input.connectorError.trim() : null,
  };
}
