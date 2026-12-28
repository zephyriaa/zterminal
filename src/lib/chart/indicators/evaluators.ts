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
function rsiFromAvgs(avgGain: number, avgLoss: number) { if (avgGain === 0 && avgLoss === 0) return 50; if (avgLoss === 0) return 100; return 100 - 100 / (1 + avgGain / avgLoss); }
function rsi(bars: readonly Bar[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (!bars.length) return out;
  let sumGain = 0, sumLoss = 0, avgGain = 0, avgLoss = 0;
  for (let i = 1; i < bars.length; i++) {
    const change = bars[i].c - bars[i - 1].c;
    const gain = Math.max(0, change);
    const loss = Math.max(0, -change);
    if (i < period) { sumGain += gain; sumLoss += loss; }
    else if (i === period) { sumGain += gain; sumLoss += loss; avgGain = sumGain / period; avgLoss = sumLoss / period; out[i] = rsiFromAvgs(avgGain, avgLoss); }
    else { avgGain = (avgGain * (period - 1) + gain) / period; avgLoss = (avgLoss * (period - 1) + loss) / period; out[i] = rsiFromAvgs(avgGain, avgLoss); }
  }
  return out;
}
function macdSeries(bars: readonly Bar[], fast: number, slow: number, signalPeriod: number) {
  const value: (number | null)[] = new Array(bars.length).fill(null);
  const signal: (number | null)[] = new Array(bars.length).fill(null);
  const histogram: (number | null)[] = new Array(bars.length).fill(null);
  if (!bars.length) return { value, signal, histogram };
  const kFast = 2 / (fast + 1), kSlow = 2 / (slow + 1), kSig = 2 / (signalPeriod + 1);
  let fastEma = bars[0].c, slowEma = bars[0].c, sigEma = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i > 0) {
      fastEma = bars[i].c * kFast + fastEma * (1 - kFast);
      slowEma = bars[i].c * kSlow + slowEma * (1 - kSlow);
    }
    const m = fastEma - slowEma;
    sigEma = i === 0 ? m : m * kSig + sigEma * (1 - kSig);
    value[i] = m;
    signal[i] = sigEma;
    histogram[i] = m - sigEma;
  }
  return { value, signal, histogram };
}
function trueRangeAt(bars: readonly Bar[], i: number) {
  const b = bars[i];
  const hl = b.h - b.l;
  if (i === 0) return hl;
  const pc = bars[i - 1].c;
  return Math.max(hl, Math.abs(b.h - pc), Math.abs(b.l - pc));
}
function atrSeries(bars: readonly Bar[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += trueRangeAt(bars, i);
    if (i >= period) sum -= trueRangeAt(bars, i - period);
    if (i + 1 >= period) out[i] = sum / period;
  }
  return out;
}
function stochSeries(bars: readonly Bar[], period: number, smoothK: number, smoothD: number) {
  const kOut: (number | null)[] = new Array(bars.length).fill(null);
  const dOut: (number | null)[] = new Array(bars.length).fill(null);
  const kWin: number[] = [];
  const dWin: number[] = [];
  let kSum = 0, dSum = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i + 1 < period) continue;
    let hi = -Infinity, lo = Infinity;
    for (let j = i + 1 - period; j <= i; j++) {
      if (bars[j].h > hi) hi = bars[j].h;
      if (bars[j].l < lo) lo = bars[j].l;
    }
    const range = hi - lo;
    const rawK = range > 0 ? ((bars[i].c - lo) / range) * 100 : 50;
    kWin.push(rawK); kSum += rawK;
    if (kWin.length > smoothK) kSum -= kWin.shift()!;
    if (kWin.length < smoothK) continue;
    const kVal = kSum / smoothK;
    kOut[i] = kVal;
    dWin.push(kVal); dSum += kVal;
    if (dWin.length > smoothD) dSum -= dWin.shift()!;
    if (dWin.length >= smoothD) dOut[i] = dSum / smoothD;
  }
  return { kOut, dOut };
}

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
  if (instance.kind === "rsi") return [{ id: "value", values: rsi(bars, period) }];
  if (instance.kind === "macd") {
    const res = macdSeries(bars, Math.max(1, Number(instance.inputs.fast ?? 12)), Math.max(1, Number(instance.inputs.slow ?? 26)), Math.max(1, Number(instance.inputs.signal ?? 9)));
    return [{ id: "value", values: res.value }, { id: "signal", values: res.signal }, { id: "histogram", values: res.histogram }];
  }
  if (instance.kind === "atr") return [{ id: "value", values: atrSeries(bars, period) }];
  if (instance.kind === "stoch") {
    const res = stochSeries(bars, period, Math.max(1, Number(instance.inputs.smoothK ?? 3)), Math.max(1, Number(instance.inputs.smoothD ?? 3)));
    return [{ id: "value", values: res.kOut }, { id: "signal", values: res.dOut }];
  }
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

  if (instance.kind === "rsi") {
    return [{ id: "value", value: rsi(bars, period).at(-1) ?? null }];
  }

  if (instance.kind === "macd") {
    const res = macdSeries(bars, Math.max(1, Number(instance.inputs.fast ?? 12)), Math.max(1, Number(instance.inputs.slow ?? 26)), Math.max(1, Number(instance.inputs.signal ?? 9)));
    return [
      { id: "value", value: res.value.at(-1) ?? null },
      { id: "signal", value: res.signal.at(-1) ?? null },
      { id: "histogram", value: res.histogram.at(-1) ?? null },
    ];
  }

  if (instance.kind === "atr") {
    if (len < period) return [{ id: "value", value: null }];
    let sum = 0;
    for (let i = len - period; i < len; i++) sum += trueRangeAt(bars, i);
    return [{ id: "value", value: sum / period }];
  }

  if (instance.kind === "stoch") {
    const res = stochSeries(bars, period, Math.max(1, Number(instance.inputs.smoothK ?? 3)), Math.max(1, Number(instance.inputs.smoothD ?? 3)));
    return [
      { id: "value", value: res.kOut.at(-1) ?? null },
      { id: "signal", value: res.dOut.at(-1) ?? null },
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
    case "rsi":
    case "atr":
      return { id: instance.id, kind: instance.kind, period };
    case "macd":
      return {
        id: instance.id,
        kind: "macd",
        period: Math.max(1, Number(instance.inputs.slow ?? 26)),
        params: {
          fast: Math.max(1, Number(instance.inputs.fast ?? 12)),
          slow: Math.max(1, Number(instance.inputs.slow ?? 26)),
          signalPeriod: Math.max(1, Number(instance.inputs.signal ?? 9)),
        },
      };
    case "stoch":
      return {
        id: instance.id,
        kind: "stoch",
        period,
        params: {
          smoothK: Math.max(1, Number(instance.inputs.smoothK ?? 3)),
          smoothD: Math.max(1, Number(instance.inputs.smoothD ?? 3)),
        },
      };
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
            } else if (study.kind === "macd") {
              results.set(study.id, [
                { id: "value", values: item.points.map(p => p.value ?? null) },
                { id: "signal", values: item.points.map(p => p.signal ?? null) },
                { id: "histogram", values: item.points.map(p => p.histogram ?? null) },
              ]);
            } else if (study.kind === "stoch") {
              results.set(study.id, [
                { id: "value", values: item.points.map(p => p.value ?? null) },
                { id: "signal", values: item.points.map(p => p.signal ?? null) },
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
