import assert from "node:assert/strict";
import test from "node:test";
import { classifySeriesDelta, type SeriesRenderMeta } from "../src/lib/chart/streaming-delta";
import type { Bar } from "../src/lib/market/types";

const makeBars = (count: number, start = 1_700_000_000_000, step = 60_000): Bar[] =>
  Array.from({ length: count }, (_, i) => ({
    t: start + i * step,
    o: 100 + i,
    h: 101 + i,
    l: 99 + i,
    c: 100.5 + i,
    v: 10 + i,
  }));

test("classifySeriesDelta distinguishes reset, noop, update, and append transitions", () => {
  const baseBars = makeBars(5);
  const key = "binance:BTCUSDT:1m:candles:style1";

  // Null prevMeta or empty nextBars => reset
  assert.equal(classifySeriesDelta(null, baseBars, key), "reset");
  const meta: SeriesRenderMeta = {
    key,
    length: baseBars.length,
    firstT: baseBars[0].t,
    lastT: baseBars.at(-1)!.t,
    lastBarSignature: `${baseBars.at(-1)!.o}:${baseBars.at(-1)!.h}:${baseBars.at(-1)!.l}:${baseBars.at(-1)!.c}:${baseBars.at(-1)!.v}`,
  };
  assert.equal(classifySeriesDelta(meta, [], key), "reset");

  // Identical bars => noop
  assert.equal(classifySeriesDelta(meta, baseBars, key), "noop");

  // Key change (symbol/tf/chartType/style) => reset
  assert.equal(classifySeriesDelta(meta, baseBars, "binance:ETHUSDT:1m:candles:style1"), "reset");

  // Same-timestamp live tick => update
  const updatedBars = baseBars.map((b, i) => i === baseBars.length - 1 ? { ...b, c: b.c + 2, h: b.h + 2, v: b.v + 5 } : b);
  assert.equal(classifySeriesDelta(meta, updatedBars, key), "update");

  // New candle appended => append
  const appendedBars = makeBars(6);
  assert.equal(classifySeriesDelta(meta, appendedBars, key), "append");

  // History prepend or jump => reset
  const prependedBars = [{ ...baseBars[0], t: baseBars[0].t - 60_000 }, ...baseBars];
  assert.equal(classifySeriesDelta(meta, prependedBars, key), "reset");
  assert.equal(classifySeriesDelta(meta, makeBars(7), key), "reset");
});

test("getPendingIndicatorCatchupSlices returns tail slices for concurrent update/append during async reset", async () => {
  const { getPendingIndicatorCatchupSlices } = await import("../src/lib/chart/streaming-delta");
  const resetBars = makeBars(5);
  assert.deepEqual(getPendingIndicatorCatchupSlices(resetBars, resetBars), []);

  const updated = resetBars.map((b, i) => (i === 4 ? { ...b, c: b.c + 5 } : b));
  const updateSlices = getPendingIndicatorCatchupSlices(resetBars, updated);
  assert.equal(updateSlices.length, 1);
  assert.equal(updateSlices[0].at(-1)?.c, updated[4].c);

  const appended = [...updated, { t: resetBars[4].t + 60_000, o: 110, h: 112, l: 109, c: 111, v: 20 }];
  const appendSlices = getPendingIndicatorCatchupSlices(resetBars, appended);
  assert.equal(appendSlices.length, 2);
  assert.equal(appendSlices[0].length, 5);
  assert.equal(appendSlices[1].length, 6);
});
