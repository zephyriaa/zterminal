import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, PrimitiveHoveredItem, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { OptionFlowPrint } from "@/lib/desktop/runtime";
import type { Timeframe } from "@/lib/market/types";
import { alignToTimeframe } from "@/lib/market/session";
import { formatCompactUsd } from "./big-trades";
import type { OptionsFlowOverlaySettings } from "./contracts";

type ProjectedOption = OptionFlowPrint & { x: number; y: number; w: number; h: number; label: string; color: string };

class OptionsFlowRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly read: () => ProjectedOption[]) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const items = this.read();
      if (!items.length) return;
      context.save();
      context.beginPath();
      context.rect(0, 0, mediaSize.width, mediaSize.height);
      context.clip();
      for (const item of items) {
        context.save();
        context.font = "700 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        const bx = Math.round(item.x - item.w / 2);
        const by = Math.round(item.y - item.h / 2);
        context.fillStyle = "rgba(9, 10, 16, 0.92)";
        context.strokeStyle = item.color;
        context.lineWidth = item.isBlock ? 1.5 : 1;
        context.fillRect(bx, by, item.w, item.h);
        context.strokeRect(bx, by, item.w, item.h);
        if (typeof context.fillText === "function") {
          context.fillStyle = item.color;
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText(item.label, item.x, item.y + 0.5);
        }
        context.restore();
      }
      context.restore();
    });
  }
}

class OptionsFlowView implements IPrimitivePaneView {
  private readonly out: OptionsFlowRenderer;
  constructor(read: () => ProjectedOption[]) { this.out = new OptionsFlowRenderer(read); }
  zOrder() { return "top" as const; }
  renderer() { return this.out; }
}

function fmtStrike(s: number): string {
  if (s >= 1000) return `${(s / 1000).toFixed(s % 1000 === 0 ? 0 : 1)}K`;
  return String(s);
}

/** Projects large Deribit option blocks/sweeps onto BTC/ETH charts with hover inspection. */
export class OptionsFlowPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private prints: OptionFlowPrint[] = [];
  private settings: OptionsFlowOverlaySettings | null = null;
  private timeframe: Timeframe = "1m";
  private projected: ProjectedOption[] = [];
  private hoveredId: string | null = null;
  private readonly view = new OptionsFlowView(() => this.projected);

  constructor(private readonly onHover?: (print: OptionFlowPrint | null) => void) {}

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.projected = []; this.publishHover(null); }
  paneViews() { return [this.view]; }

  setPrints(prints: readonly OptionFlowPrint[], settings: OptionsFlowOverlaySettings | null, timeframe: Timeframe) {
    this.prints = settings ? [...prints].slice(-40) : [];
    this.settings = settings;
    this.timeframe = timeframe;
    this.updateAllViews();
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.settings || !this.prints.length) {
      this.projected = [];
      return;
    }
    const { chart, series } = this.attachedState;
    const minPrem = this.settings.minimumPremiumUsd;
    const filtered = this.prints.filter(p => p.premiumUsd >= minPrem && (!this.settings!.blocksOnly || p.isBlock)).slice(-20);
    const out: ProjectedOption[] = [];
    for (let i = 0; i < filtered.length; i++) {
      const p = filtered[i];
      const x = chart.timeScale().timeToCoordinate((alignToTimeframe(p.tsMs, this.timeframe) / 1000) as Time);
      const yBase = series.priceToCoordinate(p.indexPrice);
      if (x == null || yBase == null) continue;
      const tag = p.isBlock ? " BLK" : p.isSweep ? " SWP" : "";
      const label = `${fmtStrike(p.strike)}${p.optionType === "call" ? "C" : "P"} ${formatCompactUsd(p.premiumUsd)}${tag}`;
      const w = Math.max(58, label.length * 5.8 + 10);
      const h = 15;
      const yOffset = (p.optionType === "call" ? -18 : 18) * ((i % 2) + 1);
      const color = p.sentiment === "bullish" ? "#34d399" : "#fb7185";
      out.push({ ...p, x, y: yBase + yOffset, w, h, label, color });
    }
    this.projected = out;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const match = [...this.projected].reverse().find(p => Math.abs(x - p.x) <= p.w / 2 && Math.abs(y - p.y) <= p.h / 2);
    this.publishHover(match ?? null);
    return match ? { externalId: match.id, zOrder: "top", cursorStyle: "pointer", hitTestPriority: 3, itemType: "primitive" } : null;
  }

  private publishHover(print: OptionFlowPrint | null) {
    const id = print?.id ?? null;
    if (id === this.hoveredId) return;
    this.hoveredId = id;
    this.onHover?.(print);
  }
}
