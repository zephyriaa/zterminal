import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { DepthEvent, Timeframe } from "@/lib/market/types";
import { alignToTimeframe } from "@/lib/market/session";
import { formatCompactUsd } from "./big-trades";

type HeatCell = { x: number; y: number; h: number; w: number; side: "buy" | "sell"; alpha: number };
type WallTag = { price: number; side: "buy" | "sell"; notional: number; y: number };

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
 * Projects observed L2 resting liquidity frames behind candles using p95
 * intensity normalization and highlights the largest active bid/ask walls.
 */
export class LiquidityHeatmapPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private frames: DepthEvent[] = [];
  private enabled = false;
  private timeframe: Timeframe = "1m";
  private cells: HeatCell[] = [];
  private walls: WallTag[] = [];
  private readonly view = new LiquidityHeatmapView(() => this.cells, () => this.walls);

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.cells = []; this.walls = []; }
  paneViews() { return [this.view]; }

  setFrames(frames: readonly DepthEvent[], enabled: boolean, timeframe: Timeframe) {
    this.frames = enabled ? [...frames] : [];
    this.enabled = enabled;
    this.timeframe = timeframe;
    this.updateAllViews();
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.enabled || !this.frames.length) {
      this.cells = [];
      this.walls = [];
      return;
    }
    const { chart, series } = this.attachedState;
    const allSizes: number[] = [];
    for (const f of this.frames) {
      for (const lv of f.levels) {
        if (Number.isFinite(lv.size) && lv.size > 0) allSizes.push(lv.size);
      }
    }
    if (!allSizes.length) {
      this.cells = [];
      this.walls = [];
      return;
    }
    allSizes.sort((a, b) => a - b);
    const p95 = Math.max(Number.EPSILON, allSizes[Math.floor((allSizes.length - 1) * 0.95)] ?? allSizes[allSizes.length - 1]);
    const barSpacing = Math.max(4, chart.timeScale().options().barSpacing ?? 8);
    const colWidth = Math.max(3, Math.min(24, barSpacing * 0.85));
    const cells: HeatCell[] = [];
    for (const frame of this.frames) {
      const aligned = (alignToTimeframe(frame.timestamp, this.timeframe) / 1000) as Time;
      const x = chart.timeScale().timeToCoordinate(aligned);
      if (x == null) continue;
      for (const lv of frame.levels) {
        if (!Number.isFinite(lv.price) || lv.price <= 0 || !Number.isFinite(lv.size) || lv.size <= 0) continue;
        const y = series.priceToCoordinate(lv.price);
        if (y == null) continue;
        const norm = Math.min(1, lv.size / p95);
        if (norm < 0.08) continue;
        cells.push({ x: x - colWidth / 2, y, h: 3, w: colWidth, side: lv.side, alpha: 0.08 + 0.42 * norm });
      }
    }
    this.cells = cells;

    const latest = this.frames[this.frames.length - 1];
    const walls: WallTag[] = [];
    let bestBid: { price: number; notional: number } | null = null;
    let bestAsk: { price: number; notional: number } | null = null;
    for (const lv of latest.levels) {
      const notional = lv.price * lv.size;
      if (!Number.isFinite(notional) || notional <= 0) continue;
      if (lv.side === "buy" && (!bestBid || notional > bestBid.notional)) bestBid = { price: lv.price, notional };
      if (lv.side === "sell" && (!bestAsk || notional > bestAsk.notional)) bestAsk = { price: lv.price, notional };
    }
    if (bestBid) {
      const y = series.priceToCoordinate(bestBid.price);
      if (y != null) walls.push({ price: bestBid.price, side: "buy", notional: bestBid.notional, y });
    }
    if (bestAsk) {
      const y = series.priceToCoordinate(bestAsk.price);
      if (y != null) walls.push({ price: bestAsk.price, side: "sell", notional: bestAsk.notional, y });
    }
    this.walls = walls;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    this.updateAllViews();
    this.view.renderer().draw(target);
  }
}
