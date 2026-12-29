import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { DepthEvent, Timeframe } from "@/lib/market/types";
import { alignToTimeframe } from "@/lib/market/session";
import { formatCompactUsd } from "./big-trades";

type HeatCell = { x: number; y: number; h: number; w: number; side: "buy" | "sell"; alpha: number };
type WallTag = { price: number; side: "buy" | "sell"; notional: number; y: number };
type CachedWall = { price: number; side: "buy" | "sell"; notional: number };
type PreparedFrame = { alignedSec: number; levels: DepthEvent["levels"] };

const HIST_BINS = 1024;
const HIST_MIN_LOG = Math.log(1e-8);
const HIST_MAX_LOG = Math.log(1e12);
const HIST_SPAN = HIST_MAX_LOG - HIST_MIN_LOG;
const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800,
};

/**
 * Estimates the 95th percentile resting depth size in O(N) using a fixed
 * 1024-bin log-scale histogram (~2.2% bin resolution across 1e-8..1e12) with
 * zero Array.prototype.sort() or temporary per-level arrays.
 */
export function estimateP95LogHistogram(frames: readonly DepthEvent[]): number {
  const bins = new Uint32Array(HIST_BINS);
  let total = 0;
  for (let i = 0; i < frames.length; i++) {
    const levels = frames[i].levels;
    for (let j = 0; j < levels.length; j++) {
      const size = levels[j].size;
      if (!Number.isFinite(size) || size <= 0) continue;
      const ratio = (Math.log(size) - HIST_MIN_LOG) / HIST_SPAN;
      const idx = ratio <= 0 ? 0 : ratio >= 1 ? HIST_BINS - 1 : Math.floor(ratio * (HIST_BINS - 1));
      bins[idx] += 1;
      total += 1;
    }
  }
  if (!total) return Number.EPSILON;
  const targetRank = Math.floor((total - 1) * 0.95);
  let cumulative = 0;
  for (let b = 0; b < HIST_BINS; b++) {
    cumulative += bins[b];
    if (cumulative > targetRank) {
      const centerRatio = (b + 0.5) / (HIST_BINS - 1);
      return Math.max(Number.EPSILON, Math.exp(HIST_MIN_LOG + centerRatio * HIST_SPAN));
    }
  }
  return Math.max(Number.EPSILON, Math.exp(HIST_MAX_LOG));
}

function lowerBoundSec(frames: readonly PreparedFrame[], targetSec: number): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (frames[mid].alignedSec < targetSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

class LiquidityHeatmapRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly readCells: () => HeatCell[],
    private readonly readWalls: () => WallTag[],
  ) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const cells = this.readCells();
      if (!cells.length) return;
      context.save();
      context.beginPath();
      context.rect(0, 0, mediaSize.width, mediaSize.height);
      context.clip();
      for (const cell of cells) {
        context.globalAlpha = cell.alpha;
        // Obsidian-emerald bids, obsidian-rose asks (matching OpenMarket contrast)
        context.fillStyle = cell.side === "buy" ? "#14b8a6" : "#f43f5e";
        context.fillRect(cell.x, cell.y - cell.h / 2, cell.w, cell.h);
      }
      if (typeof context.fillText === "function") {
        for (const wall of this.readWalls()) {
          const text = `${wall.side === "buy" ? "BID WALL" : "ASK WALL"} ${formatCompactUsd(wall.notional)}`;
          context.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          const w = context.measureText(text).width + 8;
          const x = Math.max(4, mediaSize.width - w - 6);
          const y = wall.y - 7;
          context.globalAlpha = 0.85;
          context.fillStyle = "rgba(9, 10, 16, 0.88)";
          context.fillRect(x, y, w, 14);
          context.strokeStyle = wall.side === "buy" ? "#14b8a6" : "#f43f5e";
          context.lineWidth = 0.75;
          context.strokeRect(x, y, w, 14);
          context.fillStyle = wall.side === "buy" ? "#5eead4" : "#fda4af";
          context.textAlign = "left";
          context.textBaseline = "middle";
          context.fillText(text, x + 4, wall.y + 0.5);
        }
      }
      context.restore();
    });
  }
}

class LiquidityHeatmapView implements IPrimitivePaneView {
  private readonly out: LiquidityHeatmapRenderer;
  constructor(readCells: () => HeatCell[], readWalls: () => WallTag[]) {
    this.out = new LiquidityHeatmapRenderer(readCells, readWalls);
  }
  zOrder() { return "bottom" as const; }
  renderer() { return this.out; }
}

/**
 * Projects observed L2 resting liquidity frames behind candles using cached
 * O(N) log-histogram p95 normalization and visible-range culling so repaints
 * stay O(1) when the viewport is unchanged.
 */
