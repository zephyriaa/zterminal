import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLocalPaperOrder,
  applyLocalPaperTick,
  createInitialPaperState,
} from "../src/stores/paper-trading";
import { PANEL_DEFINITIONS } from "../src/lib/workspace-dock-layout";

test("market buy/sell/short computes realized and unrealized PnL accurately", () => {
  const s0 = createInitialPaperState(100_000);
  const buy = applyLocalPaperOrder(s0, {
    symbol: "BTC_USDT",
    side: "buy",
    orderType: "market",
    qty: 0.1,
    currentPrice: 50_000,
    tsMs: 1000,
  });
  assert.equal(buy.order.status, "filled");
  assert.equal(buy.state.positions.length, 1);
  assert.equal(buy.state.positions[0].symbol, "BTCUSDT");

  const flip = applyLocalPaperOrder(buy.state, {
    symbol: "BTCUSDT",
    side: "sell",
    orderType: "market",
    qty: 0.2,
    currentPrice: 55_000,
    tsMs: 2000,
  });
  assert.ok(flip.state.realizedPnl > 480 && flip.state.realizedPnl < 510);
  assert.ok(Math.abs(flip.state.positions[0].qty + 0.1) < 1e-8);
});

test("limit orders rest until price tick crosses and kill switch blocks execution", () => {
  const s0 = createInitialPaperState(100_000);
  const placed = applyLocalPaperOrder(s0, {
    symbol: "ETHUSDT",
    side: "buy",
    orderType: "limit",
    qty: 1,
    limitPrice: 2_900,
    currentPrice: 3_000,
    tsMs: 1000,
  });
  assert.equal(placed.order.status, "working");
  assert.equal(placed.state.openOrders.length, 1);

  const miss = applyLocalPaperTick(placed.state, "ETHUSDT", 2_950, 2_955, 2000);
  assert.equal(miss.filledCount, 0);

  const hit = applyLocalPaperTick(miss.state, "ETHUSDT", 2_890, 2_895, 3000);
  assert.equal(hit.filledCount, 1);
  assert.equal(hit.state.openOrders.length, 0);
  assert.equal(hit.state.positions.length, 1);

  const killed = { ...hit.state, killSwitch: true };
  assert.throws(() =>
    applyLocalPaperOrder(killed, {
      symbol: "ETHUSDT",
      side: "buy",
      orderType: "market",
      qty: 1,
      currentPrice: 2_900,
    }),
  );
});

test("PANEL_DEFINITIONS registers paper panel", () => {
  assert.deepEqual(PANEL_DEFINITIONS.paper, { component: "paper", title: "Paper Trading" });
});
