import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { LiquidationEvent, Timeframe } from "@/lib/market/types";
import { alignToTimeframe } from "@/lib/market/session";
import { formatCompactUsd } from "./big-trades";
import type { LiquidationsOverlaySettings } from "./contracts";

type ProjectedLiq = { x: number; y: number; side: "buy" | "sell"; notional: number; color: string };

class LiquidationsRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly read: () => ProjectedLiq[]) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const items = this.read();
      if (!items.length) return;
      context.save();
      context.beginPath();
      context.rect(0, 0, mediaSize.width, mediaSize.height);
      context.clip();
      for (const item of items) {
        const r = Math.max(4, Math.min(10, 4 + Math.log10(Math.max(10_000, item.notional)) - 3));
        context.save();
        context.fillStyle = item.color;
        context.strokeStyle = "#090a0e";
        context.lineWidth = 1;
        context.globalAlpha = 0.92;
        context.beginPath();
        context.moveTo(item.x, item.y - r);
        context.lineTo(item.x + r, item.y);
        context.lineTo(item.x, item.y + r);
        context.lineTo(item.x - r, item.y);
        context.closePath();
        context.fill();
        context.stroke();
        if (typeof context.fillText === "function" && item.notional >= 50_000) {
          context.font = "700 8px ui-monospace, SFMono-Regular, Menlo, monospace";
          context.textAlign = "center";
          context.textBaseline = item.side === "buy" ? "bottom" : "top";
          context.fillStyle = item.color;
          context.fillText(`LIQ ${formatCompactUsd(item.notional)}`, item.x, item.side === "buy" ? item.y - r - 2 : item.y + r + 2);
        }
        context.restore();
      }
      context.restore();
    });
  }
}

class LiquidationsView implements IPrimitivePaneView {
  private readonly out: LiquidationsRenderer;
  constructor(read: () => ProjectedLiq[]) { this.out = new LiquidationsRenderer(read); }
  zOrder() { return "top" as const; }
  renderer() { return this.out; }
}

/** Projects live exchange-declared long/short liquidations onto the chart. */
export class LiquidationsPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private events: LiquidationEvent[] = [];
  private settings: LiquidationsOverlaySettings | null = null;
  private timeframe: Timeframe = "1m";
  private projected: ProjectedLiq[] = [];
  private readonly view = new LiquidationsView(() => this.projected);

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.projected = []; }
  paneViews() { return [this.view]; }

  setLiquidations(events: readonly LiquidationEvent[], settings: LiquidationsOverlaySettings | null, timeframe: Timeframe) {
    this.events = settings ? [...events].slice(-200) : [];
    this.settings = settings;
    this.timeframe = timeframe;
    this.updateAllViews();
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.settings || !this.events.length) { this.projected = []; return; }
    const { chart, series } = this.attachedState;
    const min = this.settings.minimumNotional;
    const out: ProjectedLiq[] = [];
    for (const ev of this.events) {
      const price = ev.averagePrice ?? ev.lastFilledPrice ?? 0;
      const qty = ev.filledQuantity ?? ev.quantity;
      const notional = price * qty;
      if (!Number.isFinite(notional) || notional < min || price <= 0) continue;
      const x = chart.timeScale().timeToCoordinate((alignToTimeframe(ev.timestamp, this.timeframe) / 1000) as Time);
      const y = series.priceToCoordinate(price);
      if (x == null || y == null) continue;
      out.push({ x, y, side: ev.side, notional, color: ev.side === "buy" ? "#34d399" : "#fb7185" });
    }
    this.projected = out;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    this.updateAllViews();
    this.view.renderer().draw(target);
  }
}
