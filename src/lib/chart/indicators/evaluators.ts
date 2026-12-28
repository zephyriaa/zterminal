import type { Bar } from "@/lib/market/types";
import type { ChartTimezone } from "@/stores/workspace";
import type { IndicatorInstance } from "@/lib/indicator-library";
import { validateStudy } from "@/lib/indicator-library";
import { computeIndicatorsNative, isTauriRuntime, type IndicatorSpecInput } from "@/lib/desktop/runtime";

export type IndicatorEvaluationOutput = { id: string; values: (number | null)[] };
export type IndicatorTailOutput = { id: string; value: number | null };

const FIXED_UTC_OFFSET_MINUTES: Partial<Record<ChartTimezone, number>> = {
  UTC: 0,
  "Asia/Dubai": 240,
  "Asia/Tokyo": 540,
};

const vwapFormatters = new Map<ChartTimezone, Intl.DateTimeFormat>();

function getVwapFormatter(timezone: ChartTimezone): Intl.DateTimeFormat {
  let formatter = vwapFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone === "local" ? undefined : timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    vwapFormatters.set(timezone, formatter);
  }
  return formatter;
}

function ema(values: number[], period: number) { const out: (number | null)[] = new Array(values.length).fill(null); if (!values.length) return out; const k = 2 / (period + 1); let previous = values[0]; out[0] = previous; for (let i = 1; i < values.length; i++) { previous = values[i] * k + previous * (1 - k); out[i] = previous; } return out; }
function sma(values: number[], period: number) { const out: (number | null)[] = new Array(values.length).fill(null); let sum = 0; for (let i = 0; i < values.length; i++) { sum += values[i]; if (i >= period) sum -= values[i - period]; if (i >= period - 1) out[i] = sum / period; } return out; }
function wma(values: number[], period: number) { const out: (number | null)[] = new Array(values.length).fill(null), denominator = period * (period + 1) / 2; for (let i = period - 1; i < values.length; i++) { let sum = 0; for (let offset = 0; offset < period; offset++) sum += values[i - period + 1 + offset] * (offset + 1); out[i] = sum / denominator; } return out; }
function vwma(bars: Bar[], period: number) { const out: (number | null)[] = new Array(bars.length).fill(null); let pv = 0, volume = 0; for (let i = 0; i < bars.length; i++) { pv += bars[i].c * bars[i].v; volume += bars[i].v; if (i >= period) { pv -= bars[i - period].c * bars[i - period].v; volume -= bars[i - period].v; } if (i >= period - 1) out[i] = volume > 0 ? pv / volume : null; } return out; }
function extrema(values: number[], period: number, mode: "max" | "min") { const out: (number | null)[] = new Array(values.length).fill(null); for (let i = period - 1; i < values.length; i++) { let value = values[i - period + 1]; for (let offset = 1; offset < period; offset++) value = mode === "max" ? Math.max(value, values[i - period + 1 + offset]) : Math.min(value, values[i - period + 1 + offset]); out[i] = value; } return out; }
function vwap(bars: Bar[], timezone: ChartTimezone) { const out: (number | null)[] = new Array(bars.length).fill(null); let pv = 0, volume = 0, day = ""; const formatter = getVwapFormatter(timezone); for (let i = 0; i < bars.length; i++) { const key = formatter.format(bars[i].t); if (key !== day) { day = key; pv = 0; volume = 0; } pv += ((bars[i].h + bars[i].l + bars[i].c) / 3) * bars[i].v; volume += bars[i].v; out[i] = volume > 0 ? pv / volume : null; } return out; }

