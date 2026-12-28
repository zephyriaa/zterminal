import test from "node:test";
import assert from "node:assert/strict";
import { normalizeHyperliquidCoin } from "../src/lib/market/hyperliquid";
import {
  applyLinkedSymbol,
  applyLinkedTimeframe,
  nextLinkGroup,
  type ChartPaneConfig,
} from "../src/stores/multi-chart";
import { presetToFilter, sortScreenerRows } from "../src/components/terminal/docking/screener-panel";
import { PANEL_DEFINITIONS } from "../src/lib/workspace-dock-layout";
import type { ScreenerRowNative } from "../src/lib/desktop/runtime";

test("normalizeHyperliquidCoin extracts clean base coin tickers", () => {
  assert.equal(normalizeHyperliquidCoin("BTCUSDT"), "BTC");
  assert.equal(normalizeHyperliquidCoin("eth_usdt"), "ETH");
  assert.equal(normalizeHyperliquidCoin("SOL-USD-SWAP"), "SOL");
  assert.equal(normalizeHyperliquidCoin("HYPERLIQUID:HYPE"), "HYPE");
  assert.equal(normalizeHyperliquidCoin("!!!"), null);
});

test("multi-chart link groups propagate symbols across matching colors and respect syncTimeframe", () => {
  const panes: ChartPaneConfig[] = [
    { id: "pane-0", symbol: "BTCUSDT", timeframe: "5m", chartType: "candles", linkGroup: "blue" },
    { id: "pane-1", symbol: "BTCUSDT", timeframe: "15m", chartType: "candles", linkGroup: "blue" },
    { id: "pane-2", symbol: "SOLUSDT", timeframe: "1h", chartType: "candles", linkGroup: "violet" },
    { id: "pane-3", symbol: "ETHUSDT", timeframe: "4h", chartType: "candles", linkGroup: "none" },
  ];

  // Blue group symbol change updates panes 0 & 1 only.
  const afterSym = applyLinkedSymbol(panes, 0, "AVAXUSDT", false);
  assert.equal(afterSym[0].symbol, "AVAXUSDT");
  assert.equal(afterSym[1].symbol, "AVAXUSDT");
  assert.equal(afterSym[2].symbol, "SOLUSDT");
  assert.equal(afterSym[3].symbol, "ETHUSDT");

  // Unlinked pane changes only itself when syncSymbol is off.
  const afterUnlinked = applyLinkedSymbol(panes, 3, "DOGEUSDT", false);
  assert.equal(afterUnlinked[3].symbol, "DOGEUSDT");
  assert.equal(afterUnlinked[0].symbol, "BTCUSDT");

  // Timeframe stays independent unless syncTimeframe is enabled.
  const tfOff = applyLinkedTimeframe(panes, 0, "1h", false);
  assert.equal(tfOff[0].timeframe, "1h");
  assert.equal(tfOff[1].timeframe, "15m");

  const tfOn = applyLinkedTimeframe(panes, 0, "4h", true);
  assert.equal(tfOn[0].timeframe, "4h");
  assert.equal(tfOn[1].timeframe, "4h");
  assert.equal(tfOn[2].timeframe, "1h");

  assert.equal(nextLinkGroup("none"), "blue");
  assert.equal(nextLinkGroup("amber"), "none");
});

test("screener presets and sorting helpers behave deterministically", () => {
  assert.equal(presetToFilter("squeeze").minAbsFundingApr, 25);
  assert.equal(presetToFilter("oversold").rsiMax, 35);

  const sample: ScreenerRowNative[] = [
    { venue: "hyperliquid", symbol: "BTC", price: 95_000, change24hPct: 2, volume24hUsd: 100, fundingAprPct: 10, trend: "bullish", signal: "Neutral" },
    { venue: "binance", symbol: "ETHUSDT", price: 3_400, change24hPct: 5, volume24hUsd: 300, fundingAprPct: -50, trend: "bullish", signal: "Funding Squeeze" },
  ];
  assert.equal(sortScreenerRows(sample, "volume24hUsd", true)[0].symbol, "ETHUSDT");
  assert.equal(sortScreenerRows(sample, "absFundingApr", true)[0].symbol, "ETHUSDT");
  assert.equal(sortScreenerRows(sample, "price", true)[0].symbol, "BTC");
});

test("PANEL_DEFINITIONS registers screener panel", () => {
  assert.deepEqual(PANEL_DEFINITIONS.screener, { component: "screener", title: "Market Screener" });
});
