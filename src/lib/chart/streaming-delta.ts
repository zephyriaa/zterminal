import type { Bar } from "@/lib/market/types";

export interface SeriesRenderMeta {
  key: string;
  length: number;
  firstT: number;
  lastT: number;
  lastBarSignature: string;
}

export type SeriesDeltaKind = "reset" | "noop" | "update" | "append";

export function barSignature(bar: Bar): string {
  return `${bar.o}:${bar.h}:${bar.l}:${bar.c}:${bar.v}`;
}

export function buildSeriesRenderMeta(key: string, bars: readonly Bar[]): SeriesRenderMeta | null {
  if (!bars.length) return null;
  const last = bars[bars.length - 1];
  return {
    key,
    length: bars.length,
    firstT: bars[0].t,
    lastT: last.t,
    lastBarSignature: barSignature(last),
  };
}

/**
 * Classifies how the rendered bar array changed since the previous chart upload so
 * live ticks can use lightweight `series.update()` instead of full `setData()`.
 */
export function classifySeriesDelta(
  prev: SeriesRenderMeta | null,
  nextBars: readonly Bar[],
  key: string,
): SeriesDeltaKind {
  if (!prev || prev.key !== key || nextBars.length === 0) {
    return "reset";
  }

  const nextFirstT = nextBars[0].t;
  const nextLast = nextBars[nextBars.length - 1];

  if (nextBars.length === prev.length) {
    if (nextFirstT !== prev.firstT || nextLast.t !== prev.lastT) {
      return "reset";
    }
    return barSignature(nextLast) === prev.lastBarSignature ? "noop" : "update";
  }

  if (
    nextBars.length === prev.length + 1 &&
    nextFirstT === prev.firstT &&
    nextBars[nextBars.length - 2].t === prev.lastT &&
    nextLast.t > prev.lastT
  ) {
    return "append";
  }

  return "reset";
}

/**
 * Returns incremental bar-prefix slices needed to bring a newly populated
 * indicator series up to date if live `"update"` / `"append"` ticks arrived
 * while an async reset (`evaluateIndicatorsAsync`) was in flight.
 */
export function getPendingIndicatorCatchupSlices(
  resetBars: readonly Bar[],
  latestBars: readonly Bar[],
): Bar[][] {
  if (latestBars === resetBars || latestBars.length < resetBars.length || resetBars.length === 0) {
    return [];
  }
  const slices: Bar[][] = [];
  for (let len = resetBars.length; len <= latestBars.length; len++) {
    slices.push(latestBars.slice(0, len) as Bar[]);
  }
  return slices;
}