export function evaluateIndicator(instance: IndicatorInstance, bars: Bar[], timezone: ChartTimezone): IndicatorEvaluationOutput[] {
  validateStudy(instance);
  if (bars.some(bar => ![bar.t, bar.o, bar.h, bar.l, bar.c, bar.v].every(Number.isFinite))) throw new Error("Indicator input contains a non-finite candle.");
  const closes = bars.map(bar => bar.c), period = Math.max(1, Number(instance.inputs.length ?? 20));
  if (instance.kind === "ema") return [{ id: "value", values: ema(closes, period) }];
  if (instance.kind === "sma") return [{ id: "value", values: sma(closes, period) }];
  if (instance.kind === "wma") return [{ id: "value", values: wma(closes, period) }];
  if (instance.kind === "vwma") return [{ id: "value", values: vwma(bars, period) }];
  if (instance.kind === "vwap") return [{ id: "value", values: vwap(bars, timezone) }];
  if (instance.kind === "donchian") return [{ id: "upper", values: extrema(bars.map(bar => bar.h), period, "max") }, { id: "lower", values: extrema(bars.map(bar => bar.l), period, "min") }];
  if (instance.kind === "bollinger") { const middle = sma(closes, period), deviation = middle.map((mean, index) => { if (mean == null) return null; let squared = 0; for (let offset = 0; offset < period; offset++) squared += (closes[index - offset] - mean) ** 2; return Math.sqrt(squared / period); }), multiplier = Number(instance.inputs.multiplier ?? 2); return [{ id: "middle", values: middle }, { id: "upper", values: middle.map((value, index) => value == null || deviation[index] == null ? null : value + deviation[index]! * multiplier) }, { id: "lower", values: middle.map((value, index) => value == null || deviation[index] == null ? null : value - deviation[index]! * multiplier) }]; }
  return [];
}

/**
 * Computes only the latest bar's output values for incremental `series.update()` on live ticks.
 * Matches `evaluateIndicator(instance, bars, timezone)` output at `bars.length - 1` identically.
 */
export function evaluateIndicatorTail(
  instance: IndicatorInstance,
  bars: readonly Bar[],
  timezone: ChartTimezone,
): IndicatorTailOutput[] {
  validateStudy(instance);
  const len = bars.length;
  if (len === 0) return [];
  const lastBar = bars[len - 1];
  if (![lastBar.t, lastBar.o, lastBar.h, lastBar.l, lastBar.c, lastBar.v].every(Number.isFinite)) {
    throw new Error("Indicator input contains a non-finite candle.");
  }

  const period = Math.max(1, Number(instance.inputs.length ?? 20));

  if (instance.kind === "ema") {
    const k = 2 / (period + 1);
    let prev = bars[0].c;
    for (let i = 1; i < len; i++) {
      prev = bars[i].c * k + prev * (1 - k);
    }
    return [{ id: "value", value: prev }];
  }

  if (instance.kind === "sma") {
    if (len < period) return [{ id: "value", value: null }];
    let sum = 0;
    for (let i = len - period; i < len; i++) sum += bars[i].c;
    return [{ id: "value", value: sum / period }];
  }

  if (instance.kind === "wma") {
    if (len < period) return [{ id: "value", value: null }];
    const denominator = (period * (period + 1)) / 2;
    let sum = 0;
    for (let offset = 0; offset < period; offset++) {
      sum += bars[len - period + offset].c * (offset + 1);
    }
    return [{ id: "value", value: sum / denominator }];
  }

  if (instance.kind === "vwma") {
    if (len < period) return [{ id: "value", value: null }];
    let pv = 0;
    let volume = 0;
    for (let i = len - period; i < len; i++) {
      pv += bars[i].c * bars[i].v;
      volume += bars[i].v;
    }
    return [{ id: "value", value: volume > 0 ? pv / volume : null }];
  }

  if (instance.kind === "vwap") {
    const formatter = getVwapFormatter(timezone);
    const tailDay = formatter.format(lastBar.t);
    let start = len - 1;
    while (start > 0 && formatter.format(bars[start - 1].t) === tailDay) {
      start--;
    }
    let pv = 0;
    let volume = 0;
    for (let i = start; i < len; i++) {
      pv += ((bars[i].h + bars[i].l + bars[i].c) / 3) * bars[i].v;
      volume += bars[i].v;
    }
    return [{ id: "value", value: volume > 0 ? pv / volume : null }];
  }

  if (instance.kind === "donchian") {
    if (len < period) return [{ id: "upper", value: null }, { id: "lower", value: null }];
    let maxH = bars[len - period].h;
    let minL = bars[len - period].l;
    for (let i = len - period + 1; i < len; i++) {
      if (bars[i].h > maxH) maxH = bars[i].h;
      if (bars[i].l < minL) minL = bars[i].l;
    }
    return [{ id: "upper", value: maxH }, { id: "lower", value: minL }];
  }

  if (instance.kind === "bollinger") {
    if (len < period) {
      return [
        { id: "middle", value: null },
        { id: "upper", value: null },
        { id: "lower", value: null },
      ];
    }
    let sum = 0;
    for (let i = len - period; i < len; i++) sum += bars[i].c;
    const mean = sum / period;
    let squared = 0;
    for (let i = len - period; i < len; i++) squared += (bars[i].c - mean) ** 2;
    const deviation = Math.sqrt(squared / period);
    const multiplier = Number(instance.inputs.multiplier ?? 2);
    return [
      { id: "middle", value: mean },
      { id: "upper", value: mean + deviation * multiplier },
      { id: "lower", value: mean - deviation * multiplier },
    ];
  }

  return [];
}

