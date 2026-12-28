import assert from "node:assert/strict";
import test from "node:test";
import type { Channel } from "@tauri-apps/api/core";
import type { EconomicCalendarResponse } from "../src/lib/economic-calendar/types";
import { OrderFlowSession } from "../src/lib/market/order-flow-session";
import { registerRuntimeContracts } from "../src/lib/market/contracts";
import type { Bar, TradeEvent } from "../src/lib/market/types";
import { createStudy } from "../src/lib/indicator-library";

interface MockInvokeCall {
  cmd: string;
  args: Record<string, unknown> | undefined;
}

function installTauriMock(handler: (cmd: string, args: Record<string, unknown> | undefined, deliver: (channelRef: unknown, message: unknown, index?: number) => void) => unknown) {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const callbacks = new Map<number, (payload: unknown) => void>();
  const calls: MockInvokeCall[] = [];
  let nextId = 1;

  const deliver = (channelRef: unknown, message: unknown, index = 0) => {
    const serialized = typeof channelRef === "string"
      ? channelRef
      : typeof (channelRef as Channel<unknown>)?.toJSON === "function"
        ? (channelRef as Channel<unknown>).toJSON()
        : "";
    const match = /^__CHANNEL__:(\d+)$/.exec(serialized);
    assert.ok(match, `Expected serialized Channel reference, got ${String(channelRef)}`);
    const cb = callbacks.get(Number(match[1]));
    assert.ok(cb, `Missing registered callback for channel ${match[1]}`);
    cb({ index, message });
  };

  const tauriInternals = {
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      return handler(cmd, args, deliver);
    },
    transformCallback: (cb: (payload: unknown) => void) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => {
      callbacks.delete(id);
    },
  };

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: tauriInternals,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });

  return {
    calls,
    callbacks,
    restore() {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    },
  };
}

