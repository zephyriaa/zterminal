import assert from "node:assert/strict";
import test from "node:test";
import { LiquidationsPrimitive } from "../src/lib/chart/overlays/liquidations-primitive";
import { DesktopMarketDataProvider } from "../src/lib/market/desktop-stream";
import type { LiquidationEvent } from "../src/lib/market/types";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";

test("LiquidationsPrimitive filters by minimumNotional and draws diamond markers", () => {
  const prim = new LiquidationsPrimitive();
  let fills = 0;
  const labels: string[] = [];
  prim.attached({
    chart: { timeScale: () => ({ timeToCoordinate: () => 120 }) },
    series: { priceToCoordinate: () => 150 },
    requestUpdate() {},
  } as unknown as SeriesAttachedParameter<Time>);
  const events: LiquidationEvent[] = [
    { type: "liquidation", provider: "binance", environment: "live", symbol: "BTCUSDT", exchange: "BINANCE", timestamp: 60_000, sequence: 1, side: "sell", quantity: 0.01, averagePrice: 90_000 }, // $900 (filtered)
    { type: "liquidation", provider: "binance", environment: "live", symbol: "BTCUSDT", exchange: "BINANCE", timestamp: 60_000, sequence: 2, side: "buy", quantity: 2, averagePrice: 90_000 }, // $180K (shown)
  ];
  prim.setLiquidations(events, { minimumNotional: 10_000 }, "1m");
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {},
    fill() { fills++; },
    fillText(s: string) { labels.push(s); },
  };
  prim.draw({ useMediaCoordinateSpace: (fn: (s: unknown) => void) => fn({ context: ctx, mediaSize: { width: 400, height: 300 } }) } as never);
  assert.equal(fills, 1);
  assert.deepEqual(labels, ["LIQ $180K"]);
});

test("DesktopMarketDataProvider dispatches liquidation and derivatives frames", () => {
  const provider = new DesktopMarketDataProvider("binance");
  const received: unknown[] = [];
  (provider as any).listeners.set("BTCUSDT", new Set([(ev: unknown) => received.push(ev)]));
  const now = Date.now();
  (provider as any).handleFrame("BTCUSDT", {
    kind: "liquidation", venue: "binance", symbol: "BTCUSDT", side: "sell", price: 95_000, qty: 2, notionalUsd: 190_000, tsMs: now,
  }, 0, 0);
  (provider as any).handleFrame("BTCUSDT", {
    kind: "derivatives", venue: "binance", symbol: "BTCUSDT", markPrice: 95_100, fundingRate: 0.0001, openInterest: 84_500, tsMs: now,
  }, 0, 0);
  assert.equal((received[0] as any)?.type, "liquidation");
  assert.equal((received[0] as any)?.averagePrice, 95_000);
  assert.equal((received[1] as any)?.type, "derivatives");
  assert.equal((received[1] as any)?.openInterest, 84_500);
  assert.equal((received[1] as any)?.fundingRate, 0.0001);
});
