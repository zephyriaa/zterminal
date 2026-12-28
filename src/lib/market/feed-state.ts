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
  if (status === "LIVE" && state === "connected") {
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
