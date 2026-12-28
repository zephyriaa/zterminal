import assert from "node:assert/strict";
import test from "node:test";
import { GexLevelsPrimitive } from "../src/lib/chart/overlays/gex-levels-primitive";
import { DEFAULT_GEX_WALLS_SETTINGS } from "../src/lib/chart/overlays/contracts";
import type { GexProfile } from "../src/lib/gex/types";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";

test("GexLevelsPrimitive draws Call Wall, Put Wall, Gamma Flip, Max Pain, and Zero-Gamma Zone", () => {
  const prim = new GexLevelsPrimitive();
  const labels: string[] = [];
  let zoneRects = 0;
  prim.attached({
    series: { priceToCoordinate: (p: number) => 400 - (p - 90_000) / 100 },
    requestUpdate() {},
  } as unknown as SeriesAttachedParameter<Time>);
  const profile: GexProfile = {
    underlying: "BTC",
    indexPrice: 100_000,
    gammaFlip: 98_000,
    zeroGammaZone: { low: 97_000, high: 99_000 },
    totalCallGex: 1e7,
    totalPutGex: 8e6,
    netGex: 2e6,
    totalGrossGamma: 1.8e7,
    maxPainStrike: 99_000,
    callOiWall: 110_000,
    putOiWall: 90_000,
    timestamp: Date.now(),
    isEstimate: true,
    dealerConvention: "DEALER_LONG_CALLS_SHORT_PUTS",
    health: "LIVE",
    strikes: [
      { strike: 90_000, callGex: 0, putGex: 8e6, netGex: -8e6, grossGamma: 8e6, callOI: 0, putOI: 100, callVolume: 0, putVolume: 0 },
      { strike: 110_000, callGex: 1e7, putGex: 0, netGex: 1e7, grossGamma: 1e7, callOI: 150, putOI: 0, callVolume: 0, putVolume: 0 },
    ],
  };
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, stroke() {}, setLineDash() {}, strokeRect() {},
    fillRect() { zoneRects++; },
    fillText(s: string) { labels.push(s); },
    measureText: (s: string) => ({ width: s.length * 6 }),
  };
  prim.setProfile(profile, DEFAULT_GEX_WALLS_SETTINGS);
  prim.draw({ useMediaCoordinateSpace: (fn: (s: unknown) => void) => fn({ context: ctx, mediaSize: { width: 600, height: 400 } }) } as never);
  assert.ok(labels.some(l => l.startsWith("CALL WALL")));
  assert.ok(labels.some(l => l.startsWith("PUT WALL")));
  assert.ok(labels.some(l => l.startsWith("γ FLIP")));
  assert.ok(labels.some(l => l.startsWith("MAX PAIN")));
  assert.ok(zoneRects >= 1);
});
