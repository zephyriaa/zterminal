import assert from "node:assert/strict";
import test from "node:test";
import {
  appendOptionPrint,
  inferOptionsUnderlying,
  parseDeribitOptionTrade,
  summarizeOptionFlow,
} from "../src/lib/gex/options-flow-classifier";
import { OptionsFlowPrimitive } from "../src/lib/chart/overlays/options-flow-primitive";
import { DEFAULT_OPTIONS_FLOW_SETTINGS } from "../src/lib/chart/overlays/contracts";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";

test("inferOptionsUnderlying maps BTC and ETH symbols cleanly", () => {
  assert.equal(inferOptionsUnderlying("BTCUSDT"), "BTC");
  assert.equal(inferOptionsUnderlying("BTC_USDT"), "BTC");
  assert.equal(inferOptionsUnderlying("ETH-USDT-SWAP"), "ETH");
  assert.equal(inferOptionsUnderlying("SOLUSDT"), null);
});

test("parseDeribitOptionTrade classifies block, sweep burst, sentiment, and moneyness", () => {
  const block = parseDeribitOptionTrade({
    trade_id: "BLK-1",
    instrument_name: "BTC-27MAR27-100000-C",
    direction: "buy",
    amount: 10,
    price: 0.05,
    index_price: 95_000,
    iv: 62,
    timestamp: 1_760_000_000_000,
    block_trade_id: "B99",
  });
  assert.ok(block);
  assert.equal(block.isBlock, true);
  assert.equal(block.sentiment, "bullish");
  assert.equal(block.moneyness, "OTM");
  assert.equal(block.premiumUsd, 47_500);

  let prints = [block];
  for (let i = 0; i < 3; i++) {
    const p = parseDeribitOptionTrade({
      trade_id: `SWP-${i}`,
      instrument_name: "BTC-27MAR27-95000-P",
      direction: "buy",
      amount: 2,
      price: 0.06,
      index_price: 95_000,
      iv: 60,
      timestamp: 1_760_000_001_000 + i * 100,
    })!;
    prints = appendOptionPrint(prints, p);
  }
  assert.equal(prints.at(-1)?.isSweep, true);
  assert.equal(prints.at(-1)?.sentiment, "bearish");
  assert.equal(prints.at(-1)?.moneyness, "ATM");

  const summary = summarizeOptionFlow("BTC", prints);
  assert.equal(summary.blockCount, 1);
  assert.equal(summary.sweepCount, 1);
});

test("OptionsFlowPrimitive filters by minimumPremiumUsd and blocksOnly with hitTest", () => {
  const prim = new OptionsFlowPrimitive();
  prim.attached({
    chart: { timeScale: () => ({ timeToCoordinate: () => 200 }) },
    series: { priceToCoordinate: () => 150 },
    requestUpdate() {},
  } as unknown as SeriesAttachedParameter<Time>);
  const block = parseDeribitOptionTrade({
    trade_id: "P1", instrument_name: "BTC-27MAR27-100000-C", direction: "buy",
    amount: 20, price: 0.05, index_price: 95_000, iv: 60, timestamp: 60_000, block_trade_id: "B1",
  })!;
  const retail = parseDeribitOptionTrade({
    trade_id: "P2", instrument_name: "BTC-27MAR27-100000-C", direction: "buy",
    amount: 0.1, price: 0.05, index_price: 95_000, iv: 60, timestamp: 60_000,
  })!;
  prim.setPrints([block, retail], { ...DEFAULT_OPTIONS_FLOW_SETTINGS, minimumPremiumUsd: 50_000, blocksOnly: true }, "1m");
  assert.ok(prim.hitTest(200, 132) !== null);
});