export class LiquidityHeatmapPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private prepared: PreparedFrame[] = [];
  private cachedP95 = Number.EPSILON;
  private cachedWalls: CachedWall[] = [];
  private enabled = false;
  private timeframe: Timeframe = "1m";
  private cells: HeatCell[] = [];
  private walls: WallTag[] = [];
  private dirty = true;
  private lastViewportKey = "";
  private readonly view = new LiquidityHeatmapView(() => this.cells, () => this.walls);

  attached(param: SeriesAttachedParameter<Time>) {
    this.attachedState = param;
    this.dirty = true;
    this.lastViewportKey = "";
  }

  detached() {
    this.attachedState = null;
    this.cells = [];
    this.walls = [];
    this.lastViewportKey = "";
    this.dirty = true;
  }

  paneViews() { return [this.view]; }

  setFrames(frames: readonly DepthEvent[], enabled: boolean, timeframe: Timeframe) {
    this.enabled = enabled;
    this.timeframe = timeframe;
    if (!enabled || !frames.length) {
      this.prepared = [];
      this.cachedP95 = Number.EPSILON;
      this.cachedWalls = [];
      this.cells = [];
      this.walls = [];
      this.dirty = false;
      this.lastViewportKey = "";
      this.attachedState?.requestUpdate();
      return;
    }

    const prepared = frames.map(frame => ({
      alignedSec: alignToTimeframe(frame.timestamp, timeframe) / 1000,
      levels: frame.levels,
    }));
    // Keep binary search valid even if caller hands an unsorted frame snapshot.
    for (let i = 1; i < prepared.length; i++) {
      if (prepared[i].alignedSec < prepared[i - 1].alignedSec) {
        prepared.sort((a, b) => a.alignedSec - b.alignedSec);
        break;
      }
    }

    this.prepared = prepared;
    this.cachedP95 = estimateP95LogHistogram(frames);

    const latest = frames[frames.length - 1];
    let bestBid: CachedWall | null = null;
    let bestAsk: CachedWall | null = null;
    for (const lv of latest.levels) {
      const notional = lv.price * lv.size;
      if (!Number.isFinite(notional) || notional <= 0) continue;
      if (lv.side === "buy" && (!bestBid || notional > bestBid.notional)) {
        bestBid = { price: lv.price, side: "buy", notional };
      }
      if (lv.side === "sell" && (!bestAsk || notional > bestAsk.notional)) {
        bestAsk = { price: lv.price, side: "sell", notional };
      }
    }
    this.cachedWalls = [bestBid, bestAsk].filter((w): w is CachedWall => w !== null);
    this.dirty = true;
    this.lastViewportKey = "";
    this.attachedState?.requestUpdate();
  }

  private readViewport(): { key: string; fromSec: number | null; toSec: number | null; barSpacing: number } {
    const { chart, series } = this.attachedState!;
    const timeScale = chart.timeScale();
    const barSpacing = Math.max(4, timeScale.options().barSpacing ?? 8);
    const paneHeight = typeof chart.panes === "function" ? (chart.panes()[0]?.getHeight?.() ?? 0) : 0;
    const visible = typeof timeScale.getVisibleRange === "function" ? timeScale.getVisibleRange() : null;
    const fromSec = visible && typeof visible.from === "number" ? visible.from : null;
    const toSec = visible && typeof visible.to === "number" ? visible.to : null;
    // Sample top/bottom Y prices so price-scale pans, zooms, log/invert flips invalidate cached Y coordinates.
    const topPrice = typeof series.coordinateToPrice === "function" ? series.coordinateToPrice(0) : null;
    const bottomPrice = typeof series.coordinateToPrice === "function" && paneHeight > 0 ? series.coordinateToPrice(paneHeight) : null;
    const fmt = (v: number | null) => (v != null && Number.isFinite(v) ? v.toPrecision(8) : "na");
    return {
      key: `${fromSec ?? "na"}:${toSec ?? "na"}:${barSpacing.toFixed(2)}:${paneHeight}:${fmt(topPrice)}:${fmt(bottomPrice)}`,
      fromSec,
      toSec,
      barSpacing,
    };
  }

  updateAllViews() {
    if (!this.attachedState || !this.enabled || !this.prepared.length) {
      this.cells = [];
      this.walls = [];
      this.dirty = false;
      this.lastViewportKey = "";
      return;
    }

    const viewport = this.readViewport();
    if (!this.dirty && viewport.key === this.lastViewportKey) return;

    const { chart, series } = this.attachedState;
    const tfSec = TIMEFRAME_SECONDS[this.timeframe] ?? 60;
    const startIdx = viewport.fromSec != null ? lowerBoundSec(this.prepared, viewport.fromSec - tfSec) : 0;
    const endIdx = viewport.toSec != null ? lowerBoundSec(this.prepared, viewport.toSec + tfSec) : this.prepared.length;
    const colWidth = Math.max(3, Math.min(24, viewport.barSpacing * 0.85));
    const p95 = this.cachedP95;
    const timeScale = chart.timeScale();

    const cells: HeatCell[] = [];
    for (let i = startIdx; i < endIdx && i < this.prepared.length; i++) {
      const frame = this.prepared[i];
      const x = timeScale.timeToCoordinate(frame.alignedSec as Time);
      if (x == null) continue;
      for (let j = 0; j < frame.levels.length; j++) {
        const lv = frame.levels[j];
        if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.size) || lv.size <= 0) continue;
        const y = series.priceToCoordinate(lv.price);
        if (y == null) continue;
        const norm = Math.min(1, lv.size / p95);
        if (norm < 0.08) continue;
        cells.push({ x: x - colWidth / 2, y, h: 3, w: colWidth, side: lv.side, alpha: 0.08 + 0.42 * norm });
      }
    }
    this.cells = cells;

    const walls: WallTag[] = [];
    for (const wall of this.cachedWalls) {
      const y = series.priceToCoordinate(wall.price);
      if (y != null) walls.push({ ...wall, y });
    }
    this.walls = walls;
    this.dirty = false;
    this.lastViewportKey = viewport.key;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    if (this.dirty || (this.attachedState && this.enabled && this.prepared.length && this.readViewport().key !== this.lastViewportKey)) {
      this.updateAllViews();
    }
    this.view.renderer().draw(target);
  }
}
