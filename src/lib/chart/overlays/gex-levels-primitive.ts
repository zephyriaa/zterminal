import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { GexProfile } from "@/lib/gex/types";
import type { GexWallsOverlaySettings } from "./contracts";

type LevelLine = { label: string; price: number; y: number; color: string; dashed: number[] };
type StrikeBar = { y: number; widthRatio: number; positive: boolean };

class GexLevelsRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly readLines: () => LevelLine[],
    private readonly readZone: () => { yTop: number; yBottom: number } | null,
    private readonly readBars: () => StrikeBar[],
  ) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const lines = this.readLines();
      const zone = this.readZone();
      const bars = this.readBars();
      if (!lines.length && !zone && !bars.length) return;
      context.save();
      context.beginPath();
      context.rect(0, 0, mediaSize.width, mediaSize.height);
      context.clip();

      if (zone) {
        context.fillStyle = "rgba(245, 158, 11, 0.08)";
        context.fillRect(0, Math.min(zone.yTop, zone.yBottom), mediaSize.width, Math.max(2, Math.abs(zone.yBottom - zone.yTop)));
      }

      const maxBarW = Math.min(84, mediaSize.width * 0.14);
      for (const b of bars) {
        const w = Math.max(2, maxBarW * b.widthRatio);
        context.globalAlpha = 0.28;
        context.fillStyle = b.positive ? "#34d399" : "#fb7185";
        context.fillRect(mediaSize.width - w, b.y - 3, w, 6);
      }

      for (const lv of lines) {
        const y = Math.round(lv.y) + 0.5;
        context.save();
        context.globalAlpha = 0.85;
        context.strokeStyle = lv.color;
        context.lineWidth = lv.dashed.length === 0 ? 1.5 : 1.1;
        context.setLineDash(lv.dashed);
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(mediaSize.width, y);
        context.stroke();
        context.setLineDash([]);
        if (typeof context.fillText === "function") {
          context.font = "700 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = context.measureText(lv.label).width + 8;
          const bx = 6;
          context.fillStyle = "rgba(10, 12, 20, 0.9)";
          context.fillRect(bx, y - 7, tw, 14);
          context.strokeStyle = lv.color;
          context.lineWidth = 0.75;
          context.strokeRect(bx, y - 7, tw, 14);
          context.fillStyle = lv.color;
          context.textAlign = "left";
          context.textBaseline = "middle";
          context.fillText(lv.label, bx + 4, y + 0.5);
        }
        context.restore();
      }
      context.restore();
    });
  }
}

class GexLevelsView implements IPrimitivePaneView {
  private readonly out: GexLevelsRenderer;
  constructor(
    readLines: () => LevelLine[],
    readZone: () => { yTop: number; yBottom: number } | null,
    readBars: () => StrikeBar[],
  ) {
    this.out = new GexLevelsRenderer(readLines, readZone, readBars);
  }
  zOrder() { return "bottom" as const; }
  renderer() { return this.out; }
}

/** Projects Deribit GEX Call/Put Walls, Gamma Flip, Max Pain, Zero-Gamma Zone & strike histogram. */
export class GexLevelsPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private profile: GexProfile | null = null;
  private settings: GexWallsOverlaySettings | null = null;
  private lines: LevelLine[] = [];
  private zone: { yTop: number; yBottom: number } | null = null;
  private bars: StrikeBar[] = [];
  private readonly view = new GexLevelsView(() => this.lines, () => this.zone, () => this.bars);

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.lines = []; this.zone = null; this.bars = []; }
  paneViews() { return [this.view]; }

  setProfile(profile: GexProfile | null, settings: GexWallsOverlaySettings | null) {
    this.profile = settings ? profile : null;
    this.settings = settings;
    this.updateAllViews();
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.settings || !this.profile || this.profile.strikes.length === 0) {
      this.lines = [];
      this.zone = null;
      this.bars = [];
      return;
    }
    const { series } = this.attachedState;
    const p = this.profile;
    const lines: LevelLine[] = [];
    const push = (label: string, price: number | null | undefined, color: string, dashed: number[]) => {
      if (price == null || !Number.isFinite(price) || price <= 0) return;
      const y = series.priceToCoordinate(price);
      if (y != null) lines.push({ label: `${label} ${price.toLocaleString()}`, price, y, color, dashed });
    };
    push("CALL WALL", p.callOiWall, "#34d399", [6, 3]);
    push("PUT WALL", p.putOiWall, "#fb7185", [6, 3]);
    push("γ FLIP", p.gammaFlip, "#f59e0b", []);
    if (this.settings.showMaxPain) push("MAX PAIN", p.maxPainStrike, "#a78bfa", [2, 3]);
    this.lines = lines;

    if (this.settings.showZeroGammaZone && p.zeroGammaZone) {
      const y1 = series.priceToCoordinate(p.zeroGammaZone.low);
      const y2 = series.priceToCoordinate(p.zeroGammaZone.high);
      this.zone = y1 != null && y2 != null ? { yTop: y1, yBottom: y2 } : null;
    } else {
      this.zone = null;
    }

    const spot = p.indexPrice;
    const near = spot > 0 ? p.strikes.filter(s => s.strike >= spot * 0.75 && s.strike <= spot * 1.25) : p.strikes;
    const maxAbs = Math.max(1, ...near.map(s => Math.abs(s.netGex)));
    const bars: StrikeBar[] = [];
    for (const s of near) {
      const y = series.priceToCoordinate(s.strike);
      if (y == null) continue;
      bars.push({ y, widthRatio: Math.abs(s.netGex) / maxAbs, positive: s.netGex >= 0 });
    }
    this.bars = bars;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    this.updateAllViews();
    this.view.renderer().draw(target);
  }
}