test("runtime.ts guards non-Tauri calls and wires M1 IPC commands + Channel in Tauri mode", async () => {
  const runtime = await import("../src/lib/desktop/runtime");
  assert.equal(runtime.isTauriRuntime(), false);
  assert.equal(await runtime.streamMarketData({ venue: "binance", symbol: "BTCUSDT" }, () => {}), null);
  assert.equal(await runtime.stopMarketStream({ venue: "binance", symbol: "BTCUSDT" }), null);
  assert.equal(await runtime.computeDeribitGexProfileNative({ currency: "BTC" }), null);
  assert.equal(await runtime.fetchAndComputeDeribitGexNative({ currency: "BTC" }), null);
  assert.equal(await runtime.computeIndicatorsNative({ bars: [], specs: [] }), null);
  assert.equal(await runtime.computeVolumeProfileNative({ bars: [] }), null);
  assert.equal(await runtime.computeOrderFlowNative({ trades: [] }), null);

  const receivedFrames: unknown[] = [];
  const mock = installTauriMock((cmd, args, deliver) => {
    if (cmd === "stream_market_data") {
      deliver(args?.onEvent, { kind: "status", venue: "binance", symbol: "BTCUSDT", state: "connected" }, 0);
      deliver(args?.onEvent, { kind: "trade", venue: "binance", symbol: "BTCUSDT", price: 100_000, qty: 0.5, isBuyerMaker: false, tsMs: 1_700_000_000_000 }, 1);
      return undefined;
    }
    if (cmd === "stop_market_stream") return 1;
    if (cmd === "fetch_and_compute_deribit_gex") {
      return {
        currency: "BTC",
        spotPrice: 95000,
        totalNetGex: 1200000,
        callWallStrike: 100000,
        putWallStrike: 90000,
        gammaFlipPrice: 94500,
        zeroGammaZone: { low: 94000, high: 95000 },
        strikes: [{ strike: 95000, callGex: 800000, putGex: -200000, netGex: 600000, callOi: 100, putOi: 80 }],
        contractCount: 12,
        fetchedAtMs: 1_700_000_000_000,
        totalCallGex: 800000,
        totalPutGex: -200000,
        totalGrossGamma: 1000000,
        dealerConvention: "DEALER_LONG_CALLS_SHORT_PUTS",
      };
    }
    if (cmd === "compute_indicators") {
      return { results: [{ id: "s1", points: [{ time: 1000, value: 101 }] }] };
    }
    if (cmd === "compute_volume_profile") {
      return { poc: 100, vah: 102, val: 98, totalVolume: 50, rows: [{ price: 100, low: 99, high: 101, volume: 50, buyVolume: 30, sellVolume: 20 }] };
    }
    if (cmd === "compute_order_flow") {
      return { totalBuyVol: 2, totalSellVol: 1, delta: 1, cvdSeries: [{ timestamp: 1000, endTimestamp: 2000, buyVolume: 2, sellVolume: 1, delta: 1, tradeCount: 2, value: 1 }], bigTrades: [], absorptionSignals: [] };
    }
    return null;
  });

  try {
    assert.equal(runtime.isTauriRuntime(), true);
    const channel = await runtime.streamMarketData(
      { venue: "binance", symbol: "BTCUSDT", interval: "1m", decodeInRust: true },
      frame => receivedFrames.push(frame),
    );
    assert.ok(channel);
    assert.equal(receivedFrames.length, 2);
    assert.equal((receivedFrames[1] as { kind: string }).kind, "trade");
    assert.equal(mock.calls[0].args?.decodeInRust, true);

    assert.equal(await runtime.stopMarketStream({ venue: "binance", symbol: "BTCUSDT" }), 1);

    const gex = await runtime.fetchAndComputeDeribitGexNative({
      currency: "BTC",
      maxDteDays: 30,
      convention: "DEALER_LONG_CALLS_SHORT_PUTS",
    });
    assert.equal(gex?.spotPrice, 95000);
    assert.equal(mock.calls.at(-1)?.args?.maxDteDays, 30);

    const ind = await runtime.computeIndicatorsNative({
      bars: [{ time: 1000, open: 100, high: 102, low: 99, close: 101, volume: 10 }],
      specs: [{ id: "s1", kind: "vwap", period: 14, params: { utcOffsetMinutes: 0 } }],
    });
    assert.equal(ind?.results[0]?.points[0]?.value, 101);
    assert.equal((mock.calls.at(-1)?.args?.specs as Array<{ params?: { utcOffsetMinutes?: number } }>)[0]?.params?.utcOffsetMinutes, 0);

    const vp = await runtime.computeVolumeProfileNative({
      bars: [{ time: 1000, open: 100, high: 102, low: 99, close: 101, volume: 10 }],
      valueAreaPct: 0.7,
    });
    assert.equal(vp?.poc, 100);
    assert.equal(mock.calls.at(-1)?.args?.valueAreaPct, 0.7);

    const of = await runtime.computeOrderFlowNative({
      trades: [{ price: 100, qty: 2, isBuyerMaker: false, tsMs: 1000 }],
      bigTradeUsdThreshold: 50_000,
    });
    assert.equal(of?.delta, 1);
    assert.equal(mock.calls.at(-1)?.args?.bigTradeUsdThreshold, 50_000);
  } finally {
    mock.restore();
  }
});

