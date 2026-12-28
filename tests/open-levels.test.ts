import assert from "node:assert/strict";
import test from "node:test";
import { computeOpenLevels, OpenLevelsPrimitive } from "../src/lib/chart/overlays/open-levels-primitive";
import { DEFAULT_OPEN_LEVELS_SETTINGS } from "../src/lib/chart/overlays/contracts";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";

const MS_PER_DAY = 86_400_000;

test("computeOpenLevels derives dOpen, wOpen, mOpen, PDH, PDL, and nPOC", () => {
  const sun = 1_736_035_200_000; // 2025-01-05 (Sun)
  const mon = sun + MS_PER_DAY;  // 2025-01-06 (Mon)
  const bars = [
    { t: sun, o: 95_000, h: 96_000, l: 94_000, c: 95_500, v: 10 },
    { t: sun + 3_600_000, o: 95_500, h: 95_700, l: 95_200, c: 95_500, v: 90 },
    { t: mon, o: 96_100, h: 96_500, l: 95_900, c: 96_200, v: 20 },
  ];
  const levels = computeOpenLevels(bars, 0);
  const byKind = Object.fromEntries(levels.map(l => [l.kind, l]));
  assert.equal(byKind.dOpen.price, 96_100);
  assert.equal(byKind.wOpen.price, 96_100);
  assert.equal(byKind.mOpen.price, 95_000);
  assert.equal(byKind.pdh.price, 96_000);
  assert.equal(byKind.pdh.tested, true);
  assert.equal(byKind.pdl.price, 94_000);
  assert.equal(byKind.pdl.tested, false);
  assert.equal(byKind.npoc.tested, false);
  assert.ok(byKind.npoc.price > 95_200 && byKind.npoc.price < 95_800);
});

test("OpenLevelsPrimitive renders horizontal rays and honors visibility settings", () => {
  const primitive = new OpenLevelsPrimitive();
  const strokes: number[][] = [];
  primitive.attached({
    chart: { timeScale: () => ({ timeToCoordinate: () => 40 }) },
    series: { priceToCoordinate: (price: number) => 200 - price },
    requestUpdate() {},
  } as unknown as SeriesAttachedParameter<Time>);
  const levels = computeOpenLevels([
    { t: 1_736_035_200_000, o: 100, h: 110, l: 90, c: 105, v: 50 },
    { t: 1_736_035_200_000 + MS_PER_DAY, o: 108, h: 112, l: 106, c: 111, v: 30 },
  ], 0);
  primitive.setLevels(levels, { ...DEFAULT_OPEN_LEVELS_SETTINGS, showMonthly: false, showWeekly: false });
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, stroke() {}, setLineDash() {},
    moveTo(x: number, y: number) { strokes.push([x, y]); },
    lineTo() {},
    fillRect() {}, strokeRect() {}, fillText() {},
    measureText: (t: string) => ({ width: t.length * 6 }),
  };
  primitive.draw({ useMediaCoordinateSpace: (fn: (s: unknown) => void) => fn({ context: ctx, mediaSize: { width: 500, height: 300 } }) } as never);
  // dOpen + PDH + PDL + nPOC = 4 lines (wOpen + mOpen hidden)
  assert.equal(strokes.length, 4);
});
