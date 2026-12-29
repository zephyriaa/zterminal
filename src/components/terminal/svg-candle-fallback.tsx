"use client";

import { useMemo } from "react";
import type { Bar } from "@/lib/market/types";
import type { TradeMarker } from "./terminal-chart";

interface SvgCandleFallbackProps {
  bars: readonly Bar[];
  markers?: readonly TradeMarker[];
  upColor: string;
  downColor: string;
  bgColor: string;
  focusRange?: { from: number; to: number } | null;
  onCrosshair?: (bar: Bar | null) => void;
  onRetryCanvas: () => void;
}

const WIDTH = 1000;
const HEIGHT = 480;
const PAD_LEFT = 16;
const PAD_RIGHT = 80;
const PAD_TOP = 24;
const PAD_BOTTOM = 72;
const PLOT_W = WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_H = HEIGHT - PAD_TOP - PAD_BOTTOM;

/** Pure SVG OHLC fallback used only when the primary canvas renderer fails. */
export function SvgCandleFallback({
  bars,
  markers = [],
  upColor,
  downColor,
  bgColor,
  focusRange,
  onCrosshair,
  onRetryCanvas,
}: SvgCandleFallbackProps) {
  const visible = useMemo(() => {
    if (!bars.length) return [];
    if (focusRange && focusRange.to > focusRange.from) {
      const sliced = bars.filter(b => b.t >= focusRange.from && b.t <= focusRange.to);
      if (sliced.length >= 2) return sliced;
    }
    return bars.length > 240 ? bars.slice(-240) : [...bars];
  }, [bars, focusRange]);

  const metrics = useMemo(() => {
    if (!visible.length) return null;
    let minLow = Infinity;
    let maxHigh = -Infinity;
    let maxVol = 0;
    for (const bar of visible) {
      if (bar.l < minLow) minLow = bar.l;
      if (bar.h > maxHigh) maxHigh = bar.h;
      if (bar.v > maxVol) maxVol = bar.v;
    }
    if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh)) return null;
    const span = maxHigh - minLow || Math.max(Math.abs(maxHigh) * 0.01, 1);
    const pad = span * 0.06;
    const low = minLow - pad;
    const high = maxHigh + pad;
    const range = high - low || 1;
    const yPrice = (price: number) => PAD_TOP + ((high - price) / range) * PLOT_H;
    const ticks = Array.from({ length: 5 }, (_, i) => low + (range * i) / 4);
    const indexByTime = new Map(visible.map((b, i) => [b.t, i]));
    return { low, high, maxVol: maxVol || 1, yPrice, ticks, indexByTime };
  }, [visible]);

  if (!metrics || !visible.length) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background text-xs text-muted-foreground">
        No candle data available for SVG fallback.
      </div>
    );
  }

  const step = PLOT_W / Math.max(1, visible.length);
  const bodyWidth = Math.max(1.5, Math.min(10, step * 0.64));

  return (
    <div className="relative flex h-full w-full flex-col" style={{ background: bgColor }} data-testid="svg-candle-fallback">
      <div className="z-20 flex flex-wrap items-center justify-between gap-2 border-b border-[#344b5f]/75 bg-[#18232d]/95 px-3 py-1.5 text-[11px] text-[#c4d2de]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold text-[#f1f5f9]">SVG fallback active ({visible.length.toLocaleString()} candles)</span>
          <span className="text-[10px] text-[#a6b7c7]">Available: candles, volume, crosshair, trade fills · Canvas required for: drawings, pan/zoom, Big Orders &amp; order-flow primitives</span>
        </div>
        <button
          type="button"
          onClick={onRetryCanvas}
          className="flex-shrink-0 rounded border border-[#9ac7e5]/45 bg-[#538bb2]/22 px-2 py-0.5 text-[10px] font-medium text-[#f1f5f9] hover:bg-[#538bb2]/34"
        >
          Retry Canvas renderer
        </button>
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="min-h-0 w-full flex-1 select-none"
        role="img"
        aria-label={`Fallback OHLC chart showing ${visible.length} candles`}
        onMouseLeave={() => onCrosshair?.(null)}
        onMouseMove={event => {
          if (!onCrosshair) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const relX = ((event.clientX - rect.left) / rect.width) * WIDTH;
          const idx = Math.max(0, Math.min(visible.length - 1, Math.floor((relX - PAD_LEFT) / step)));
          onCrosshair(visible[idx] ?? null);
        }}
      >
        {metrics.ticks.map(price => {
          const y = metrics.yPrice(price);
          return (
            <g key={price}>
              <line x1={PAD_LEFT} x2={WIDTH - PAD_RIGHT} y1={y} y2={y} stroke="rgba(255,255,255,0.06)" strokeWidth={1} />
              <text x={WIDTH - PAD_RIGHT + 8} y={y + 3} fill="#a8a2b5" fontSize={10} fontFamily="monospace">
                {price.toLocaleString("en-US", { maximumFractionDigits: price >= 100 ? 2 : 4 })}
              </text>
            </g>
          );
        })}
        {visible.map((bar, i) => {
          const cx = PAD_LEFT + i * step + step / 2;
          const up = bar.c >= bar.o;
          const color = up ? upColor : downColor;
          const top = metrics.yPrice(Math.max(bar.o, bar.c));
          const bot = metrics.yPrice(Math.min(bar.o, bar.c));
          const volH = Math.max(1, (bar.v / metrics.maxVol) * 38);
          return (
            <g key={bar.t}>
              <line x1={cx} x2={cx} y1={metrics.yPrice(bar.h)} y2={metrics.yPrice(bar.l)} stroke={color} strokeWidth={1} />
              <rect x={cx - bodyWidth / 2} y={top} width={bodyWidth} height={Math.max(1.5, bot - top)} fill={color} />
              <rect x={cx - bodyWidth / 2} y={HEIGHT - PAD_BOTTOM + 42 - volH} width={bodyWidth} height={volH} fill={color} opacity={0.28} />
            </g>
          );
        })}
        {markers.map((marker, idx) => {
          const barIndex = metrics.indexByTime.get(marker.t);
          if (barIndex == null) return null;
          const bar = visible[barIndex];
          const cx = PAD_LEFT + barIndex * step + step / 2;
          const isBuy = marker.side === "buy";
          const y = isBuy ? metrics.yPrice(bar.l) + 14 : metrics.yPrice(bar.h) - 14;
          const color = isBuy ? upColor : downColor;
          return (
            <g key={`${marker.t}-${idx}`}>
              <polygon
                points={isBuy ? `${cx},${y - 7} ${cx - 5},${y + 3} ${cx + 5},${y + 3}` : `${cx},${y + 7} ${cx - 5},${y - 3} ${cx + 5},${y - 3}`}
                fill={color}
              />
              {marker.label && (
                <text x={cx} y={isBuy ? y + 14 : y - 10} fill="#f0eff5" fontSize={9} textAnchor="middle" fontFamily="monospace">
                  {marker.label}
                </text>
              )}
            </g>
          );
        })}
        <text x={PAD_LEFT} y={HEIGHT - 10} fill="#8b849e" fontSize={10} fontFamily="monospace">
          {new Date(visible[0].t).toISOString().slice(0, 16).replace("T", " ")} UTC
        </text>
        <text x={WIDTH - PAD_RIGHT} y={HEIGHT - 10} fill="#8b849e" fontSize={10} textAnchor="end" fontFamily="monospace">
          {new Date(visible[visible.length - 1].t).toISOString().slice(0, 16).replace("T", " ")} UTC
        </text>
      </svg>
    </div>
  );
}