test("DesktopMarketDataProvider emits monotonic trades, BBO quotes, contract multipliers, feeds OrderFlowSession, excludes coinbase, and stops stream", async () => {
  registerRuntimeContracts([
    {
      root: "BTC",
      symbol: "BTC_USDT",
      description: "Bitcoin Gate",
      exchange: "GATEIO",
      product: "perpetual",
      tickSize: 0.1,
      tickValue: 0.1,
      multiplier: 0.0001,
      currency: "USDT",
      session: "crypto",
      supportsDepth: true,
      supportsMBO: false,
      verified: true,
    },
    {
      root: "BTC",
      symbol: "BTC-USDT-SWAP",
      description: "Bitcoin OKX",
      exchange: "OKX",
      product: "perpetual",
      tickSize: 0.1,
      tickValue: 0.1,
      multiplier: 0.01,
      currency: "USDT",
      session: "crypto",
      supportsDepth: true,
      supportsMBO: false,
      verified: true,
    },
  ]);

  const { DesktopMarketDataProvider } = await import("../src/lib/market/desktop-stream");
  const { shouldUseDesktopMarketStream } = await import("../src/hooks/use-market-stream");

  assert.throws(() => new DesktopMarketDataProvider("coinbase" as never), /coinbase/i);
  assert.equal(shouldUseDesktopMarketStream("coinbase"), false);
  assert.equal(shouldUseDesktopMarketStream("binance"), false);

  let frameIndex = 0;
  let activeChannel: unknown;
  const mock = installTauriMock((cmd, args, deliver) => {
    if (cmd === "stream_market_data") {
      activeChannel = args?.onEvent;
      const venue = String(args?.venue);
      const symbol = String(args?.symbol);
      const now = Date.now();
      deliver(activeChannel, { kind: "status", venue, symbol, state: "connected" }, frameIndex++);
      deliver(activeChannel, { kind: "trade", venue, symbol, price: 95000, qty: 10, isBuyerMaker: false, tsMs: now - 20 }, frameIndex++);
      deliver(activeChannel, { kind: "trade", venue, symbol, price: 95005, qty: 5, isBuyerMaker: true, tsMs: now - 10 }, frameIndex++);
      deliver(activeChannel, {
        kind: "book",
        venue,
        symbol,
        bids: [[95000, 12], [94990, 20]],
        asks: [[95010, 8], [95020, 15]],
        tsMs: now,
      }, frameIndex++);
      return undefined;
    }
    if (cmd === "stop_market_stream") return 1;
    return null;
  });

  try {
    assert.equal(shouldUseDesktopMarketStream("binance"), true);
    assert.equal(shouldUseDesktopMarketStream("gateio"), true);
    assert.equal(shouldUseDesktopMarketStream("bybit"), true);
    assert.equal(shouldUseDesktopMarketStream("okx"), true);
    assert.equal(shouldUseDesktopMarketStream("coinbase"), false);

    const provider = new DesktopMarketDataProvider("gateio");
    const events: unknown[] = [];
    const session = new OrderFlowSession("gateio", "BTC_USDT", "live");
    const states: string[] = [];
    const stopState = provider.onState(s => states.push(s.state));
    const unsub1 = provider.subscribe("BTC_USDT", event => {
      events.push(event);
      if (!("type" in event)) {
        session.updateHealth(event);
      } else if (event.type === "trade") {
        session.pushTrade(event);
      } else if (event.type === "depth") {
        session.pushDepth(event);
      }
    });
    const unsub2 = provider.subscribe("BTC_USDT", () => {});

    // Wait one microtask turn for dynamic import + invoke to resolve
    await new Promise(resolve => setTimeout(resolve, 25));

    const trades = events.filter((e): e is TradeEvent => typeof e === "object" && e !== null && "type" in e && (e as { type: string }).type === "trade");
    const quotes = events.filter((e): e is { type: string; bid: number; ask: number } => typeof e === "object" && e !== null && "type" in e && (e as { type: string }).type === "quote");
    const depths = events.filter((e): e is { type: string; sequence: number } => typeof e === "object" && e !== null && "type" in e && (e as { type: string }).type === "depth");

    assert.equal(trades.length, 2);
    assert.ok(trades[1].sequence > trades[0].sequence, "Trade sequences must increase monotonically");
    assert.equal(trades[0].quantityUnit, "contracts");
    assert.equal(trades[0].contractMultiplier, 0.0001);
    assert.equal(trades[0].side, "buy");
    assert.equal(trades[1].side, "sell");
    assert.equal(quotes.length, 1);
    assert.equal(quotes[0].bid, 95000);
    assert.equal(quotes[0].ask, 95010);
    assert.equal(depths.length, 1);
    assert.equal(session.trades.length, 2);
    assert.ok(session.depth);
    assert.equal(provider.health("BTC_USDT").state, "LIVE");
    assert.ok(states.includes("connected"));

    // Unsubscribing first subscriber must NOT stop the Rust stream
    unsub1();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(mock.calls.filter(c => c.cmd === "stop_market_stream").length, 0);

    // Last unsubscribe MUST call stop_market_stream
    unsub2();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(mock.calls.filter(c => c.cmd === "stop_market_stream").length, 1);
    stopState();
  } finally {
    mock.restore();
  }
});

test("EconomicCalendarResponse tolerates null Option<String> fields from Rust IPC", () => {
  const payload: EconomicCalendarResponse = {
    events: [
      {
        id: "bls:USD:cpi:2026-09-17T12:30:00.000Z",
        title: "Consumer Price Index",
        country: null,
        currency: "USD",
        scheduledAt: "2026-09-17T12:30:00.000Z",
        actual: null,
        forecast: null,
        previous: null,
        revised: null,
        impact: "high",
        status: "scheduled",
        source: "BLS",
        sourceUrl: null,
        providerEventId: null,
      },
    ],
    providers: [
      {
        id: "bls",
        label: "BLS",
        status: "healthy",
        message: null,
        lastUpdated: null,
      },
    ],
    from: "2026-09-14",
    to: "2026-09-21",
    cachedAt: "2026-09-14T00:00:00Z",
    isStale: false,
  };
  assert.equal(payload.events[0].country, null);
  assert.equal(payload.providers[0].message, null);
});

