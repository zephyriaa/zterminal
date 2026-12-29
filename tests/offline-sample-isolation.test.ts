import assert from "node:assert/strict";
import test from "node:test";
import { shouldFetchCatalogue } from "../src/hooks/use-contract-catalog";
import { resolveMarketStreamEnabled } from "../src/hooks/use-market-stream";
import {
  formatCatalogueError,
  formatPickerTriggerState,
} from "../src/lib/market/picker-labels";
import { useResearch } from "../src/stores/research";
import { getSampleResearchResult } from "../src/lib/workspaces/sample-workspace";

test("offline sample archive disables market stream by default and re-enables on explicit live switch", () => {
  assert.equal(resolveMarketStreamEnabled(true, undefined), false);
  assert.equal(resolveMarketStreamEnabled(false, undefined), true);
  assert.equal(resolveMarketStreamEnabled(true, true), true);
  assert.equal(resolveMarketStreamEnabled(false, false), false);

  useResearch.setState({ chartResult: getSampleResearchResult() });
  assert.equal(resolveMarketStreamEnabled(Boolean(useResearch.getState().chartResult), undefined), false);
  useResearch.setState({ chartResult: null });
  assert.equal(resolveMarketStreamEnabled(Boolean(useResearch.getState().chartResult), undefined), true);
});

test("catalogue fetching is gated when disabled or offline archived", () => {
  assert.equal(shouldFetchCatalogue({ enabled: false }), false);
  assert.equal(shouldFetchCatalogue({ enabled: true }), true);
  assert.equal(shouldFetchCatalogue(undefined), true);
});

test("picker trigger never shows 4 Venues or Aggregated in offline sample or empty failed catalogue", () => {
  const archived = formatPickerTriggerState({
    symbol: "BTCUSDT",
    aggregated: true,
    archivedSymbol: "BTC_USDT",
    contractCount: 0,
    loading: false,
  });
  assert.doesNotMatch(archived.text, /Aggregated/i);
  assert.equal(archived.badge, "Sample Archive");
  assert.notEqual(archived.badge, "4 Venues");

  const emptyLive = formatPickerTriggerState({
    symbol: "BTCUSDT",
    aggregated: true,
    archivedSymbol: null,
    contractCount: 0,
    loading: false,
  });
  assert.equal(emptyLive.badge, "Catalog unavailable");

  const loadedLive = formatPickerTriggerState({
    symbol: "BTCUSDT",
    aggregated: true,
    archivedSymbol: null,
    contractCount: 120,
    loading: false,
    catalogueChecked: true,
  });
  assert.match(loadedLive.text, /Aggregated/);
  assert.equal(loadedLive.badge, "4 Venues");

  const closedUnfetchedLive = formatPickerTriggerState({
    symbol: "BTCUSDT",
    aggregated: true,
    archivedSymbol: null,
    contractCount: 0,
    loading: false,
    catalogueChecked: false,
  });
  assert.match(closedUnfetchedLive.text, /Aggregated/);
  assert.equal(closedUnfetchedLive.badge, "4 Venues");
});

test("catalogue errors sanitize raw Failed to fetch messages", () => {
  assert.doesNotMatch(formatCatalogueError("Failed to fetch"), /Failed to fetch/i);
  assert.match(formatCatalogueError("Failed to fetch"), /unavailable/i);
  assert.doesNotMatch(formatCatalogueError("TypeError: Failed to fetch"), /Failed to fetch/i);
  assert.equal(formatCatalogueError("Rate limited by venue"), "Rate limited by venue");
});
