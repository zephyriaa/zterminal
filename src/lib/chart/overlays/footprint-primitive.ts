import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { Timeframe, TradeEvent } from "@/lib/market/types";
import { computeFootprintCandlesNative, isTauriRuntime, type FootprintCandleNative } from "@/lib/desktop/runtime";
import type { FootprintOverlaySettings } from "./contracts";

export type FootprintCandle = FootprintCandleNative;

function snapPrice(price: number, tickSize: number): number {
  const bucket = Math.round(price / tickSize) * tickSize;
  if (tickSize < 1) {
    const decimals = Math.max(0, Math.min(10, Math.ceil(-Math.log10(tickSize))));
    const scale = 10 ** decimals;
    return Math.round(bucket * scale) / scale;
  }
  return bucket;
}

/** Pure-TS footprint builder matching `crates/zt-core/src/footprint.rs`. */
export function computeFootprintCandles(
  trades: readonly TradeEvent[],
  intervalMs: number,
  tickSize: number,
  imbalanceRatio = 3,
): FootprintCandle[] {
  if (!trades.length || intervalMs <= 0 || !Number.isFinite(tickSize) || tickSize <= 0) return [];
  const sorted = [...trades].sort((a, b) => a.timestamp - b.timestamp || a.sequence - b.sequence);
  const buckets = new Map<number, { open: number; high: number; low: number; close: number; totalBuy: number; totalSell: number; levels: Map<number, [number, number]> }>();
  for (const t of sorted) {
    if (!Number.isFinite(t.price) || t.price <= 0 || !Number.isFinite(t.quantity) || t.quantity <= 0) continue;
    const barTime = Math.floor(t.timestamp / intervalMs) * intervalMs;
    const levelPrice = snapPrice(t.price, tickSize);
    let acc = buckets.get(barTime);
    if (!acc) {
      acc = { open: t.price, high: t.price, low: t.price, close: t.price, totalBuy: 0, totalSell: 0, levels: new Map() };
      buckets.set(barTime, acc);
    }
    if (t.price > acc.high) acc.high = t.price;
    if (t.price < acc.low) acc.low = t.price;
    acc.close = t.price;
    const pair = acc.levels.get(levelPrice) ?? [0, 0];
    if (t.side === "buy") { pair[0] += t.quantity; acc.totalBuy += t.quantity; }
    else { pair[1] += t.quantity; acc.totalSell += t.quantity; }
    acc.levels.set(levelPrice, pair);
  }
  const out: FootprintCandle[] = [];
  for (const [time, acc] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const raw = [...acc.levels.entries()].sort((a, b) => a[0] - b[0]);
    let pocPrice = acc.close;
    let pocVol = -1;
    const levels = raw.map(([price, [buyVol, sellVol]], i) => {
      const total = buyVol + sellVol;
      if (total > pocVol) { pocVol = total; pocPrice = price; }
      const lowerSell = i > 0 ? raw[i - 1][1][1] : 0;
      const upperBuy = i + 1 < raw.length ? raw[i + 1][1][0] : 0;
      return {
        price,
        buyVol,
        sellVol,
        delta: buyVol - sellVol,
        buyImbalance: buyVol > 0 && (lowerSell === 0 || buyVol >= imbalanceRatio * lowerSell),
        sellImbalance: sellVol > 0 && (upperBuy === 0 || sellVol >= imbalanceRatio * upperBuy),
      };
    });
    out.push({ time, open: acc.open, high: acc.high, low: acc.low, close: acc.close, totalBuy: acc.totalBuy, totalSell: acc.totalSell, delta: acc.totalBuy - acc.totalSell, pocPrice, levels });
  }
  return out;
}

export async function computeFootprintCandlesAsync(
  trades: readonly TradeEvent[],
  intervalMs: number,
  tickSize: number,
  imbalanceRatio = 3,
): Promise<FootprintCandle[]> {
  if (isTauriRuntime() && trades.length >= 64) {
    try {
      const native = await computeFootprintCandlesNative({
        trades: trades.map(t => ({
          price: t.price,
          qty: t.quantity,
          isBuyerMaker: t.side === "sell",
          tsMs: t.timestamp,
        })),
        intervalMs,
        tickSize,
        imbalanceRatio,
      });
      if (native) return native;
    } catch {
      /* Fallback cleanly to pure-TS implementation. */
    }
  }
  return computeFootprintCandles(trades, intervalMs, tickSize, imbalanceRatio);
}

function fmtQty(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  if (v >= 10) return v.toFixed(0);
  if (v >= 1) return v.toFixed(1);
  return v.toFixed(2);
}

type ProjectedFootprint = { candle: FootprintCandle; x: number; yLow: number; pocY: number | null; rowCoords: { y: number; buyVol: number; sellVol: number; buyImbalance: boolean; sellImbalance: boolean; isPoc: boolean }[] };

class FootprintRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly read: () => ProjectedFootprint[],
    private readonly readBarSpacing: () => number,
    private readonly readShowDeltaStrip: () => boolean,
  ) {}

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const items = this.read();
      if (!items.length) return;
      const barSpacing = this.readBarSpacing();
      const detailed = barSpacing >= 32;
      context.save();
      context.beginPath();
      context.rect(0, 0, mediaSize.width, mediaSize.height);
      context.clip();
      for (const item of items) {
        if (item.pocY != null) {
          const halfW = Math.min(26, Math.max(4, barSpacing * 0.44));
          context.strokeStyle = "#f59e0b";
          context.lineWidth = 1.25;
          context.globalAlpha = 0.85;
          context.strokeRect(item.x - halfW, item.pocY - 5, halfW * 2, 10);
        }
        if (detailed && typeof context.fillText === "function") {
          context.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          context.textBaseline = "middle";
          const halfW = Math.min(28, barSpacing * 0.46);
          for (const row of item.rowCoords) {
            context.globalAlpha = 0.86;
            context.fillStyle = "rgba(10, 12, 20, 0.78)";
            context.fillRect(item.x - halfW, row.y - 5, halfW * 2, 10);
            context.textAlign = "right";
            context.fillStyle = row.sellImbalance ? "#fb7185" : "#fda4af";
            context.fillText(fmtQty(row.sellVol), item.x - 2, row.y + 0.5);
            context.textAlign = "left";
            context.fillStyle = row.buyImbalance ? "#34d399" : "#a7f3d0";
            context.fillText(fmtQty(row.buyVol), item.x + 2, row.y + 0.5);
          }
        }
        if (this.readShowDeltaStrip() && typeof context.fillText === "function") {
          const deltaText = `${item.candle.delta >= 0 ? "+" : ""}${fmtQty(item.candle.delta)}`;
          const color = item.candle.delta >= 0 ? "#34d399" : "#fb7185";
          context.font = "700 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          context.textAlign = "center";
          context.textBaseline = "top";
          context.globalAlpha = 0.92;
          context.fillStyle = color;
          context.fillText(deltaText, item.x, Math.min(mediaSize.height - 14, item.yLow + 8));
        }
      }
      context.restore();
    });
  }
}

class FootprintView implements IPrimitivePaneView {
  private readonly out: FootprintRenderer;
  constructor(read: () => ProjectedFootprint[], readBarSpacing: () => number, readShowDeltaStrip: () => boolean) {
    this.out = new FootprintRenderer(read, readBarSpacing, readShowDeltaStrip);
  }
  zOrder() { return "top" as const; }
  renderer() { return this.out; }
}

/** Adaptive-LOD footprint primitive showing bid×ask clusters, imbalances, POC, and bar delta. */
export class FootprintPrimitive implements ISeriesPrimitive<Time> {
  private attachedState: SeriesAttachedParameter<Time> | null = null;
  private candles: FootprintCandle[] = [];
  private settings: FootprintOverlaySettings | null = null;
  private projected: ProjectedFootprint[] = [];
  private barSpacing = 12;
  private readonly view = new FootprintView(
    () => this.projected,
    () => this.barSpacing,
    () => this.settings?.showDeltaStrip !== false,
  );

  attached(param: SeriesAttachedParameter<Time>) { this.attachedState = param; this.updateAllViews(); }
  detached() { this.attachedState = null; this.projected = []; }
  paneViews() { return [this.view]; }

  setCandles(candles: readonly FootprintCandle[], settings: FootprintOverlaySettings | null, _timeframe?: Timeframe) {
    this.candles = settings ? [...candles] : [];
    this.settings = settings;
    this.updateAllViews();
    this.attachedState?.requestUpdate();
  }

  updateAllViews() {
    if (!this.attachedState || !this.settings || !this.candles.length) {
      this.projected = [];
      return;
    }
    const { chart, series } = this.attachedState;
    this.barSpacing = chart.timeScale().options().barSpacing ?? 12;
    const out: ProjectedFootprint[] = [];
    for (const candle of this.candles) {
      const x = chart.timeScale().timeToCoordinate((candle.time / 1000) as Time);
      if (x == null) continue;
      const yLow = series.priceToCoordinate(candle.low);
      if (yLow == null) continue;
      const pocY = series.priceToCoordinate(candle.pocPrice);
      const rowCoords = candle.levels.slice(-24).map(lv => {
        const y = series.priceToCoordinate(lv.price);
        return y == null ? null : { y, buyVol: lv.buyVol, sellVol: lv.sellVol, buyImbalance: lv.buyImbalance, sellImbalance: lv.sellImbalance, isPoc: lv.price === candle.pocPrice };
      }).filter((r): r is NonNullable<typeof r> => r !== null);
      out.push({ candle, x, yLow, pocY, rowCoords });
    }
    this.projected = out;
  }

  draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]) {
    this.updateAllViews();
    this.view.renderer().draw(target);
  }
}