test("mapNativeGexProfile and desktop fetchNativeGexProfile map Rust DeribitGexProfile without browser fetch", async () => {
  const { mapNativeGexProfile, fetchNativeGexProfile } = await import("../src/lib/gex/deribit-adapter");
  const mock = installTauriMock((cmd) => {
    if (cmd === "fetch_and_compute_deribit_gex") {
      return {
        currency: "ETH",
        spotPrice: 3200,
        totalNetGex: -450000,
        callWallStrike: 3500,
        putWallStrike: 3000,
        gammaFlipPrice: 3180,
        zeroGammaZone: { low: 3150, high: 3200 },
        strikes: [
          { strike: 3000, callGex: 10000, putGex: 300000, netGex: -290000, callOi: 120, putOi: 540 },
          { strike: 3500, callGex: 400000, putGex: 20000, netGex: 380000, callOi: 800, putOi: 50 },
        ],
        contractCount: 40,
        fetchedAtMs: 1_700_000_000_000,
        totalCallGex: 410000,
        totalPutGex: 320000,
        totalGrossGamma: 730000,
        dealerConvention: "DEALER_LONG_CALLS_SHORT_PUTS",
      };
    }
    return null;
  });

  const origFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("Browser fetch must not run on desktop GEX path");
  }) as typeof fetch;

  try {
    const profile = await fetchNativeGexProfile("ETH", "DEALER_LONG_CALLS_SHORT_PUTS");
    assert.ok(profile);
    assert.equal(fetchCalled, false);
    assert.equal(profile.underlying, "ETH");
    assert.equal(profile.indexPrice, 3200);
    assert.equal(profile.gammaFlip, 3180);
    assert.equal(profile.netGex, -450000);
    assert.equal(profile.callOiWall, 3500);
    assert.equal(profile.putOiWall, 3000);
    assert.equal(profile.strikes[0].callOI, 120);
    assert.equal(profile.strikes[0].putOI, 540);
    assert.equal(profile.strikes[0].grossGamma, 310000);
    assert.equal(profile.isEstimate, true);
    assert.equal(profile.health, "LIVE");

    const empty = mapNativeGexProfile({
      currency: "BTC",
      spotPrice: 0,
      totalNetGex: 0,
      callWallStrike: 0,
      putWallStrike: 0,
      gammaFlipPrice: null,
      zeroGammaZone: null,
      strikes: [],
      contractCount: 0,
      fetchedAtMs: 0,
      totalCallGex: 0,
      totalPutGex: 0,
      totalGrossGamma: 0,
      dealerConvention: "DEALER_LONG_CALLS_SHORT_PUTS",
    });
    assert.equal(empty.health, "UNAVAILABLE");
  } finally {
    globalThis.fetch = origFetch;
    mock.restore();
  }
});

