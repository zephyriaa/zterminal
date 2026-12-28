import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { Bar } from "@/lib/market/types";
import { computeOpenLevelsNative, isTauriRuntime, type OpenLevelOutput } from "@/lib/desktop/runtime";
import type { OpenLevelsOverlaySettings } from "./contracts";

export type OpenLevel = OpenLevelOutput;

const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;

function dayKey(tsMs: number, offsetMs: number): number {
  return Math.floor((tsMs + offsetMs) / MS_PER_DAY);
}

function weekKey(day: number): number {
  // 1970-01-01 was Thursday (index 3 when Monday = 0).
  return day - ((((day + 3) % 7) + 7) % 7);
}

function monthKey(tsMs: number, offsetMs: number): string {
  const d = new Date(tsMs + offsetMs);
  return `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
}

function sessionPoc(bars: readonly Bar[]): number | null {
  let minLow = Infinity;
  let maxHigh = -Infinity;
  let totalVol = 0;
  for (const bar of bars) {
    if (!Number.isFinite(bar.h) || !Number.isFinite(bar.l) || !Number.isFinite(bar.v)) continue;
    if (bar.l < minLow) minLow = bar.l;
    if (bar.h > maxHigh) maxHigh = bar.h;
    if (bar.v > 0) totalVol += bar.v;
  }
  if (totalVol <= 0 || !Number.isFinite(minLow) || !Number.isFinite(maxHigh)) return null;
  const span = maxHigh - minLow;
  if (span <= Number.EPSILON) return minLow;
  const bins = 32;
  const step = span / bins;
  const buckets = new Array<number>(bins).fill(0);
  for (const bar of bars) {
    if (!Number.isFinite(bar.v) || bar.v <= 0) continue;
    const tp = (bar.h + bar.l + bar.c) / 3;
    if (!Number.isFinite(tp)) continue;
    const idx = Math.max(0, Math.min(bins - 1, Math.floor((tp - minLow) / step)));
    buckets[idx] += bar.v;
  }
  let bestIdx = 0;
  for (let i = 1; i < bins; i++) {
    if (buckets[i] > buckets[bestIdx]) bestIdx = i;
  }
  return minLow + (bestIdx + 0.5) * step;
}

/** Pure-TS implementation matching `crates/zt-core/src/open_levels.rs`. */
export function computeOpenLevels(bars: readonly Bar[], utcOffsetMinutes = 0): OpenLevel[] {
  const valid = bars.filter(b => [b.o, b.h, b.l, b.c, b.v].every(Number.isFinite));
  if (!valid.length) return [];
  const offsetMs = Math.max(-720, Math.min(840, utcOffsetMinutes)) * MS_PER_MINUTE;
  const last = valid[valid.length - 1];
  const curDay = dayKey(last.t, offsetMs);
  const curWeek = weekKey(curDay);
  const curMonth = monthKey(last.t, offsetMs);

  const byDay = new Map<number, Bar[]>();
  let weekOpen: Bar | null = null;
  let monthOpen: Bar | null = null;

  for (const bar of valid) {
    const d = dayKey(bar.t, offsetMs);
    const list = byDay.get(d);
    if (list) list.push(bar);
    else byDay.set(d, [bar]);
    if (!weekOpen && weekKey(d) === curWeek) weekOpen = bar;
    if (!monthOpen && monthKey(bar.t, offsetMs) === curMonth) monthOpen = bar;
  }

  const levels: OpenLevel[] = [];
  const curDayBars = byDay.get(curDay);
  if (curDayBars?.length) {
    levels.push({ kind: "dOpen", label: "dOpen", price: curDayBars[0].o, startTime: curDayBars[0].t, tested: false });
  }
  if (weekOpen) levels.push({ kind: "wOpen", label: "wOpen", price: weekOpen.o, startTime: weekOpen.t, tested: false });
  if (monthOpen) levels.push({ kind: "mOpen", label: "mOpen", price: monthOpen.o, startTime: monthOpen.t, tested: false });

  let curLow = last.l;
  let curHigh = last.h;
  if (curDayBars?.length) {
    curLow = Infinity;
    curHigh = -Infinity;
    for (const b of curDayBars) {
      if (b.l < curLow) curLow = b.l;
      if (b.h > curHigh) curHigh = b.h;
    }
  }

  const prevDays = [...byDay.keys()].filter(d => d < curDay).sort((a, b) => a - b);
  const prevDay = prevDays.at(-1);
  if (prevDay !== undefined) {
    const prevBars = byDay.get(prevDay)!;
    if (prevBars.length) {
      let prevLow = Infinity;
      let prevHigh = -Infinity;
      for (const b of prevBars) {
        if (b.l < prevLow) prevLow = b.l;
        if (b.h > prevHigh) prevHigh = b.h;
      }
      levels.push({ kind: "pdh", label: "PDH", price: prevHigh, startTime: prevBars[0].t, tested: curHigh >= prevHigh });
      levels.push({ kind: "pdl", label: "PDL", price: prevLow, startTime: prevBars[0].t, tested: curLow <= prevLow });
      const poc = sessionPoc(prevBars);
      if (poc != null) {
        levels.push({ kind: "npoc", label: "nPOC", price: poc, startTime: prevBars[0].t, tested: curLow <= poc && curHigh >= poc });
      }
    }
  }
  return levels;
}

export async function computeOpenLevelsAsync(bars: readonly Bar[], utcOffsetMinutes = 0): Promise<OpenLevel[]> {
  if (isTauriRuntime() && bars.length > 0) {
    try {
      const native = await computeOpenLevelsNative(
        bars.map(b => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })),
        utcOffsetMinutes,
      );
      if (native) return native;
    } catch {
      /* Fallback to identical pure-TS computation if IPC fails. */
    }
  }
  return computeOpenLevels(bars, utcOffsetMinutes);
}

const LEVEL_COLORS: Record<OpenLevel["kind"], string> = {
  dOpen: "#a78bfa",
  wOpen: "#38bdf8",
  mOpen: "#f59e0b",
  pdh: "#34d399",
  pdl: "#fb7185",
  npoc: "#e879f9",
};

type ProjectedLevel = OpenLevel & { xStart: number; y: number; color: string };

class OpenLevelsRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly read: () => ProjectedLevel[]) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const levels = this.read();
      if (!levels.length) return;
      context.save();
      context.beginPath();
      context.rect(0, 0, mediaSize.width, mediaSize.height);
      context.clip();
      for (const level of levels) {
        const y = Math.round(level.y) + 0.5;
        const x1 = Math.max(0, level.xStart);
        const x2 = mediaSize.width - 4;
        context.save();
        context.strokeStyle = level.color;
        context.globalAlpha = level.tested ? 0.36 : 0.78;
        context.lineWidth = level.kind === "dOpen" || level.kind === "wOpen" ? 1.25 : 1;
        context.setLineDash(level.kind === "npoc" ? [2, 3] : level.tested ? [4, 4] : [6, 3]);
        context.beginPath();
        context.moveTo(x1, y);
        context.lineTo(x2, y);
        context.stroke();
        context.setLineDash([]);

        if (typeof context.fillText === "function") {
          const text = level.tested ? `${level.label} ✓` : level.label;
          context.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          const padX = 4;
          const width = context.measureText(text).width + padX * 2;
          const badgeX = Math.max(4, x2 - width - 2);
          const badgeY = y - 7;
          context.globalAlpha = level.tested ? 0.65 : 0.92;
          context.fillStyle = "rgba(10, 12, 20, 0.88)";
          context.fillRect(badgeX, badgeY, width, 14);
          context.strokeStyle = level.color;
          context.lineWidth = 0.75;
          context.strokeRect(badgeX, badgeY, width, 14);
          context.fillStyle = level.color;
          context.textAlign = "left";
          context.textBaseline = "middle";
          context.fillText(text, badgeX + padX, y + 0.5);
        }
        context.restore();
      }
      context.restore();
    });
  }
}

class OpenLevelsView implements IPrimitivePaneView {
  private readonly out: OpenLevelsRenderer;
  constructor(read: () => ProjectedLevel[]) { this.out = new OpenLevelsRenderer(read); }
  zOrder() { return "normal" as const; }
  renderer() { return this.out; }
}

/** Lightweight Charts v5 primitive drawing horizontal session open & PDH/PDL/nPOC rays. */
export class OpenLevelsPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private levels: OpenLevel[] = [];
  private settings: OpenLevelsOverlaySettings | null = null;
  private projected: ProjectedLevel[] = [];
  private readonly view = new OpenLevelsView(() => this.projected);

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.projected = []; }
  paneViews() { return [this.view]; }

  setLevels(levels: readonly OpenLevel[], settings: OpenLevelsOverlaySettings | null) {
    this.levels = settings ? [...levels] : [];
    this.settings = settings;
    this.updateAllViews();
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.settings) { this.projected = []; return; }
    const { chart, series } = this.attachedState;
    const filtered = this.levels.filter(l => {
      if (l.kind === "dOpen") return this.settings!.showDaily;
      if (l.kind === "wOpen") return this.settings!.showWeekly;
      if (l.kind === "mOpen") return this.settings!.showMonthly;
      if (l.kind === "pdh" || l.kind === "pdl") return this.settings!.showPrevDay;
      if (l.kind === "npoc") return this.settings!.showNpoc;
      return true;
    });
    const out: ProjectedLevel[] = [];
    for (const level of filtered) {
      const y = series.priceToCoordinate(level.price);
      if (y == null) continue;
      const xCoord = chart.timeScale().timeToCoordinate((level.startTime / 1000) as Time);
      out.push({ ...level, xStart: xCoord ?? 0, y, color: LEVEL_COLORS[level.kind] });
    }
    this.projected = out;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    this.updateAllViews();
    this.view.renderer().draw(target);
  }
}