function toNativeSpec(instance: IndicatorInstance, timezone: ChartTimezone): IndicatorSpecInput | null {
  const period = Math.max(1, Number(instance.inputs.length ?? 20));
  switch (instance.kind) {
    case "sma":
    case "ema":
    case "wma":
    case "vwma":
    case "donchian":
      return { id: instance.id, kind: instance.kind, period };
    case "bollinger":
      return {
        id: instance.id,
        kind: "bollinger",
        period,
        params: { multiplier: Number(instance.inputs.multiplier ?? 2) },
      };
    case "vwap": {
      const offset = FIXED_UTC_OFFSET_MINUTES[timezone];
      if (offset === undefined) return null; // Keep DST-aware Intl.DateTimeFormat path in JS.
      return { id: instance.id, kind: "vwap", period, params: { utcOffsetMinutes: offset } };
    }
    default:
      return null;
  }
}

export async function evaluateIndicatorsAsync(
  studies: readonly IndicatorInstance[],
  bars: Bar[],
  timezone: ChartTimezone,
): Promise<Map<string, IndicatorEvaluationOutput[]>> {
  const results = new Map<string, IndicatorEvaluationOutput[]>();
  if (!studies.length) return results;

  for (const study of studies) validateStudy(study);
  if (bars.some(bar => ![bar.t, bar.o, bar.h, bar.l, bar.c, bar.v].every(Number.isFinite))) {
    throw new Error("Indicator input contains a non-finite candle.");
  }

  if (isTauriRuntime() && bars.length > 0) {
    const specs: IndicatorSpecInput[] = [];
    const nativeStudies = new Map<string, IndicatorInstance>();
    const jsFallbackStudies: IndicatorInstance[] = [];

    for (const study of studies) {
      const spec = toNativeSpec(study, timezone);
      if (spec) {
        specs.push(spec);
        nativeStudies.set(study.id, study);
      } else {
        jsFallbackStudies.push(study);
      }
    }

    if (specs.length > 0) {
      try {
        const nativeRes = await computeIndicatorsNative({
          bars: bars.map(b => ({
            time: b.t,
            open: b.o,
            high: b.h,
            low: b.l,
            close: b.c,
            volume: b.v,
          })),
          specs,
        });
        if (nativeRes) {
          for (const item of nativeRes.results) {
            const study = nativeStudies.get(item.id);
            if (!study) continue;
            if (study.kind === "bollinger") {
              results.set(study.id, [
                { id: "middle", values: item.points.map(p => p.value ?? null) },
                { id: "upper", values: item.points.map(p => p.upper ?? null) },
                { id: "lower", values: item.points.map(p => p.lower ?? null) },
              ]);
            } else if (study.kind === "donchian") {
              results.set(study.id, [
                { id: "upper", values: item.points.map(p => p.upper ?? null) },
                { id: "lower", values: item.points.map(p => p.lower ?? null) },
              ]);
            } else {
              results.set(study.id, [
                { id: "value", values: item.points.map(p => p.value ?? null) },
              ]);
            }
          }
        }
      } catch {
        for (const study of nativeStudies.values()) {
          results.set(study.id, evaluateIndicator(study, bars, timezone));
        }
      }
    }

    for (const study of jsFallbackStudies) {
      results.set(study.id, evaluateIndicator(study, bars, timezone));
    }
  }

  for (const study of studies) {
    if (!results.has(study.id)) {
      results.set(study.id, evaluateIndicator(study, bars, timezone));
    }
  }

  return results;
}