test("evaluateIndicatorsAsync, computeVolumeProfileAsync, and calculateCVDAsync route to Rust in Tauri and fall back to JS", async () => {
  const { evaluateIndicatorsAsync, evaluateIndicator } = await import("../src/lib/chart/indicators/evaluators");
  const { computeVolumeProfileAsync, buildVolumeProfile } = await import("../src/domain/analytics/market");
  const { calculateCVDAsync, calculateCVD } = await import("../src/lib/market/order-flow");

  const bars: Bar[] = Array.from({ length: 10 }, (_, i) => ({
    t: Date.UTC(2025, 2, 9, 4 + i, 0),
    o: 100 + i,
    h: 105 + i,
    l: 99 + i,
    c: 102 + i,
    v: 10 + i,
  }));
  const trades: TradeEvent[] = Array.from({ length: 80 }, (_, i) => ({
    type: "trade",
    provider: "binance",
    environment: "live",
    exchange: "BINANCE",
    symbol: "BTCUSDT",
    timestamp: 1_700_000_000_000 + i * 500,
    sequence: i + 1,
    price: 100 + (i % 5),
    quantity: 1 + (i % 3),
    side: i % 2 === 0 ? "buy" : "sell",
    quantityUnit: "base",
  }));

  const smaStudy = createStudy("sma20", "sma-1");
  smaStudy.inputs.length = 3;
  const vwapStudy = createStudy("vwap", "vwap-1");

  // Browser fallback (non-Tauri)
  const fallbackInd = await evaluateIndicatorsAsync([smaStudy, vwapStudy], bars, "America/New_York");
  assert.deepEqual(fallbackInd.get("sma-1"), evaluateIndicator(smaStudy, bars, "America/New_York"));
  const fallbackVp = await computeVolumeProfileAsync(bars, 1);
  assert.deepEqual(fallbackVp, buildVolumeProfile(bars, 1));
  const fallbackCvd = await calculateCVDAsync(trades, 1000);
  assert.deepEqual(fallbackCvd, calculateCVD(trades, 1000));

  // Tauri native path
  const mock = installTauriMock((cmd) => {
    if (cmd === "compute_indicators") {
      return {
        results: [
          {
            id: "sma-1",
            points: bars.map((b, idx) => ({ time: b.t, value: idx >= 2 ? 1000 + idx : null })),
          },
        ],
      };
    }
    if (cmd === "compute_volume_profile") {
      return {
        poc: 104,
        vah: 108,
        val: 101,
        totalVolume: 145,
        rows: [{ price: 104, low: 103.5, high: 104.5, volume: 145, buyVolume: 80, sellVolume: 65 }],
      };
    }
    if (cmd === "compute_order_flow") {
      return {
        totalBuyVol: 10,
        totalSellVol: 5,
        delta: 5,
        cvdSeries: [{ timestamp: 1_700_000_000_000, endTimestamp: 1_700_000_001_000, buyVolume: 10, sellVolume: 5, delta: 5, tradeCount: 2, value: 5 }],
        bigTrades: [],
        absorptionSignals: [],
      };
    }
    return null;
  });

  try {
    // DST timezone VWAP stays on JS DST evaluator while SMA routes to Rust
    const nativeInd = await evaluateIndicatorsAsync([smaStudy, vwapStudy], bars, "America/New_York");
    assert.equal(nativeInd.get("sma-1")?.[0]?.values[2], 1002);
    assert.deepEqual(nativeInd.get("vwap-1"), evaluateIndicator(vwapStudy, bars, "America/New_York"));
    assert.equal(mock.calls.filter(c => c.cmd === "compute_indicators").length, 1);

    const nativeVp = await computeVolumeProfileAsync(bars, 1);
    assert.equal(nativeVp?.pointOfControl, 104);
    assert.equal(nativeVp?.valueAreaHigh, 108);
    assert.equal(nativeVp?.valueAreaLow, 101);

    const nativeCvd = await calculateCVDAsync(trades, 1000);
    assert.equal(nativeCvd[0]?.value, 5);
  } finally {
    mock.restore();
  }
});

test("DesktopMarketDataProvider drops unverified gateio/okx trades before contract metadata resolves", async () => {
  const { DesktopMarketDataProvider } = await import("../src/lib/market/desktop-stream");
  const { DEFAULT_ORDER_FLOW_SETTINGS } = await import("../src/lib/market/order-flow-context");
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify([]), { status: 404 })) as typeof fetch;

  for (const [venue, symbol] of [["gateio", "UNVERIFIED_GATE_USDT"], ["okx", "UNVERIFIED-OKX-SWAP"]] as const) {
    let channelRef: unknown;
    const mock = installTauriMock((cmd, args) => {
      if (cmd === "stream_market_data") {
        channelRef = args?.onEvent;
        return undefined;
      }
      if (cmd === "stop_market_stream") return 1;
      return null;
    });

    try {
      const provider = new DesktopMarketDataProvider(venue);
      const session = new OrderFlowSession(venue, symbol, "live");
      const emittedTrades: TradeEvent[] = [];
      const unsub = provider.subscribe(symbol, event => {
        if ("type" in event && event.type === "trade") {
          emittedTrades.push(event);
          session.pushTrade(event);
        }
      });

      // Wait for stream_market_data invoke to register channelRef
      await new Promise(resolve => setTimeout(resolve, 15));
      const now = Date.now();
      // Push trade while contract multiplier is still unverified
      const deliver = (channelRef as { toJSON: () => string }).toJSON();
      const cbId = Number(/^__CHANNEL__:(\d+)$/.exec(deliver)![1]);
      mock.callbacks.get(cbId)!({
        index: 0,
        message: { kind: "trade", venue, symbol, price: 100, qty: 2, isBuyerMaker: false, tsMs: now },
      });

      assert.equal(emittedTrades.length, 0, `${venue} unverified trade must be dropped`);
      assert.doesNotThrow(() =>
        session.context({ ...DEFAULT_ORDER_FLOW_SETTINGS, layers: ["absorption"] }, 0.1, true, false, now + 50),
      );
      unsub();
    } finally {
      mock.restore();
    }
  }
  globalThis.fetch = origFetch;
});

