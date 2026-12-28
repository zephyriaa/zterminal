import type { Coordinate, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, PrimitiveHoveredItem, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { BigTradesOverlaySettings } from "./contracts";
import { formatCompactUsd, type BigTradeCluster } from "./big-trades";
import { alignToTimeframe } from "@/lib/market/session";
import type { Timeframe } from "@/lib/market/types";

type ProjectedCluster = BigTradeCluster & { x: Coordinate; y: Coordinate; radius: number; color: string; opacity: number; showLabel: boolean };

class BigTradesRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly read: () => ProjectedCluster[]) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context }) => {
      for (const cluster of this.read()) {
        context.save();
        if (cluster.isBurst) {
          context.globalAlpha = 0.45;
          context.lineWidth = 1.5;
          context.strokeStyle = cluster.color;
          context.beginPath();
          context.arc(cluster.x, cluster.y, cluster.radius + 3.5, 0, Math.PI * 2);
          context.stroke();
        }
        context.globalAlpha = cluster.opacity;
        context.fillStyle = cluster.color;
        context.beginPath();
        context.arc(cluster.x, cluster.y, cluster.radius, 0, Math.PI * 2);
        context.fill();
        context.globalAlpha = 0.9;
        context.lineWidth = 1;
        context.strokeStyle = cluster.color;
        context.stroke();
        if (cluster.showLabel && cluster.radius >= 11 && typeof context.fillText === "function") {
          context.globalAlpha = 0.96;
          context.fillStyle = "#090a0e";
          context.font = `700 ${cluster.radius >= 17 ? 10 : 8}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText(formatCompactUsd(cluster.notional), cluster.x, cluster.y + 0.5);
        }
        context.restore();
      }
    });
  }
}

class BigTradesView implements IPrimitivePaneView {
  private readonly output: BigTradesRenderer;
  constructor(read: () => ProjectedCluster[]) { this.output = new BigTradesRenderer(read); }
  zOrder() { return "top" as const; }
  renderer() { return this.output; }
}

/**
 * A Lightweight Charts primitive rather than DOM bubbles. The primitive stores
 * only a capped visible set and performs projection when the chart requests it.
 */
export class BigTradesPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private clusters: BigTradeCluster[] = [];
  private projected: ProjectedCluster[] = [];
  private settings: BigTradesOverlaySettings | null = null;
  private timeframe: Timeframe = "1m";
  private hoveredId: string | null = null;
  private readonly view = new BigTradesView(() => this.projected);

  constructor(private readonly onHover?: (cluster: BigTradeCluster | null) => void) {}

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.projected = []; this.publishHover(null); }
  paneViews() { return [this.view]; }

  setClusters(clusters: readonly BigTradeCluster[], settings: BigTradesOverlaySettings | null, timeframe: Timeframe) {
    this.clusters = settings ? [...clusters].slice(-settings.maxVisible) : [];
    this.settings = settings;
    this.timeframe = timeframe;
    this.updateAllViews();
    if (!settings || (this.hoveredId && !this.projected.some(cluster => cluster.id === this.hoveredId))) this.publishHover(null);
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.settings) { this.projected = []; return; }
    const { chart, series } = this.attachedState;
    const scale = this.settings.bubbleScale;
    const max = Math.max(1, ...this.clusters.map(cluster => scale === "quantity" ? cluster.quantity : cluster.notional));
    const opacity = this.settings.opacity;
    this.projected = this.clusters.map(cluster => {
      const x = chart.timeScale().timeToCoordinate((alignToTimeframe(cluster.timestamp, this.timeframe) / 1000) as Time);
      const y = series.priceToCoordinate(cluster.price);
      if (x == null || y == null) return null;
      const amount = scale === "quantity" ? cluster.quantity : cluster.notional;
      return {
        ...cluster,
        x,
        y,
        radius: Math.max(5, Math.min(26, 5 + 21 * Math.sqrt(Math.max(0, amount) / max))),
        color: cluster.side === "buy" ? this.settings!.buyColor : this.settings!.sellColor,
        opacity,
        showLabel: this.settings!.showLabels !== false,
      };
    }).filter((cluster): cluster is ProjectedCluster => cluster !== null);
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const match = [...this.projected].reverse().find(cluster => (cluster.x - x) ** 2 + (cluster.y - y) ** 2 <= (cluster.radius + 3) ** 2);
    this.publishHover(match ?? null);
    return match ? { externalId: match.id, zOrder: "top", cursorStyle: "pointer", hitTestPriority: 2, itemType: "primitive" } : null;
  }

  private publishHover(cluster: BigTradeCluster | null) {
    const id = cluster?.id ?? null;
    if (id === this.hoveredId) return;
    this.hoveredId = id;
    this.onHover?.(cluster);
  }
}