test("DesktopMarketDataProvider ignores stale Channel frames across unsubscribe + resubscribe race", async () => {
  const { DesktopMarketDataProvider } = await import("../src/lib/market/desktop-stream");
  const deferredChannels: Array<{ resolve: () => void; channelRef: unknown }> = [];
  const mock = installTauriMock((cmd, args) => {
    if (cmd === "stream_market_data") {
      return new Promise<void>(resolve => {
        deferredChannels.push({ resolve, channelRef: args?.onEvent });
      });
    }
    if (cmd === "stop_market_stream") return 1;
    return null;
  });

  try {
    const provider = new DesktopMarketDataProvider("binance");
    const deliveredPrices: number[] = [];
    const unsub1 = provider.subscribe("ETHUSDT", event => {
      if ("type" in event && event.type === "trade") deliveredPrices.push(event.price);
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(deferredChannels.length, 1);

    // Unsubscribe before stream #1 promise resolves, then immediately resubscribe
    unsub1();
    const unsub2 = provider.subscribe("ETHUSDT", event => {
      if ("type" in event && event.type === "trade") deliveredPrices.push(event.price);
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(deferredChannels.length, 2);

    // Resolve stale channel #1 first, then active channel #2
    deferredChannels[0].resolve();
    deferredChannels[1].resolve();
    await new Promise(resolve => setTimeout(resolve, 15));

    const ch1Id = Number(/^__CHANNEL__:(\d+)$/.exec((deferredChannels[0].channelRef as { toJSON: () => string }).toJSON())![1]);
    const ch2Id = Number(/^__CHANNEL__:(\d+)$/.exec((deferredChannels[1].channelRef as { toJSON: () => string }).toJSON())![1]);
    const now = Date.now();
    mock.callbacks.get(ch1Id)?.({
      index: 0,
      message: { kind: "trade", venue: "binance", symbol: "ETHUSDT", price: 1111, qty: 1, isBuyerMaker: false, tsMs: now },
    });
    mock.callbacks.get(ch2Id)?.({
      index: 0,
      message: { kind: "trade", venue: "binance", symbol: "ETHUSDT", price: 2222, qty: 1, isBuyerMaker: false, tsMs: now + 1 },
    });

    assert.deepEqual(deliveredPrices, [2222], "Only active channel #2 frames should be delivered");
    unsub2();
  } finally {
    mock.restore();
  }
});

test("DesktopMarketDataProvider clamps book timestamps monotonically against exchange/local clock skew", async () => {
  const { DesktopMarketDataProvider } = await import("../src/lib/market/desktop-stream");
  let channelRef: unknown;
  const mock = installTauriMock((cmd, args) => {
    if (cmd === "stream_market_data") {
      channelRef = args?.onEvent;
      return undefined;
    }
    if (cmd === "stop_market_stream") return 1;
    return null;
  });

  try {
    const provider = new DesktopMarketDataProvider("binance");
    const session = new OrderFlowSession("binance", "BTCUSDT", "live");
    let depthError: unknown = null;
    const unsub = provider.subscribe("BTCUSDT", event => {
      if ("type" in event && event.type === "depth") {
        try {
          session.pushDepth(event);
        } catch (err) {
          depthError = err;
        }
      }
    });
    await new Promise(resolve => setTimeout(resolve, 15));

    const cbId = Number(/^__CHANNEL__:(\d+)$/.exec((channelRef as { toJSON: () => string }).toJSON())![1]);
    const cb = mock.callbacks.get(cbId)!;
    const now = Date.now();
    cb({
      index: 0,
      message: { kind: "book", venue: "binance", symbol: "BTCUSDT", bids: [[100, 1]], asks: [[101, 1]], tsMs: now },
    });
    // Subsequent delta with slightly earlier exchange tsMs must be clamped >= prev and not throw in OrderFlowSession
    cb({
      index: 1,
      message: { kind: "book", venue: "binance", symbol: "BTCUSDT", bids: [[100, 2]], asks: [[101, 1]], tsMs: now - 250 },
    });
    assert.equal(depthError, null);
    assert.ok(session.depth && session.depth.timestamp >= now);
    unsub();
  } finally {
    mock.restore();
  }
});
