import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PublicMarketDataProvider, normalizeSymbolForProvider, type StreamEvent } from "../src/lib/market/public-stream";
import { normalizeOkxInstrument } from "../src/lib/market/okx";
import { restoreCachedChartHistory } from "../src/lib/market/bar-cache";
import { fetchBarsDeduplicated } from "../src/lib/market/bars-dedup";
import { chartHistoryRange } from "../src/lib/market/chart-data";
import { registerRuntimeContracts } from "../src/lib/market/contracts";
import { OrderFlowSession } from "../src/lib/market/order-flow-session";
import { tradeNotional } from "../src/lib/market/trade-units";
import { capabilities, HelperError } from "../src/lib/local-research/client";
import { isPairingInfoUsable, resolveHelperConnectError } from "../src/stores/research";
import { formatDesktopError, notifyNativeAuthChanged } from "../src/lib/desktop/runtime";
import type { BarsResult, ContractMetadata, TradeEvent } from "../src/lib/market/types";

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }

  triggerOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  triggerMessage(payload: unknown) {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    this.onmessage?.({ data } as MessageEvent);
  }

  triggerClose() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }
}

test("OKX symbol normalization distinguishes WS swaps from normalized instrument ids", () => {
  assert.equal(normalizeSymbolForProvider("BTCUSDT", "okx"), "BTC-USDT-SWAP");
  assert.equal(normalizeSymbolForProvider("btc-usdt-swap", "okx"), "BTC-USDT-SWAP");
  assert.equal(normalizeOkxInstrument("BTCUSDT"), "BTC-USDT");
  assert.equal(normalizeOkxInstrument("btc-usdt-swap"), "BTC-USDT-SWAP");
});

test("restoreCachedChartHistory restores OKX swap bars with contract volume units", () => {
  const requestedTo = 1_764_201_600_000;
  const count = 2;
  const range = chartHistoryRange(requestedTo, count, "1m");
  assert.equal(range.expected, 2);

  const contract: ContractMetadata = {
    root: "BTC",
    symbol: "BTC-USDT-SWAP",
    description: "OKX BTC-USDT-SWAP Perpetual",
    exchange: "OKX",
    product: "perpetual",
    tickSize: 0.1,
    tickValue: 0.001,
    multiplier: 0.01,
    currency: "USDT",
    session: "crypto",
    supportsDepth: true,
    supportsMBO: false,
    verified: true,
  };

  const t1 = range.from;
  const t2 = range.from + 60_000;
  const cached: BarsResult = {
    symbol: "BTC-USDT-SWAP",
    canonicalSymbol: "BTCUSDT",
    nativeSymbol: "BTC-USDT-SWAP",
    selectedProvider: "okx",
    effectiveProvider: "okx",
    timeframe: "1m",
    bars: [
      { t: t1, o: 90000, h: 90050, l: 89980, c: 90020, v: 120 },
      { t: t2, o: 90020, h: 90080, l: 90010, c: 90060, v: 95 },
    ],
    requestedFrom: range.from,
    requestedTo,
    requestedCount: count,
    gapCount: 0,
    hasOpenCandle: false,
    cache: "network",
    retrievedAt: Date.now() - 5000,
    sourceTimestamp: t2,
    timestampUnit: "ms",
    integrity: "provider-ohlcv",
    dataStatus: "LIVE",
    environment: "live",
    volumeUnit: "contracts",
    contract,
  };

  const restored = restoreCachedChartHistory(cached, "okx", "BTC-USDT-SWAP", "1m", requestedTo, count, false);
  assert.ok(restored, "Expected OKX cached bars to restore successfully");
  assert.equal(restored.bars.length, 2);
  assert.equal(restored.cache, "disk");
  assert.equal(restored.dataStatus, "STALE");
  assert.equal(restored.volumeUnit, "contracts");
});

test("Bybit publicTrade deduplicates UUIDs, preserves monotonic sequences across reconnects, and OrderFlowSession accepts bursts", () => {
  const OriginalWebSocket = globalThis.WebSocket;
  MockWebSocket.instances = [];
  (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const events: StreamEvent[] = [];
  const provider = new PublicMarketDataProvider("bybit");
  const unsub = provider.subscribe("BTCUSDT", (ev) => {
    if ("type" in ev && (ev.type === "trade" || ev.type === "quote")) events.push(ev);
  });

  try {
    assert.equal(MockWebSocket.instances.length, 1);
    const sock1 = MockWebSocket.instances[0];
    sock1.triggerOpen();

    const ts = Date.now() - 1000;
    sock1.triggerMessage({
      topic: "publicTrade.BTCUSDT",
      type: "snapshot",
      data: [
        { T: ts, s: "BTCUSDT", S: "Buy", v: "0.25", p: "91000.5", i: "uuid-1", seq: "1001" },
        { T: ts, s: "BTCUSDT", S: "Sell", v: "0.50", p: "91000.0", i: "uuid-1", seq: "1001" }, // duplicate UUID
        { T: ts + 10, s: "BTCUSDT", S: "Sell", v: "0.10", p: "91000.0", i: "uuid-2", seq: "1002" },
      ],
    });

    const firstTrades = events.filter((e): e is TradeEvent => e.type === "trade");
    assert.equal(firstTrades.length, 2, "Duplicate Bybit trade UUID should be ignored");
    assert.ok(firstTrades[1].sequence > firstTrades[0].sequence);

    const unsub2 = provider.subscribe("ETHUSDT", () => {});
    unsub2();
    sock1.triggerClose();

    unsub();
    const provider2 = new PublicMarketDataProvider("bybit");
    const events2: TradeEvent[] = [];
    const unsubAfter = provider2.subscribe("BTCUSDT", (ev) => {
      if ("type" in ev && ev.type === "trade") events2.push(ev);
    });
    try {
      const sock2 = MockWebSocket.instances.at(-1)!;
      sock2.triggerOpen();
      sock2.triggerMessage({
        topic: "publicTrade.BTCUSDT",
        type: "snapshot",
        data: [
          { T: ts + 20, s: "BTCUSDT", S: "Buy", v: "0.30", p: "91001.0", i: "uuid-3", seq: "1003" },
        ],
      });
      assert.equal(events2.length, 1);
      assert.ok(
        events2[0].sequence > firstTrades[1].sequence,
        `Expected reconnect sequence ${events2[0].sequence} > ${firstTrades[1].sequence}`,
      );

      const session = new OrderFlowSession("bybit", "BTCUSDT", "live");
      session.pushTrade(firstTrades[0]);
      session.pushTrade(firstTrades[1]);
      session.pushTrade(events2[0]);
      assert.equal(session.trades.length, 3);
    } finally {
      unsubAfter();
    }
  } finally {
    unsub();
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = OriginalWebSocket;
  }
});

test("Bybit tickers merge partial BBO deltas without discarding the opposite quote side", () => {
  const OriginalWebSocket = globalThis.WebSocket;
  MockWebSocket.instances = [];
  (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = MockWebSocket as unknown as typeof WebSocket;

  const quotes: Array<{ bid: number; ask: number; bidSize: number; askSize: number }> = [];
  const provider = new PublicMarketDataProvider("bybit");
  const unsub = provider.subscribe("SOLUSDT", (ev) => {
    if ("type" in ev && ev.type === "quote") {
      quotes.push({ bid: ev.bid, ask: ev.ask, bidSize: ev.bidSize, askSize: ev.askSize });
    }
  });

  try {
    const sock = MockWebSocket.instances[0];
    sock.triggerOpen();
    const ts = Date.now() - 500;

    sock.triggerMessage({
      topic: "tickers.SOLUSDT",
      type: "snapshot",
      ts,
      data: { symbol: "SOLUSDT", bid1Price: "145.10", bid1Size: "12.5", ask1Price: "145.20", ask1Size: "8.0" },
    });

    sock.triggerMessage({
      topic: "tickers.SOLUSDT",
      type: "delta",
      ts: ts + 50,
      data: { symbol: "SOLUSDT", ask1Price: "145.25", ask1Size: "5.0" },
    });

    assert.equal(quotes.length, 2);
    assert.deepEqual(quotes[1], {
      bid: 145.1,
      ask: 145.25,
      bidSize: 12.5,
      askSize: 5.0,
    });
  } finally {
    unsub();
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = OriginalWebSocket;
  }
});

test("Gate and OKX trades are withheld until verified runtime contract metadata supplies contractMultiplier", () => {
  const OriginalWebSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  MockWebSocket.instances = [];
  (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = MockWebSocket as unknown as typeof WebSocket;
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;

  const okxTrades: TradeEvent[] = [];
  const okxProvider = new PublicMarketDataProvider("okx");
  const unsubOkx = okxProvider.subscribe("ARB-USDT-SWAP", (ev) => {
    if ("type" in ev && ev.type === "trade") okxTrades.push(ev);
  });

  const gateTrades: TradeEvent[] = [];
  const gateProvider = new PublicMarketDataProvider("gateio");
  const unsubGate = gateProvider.subscribe("ARB_USDT", (ev) => {
    if ("type" in ev && ev.type === "trade") gateTrades.push(ev);
  });

  try {
    const okxSock = MockWebSocket.instances[0];
    const gateSock = MockWebSocket.instances[1];
    okxSock.triggerOpen();
    gateSock.triggerOpen();
    const ts = Date.now() - 500;

    okxSock.triggerMessage({
      arg: { channel: "trades", instId: "ARB-USDT-SWAP" },
      data: [{ px: "1.20", sz: "3", side: "buy", ts: String(ts), tradeId: "okx-t1" }],
    });
    gateSock.triggerMessage({
      channel: "futures.trades",
      event: "update",
      result: [{ id: 101, create_time_ms: ts, price: "1.20", size: 4, contract: "ARB_USDT" }],
    });
    assert.equal(okxTrades.length, 0);
    assert.equal(gateTrades.length, 0);

    registerRuntimeContracts([
      {
        root: "ARB",
        symbol: "ARB-USDT-SWAP",
        description: "OKX ARB-USDT-SWAP",
        exchange: "OKX",
        product: "perpetual",
        tickSize: 0.0001,
        tickValue: 0.001,
        multiplier: 10,
        currency: "USDT",
        session: "crypto",
        supportsDepth: true,
        supportsMBO: false,
        verified: true,
      },
      {
        root: "ARB",
        symbol: "ARB_USDT",
        description: "Gate ARB_USDT",
        exchange: "GATEIO",
        product: "perpetual",
        tickSize: 0.0001,
        tickValue: 0.001,
        multiplier: 5,
        currency: "USDT",
        session: "crypto",
        supportsDepth: true,
        supportsMBO: false,
        verified: true,
      },
    ]);

    okxSock.triggerMessage({
      arg: { channel: "trades", instId: "ARB-USDT-SWAP" },
      data: [{ px: "1.25", sz: "2", side: "sell", ts: String(ts + 10), tradeId: "okx-t2" }],
    });
    gateSock.triggerMessage({
      channel: "futures.trades",
      event: "update",
      result: [{ id: 102, create_time_ms: ts + 10, price: "1.25", size: 4, contract: "ARB_USDT" }],
    });

    assert.equal(okxTrades.length, 1);
    assert.equal(okxTrades[0].quantityUnit, "contracts");
    assert.equal(okxTrades[0].contractMultiplier, 10);
    assert.equal(tradeNotional(okxTrades[0]), 25);

    assert.equal(gateTrades.length, 1);
    assert.equal(gateTrades[0].quantityUnit, "contracts");
    assert.equal(gateTrades[0].contractMultiplier, 5);
    assert.equal(tradeNotional(gateTrades[0]), 25);
  } finally {
    unsubOkx();
    unsubGate();
    globalThis.fetch = originalFetch;
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = OriginalWebSocket;
  }
});

test("Local research client accepts linux-x64 and windows-x64 platforms and rejects unknown platforms", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const platform of ["linux-x64", "windows-x64"]) {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            protocol: 1,
            version: "1.2.0",
            platform,
            activeJob: null,
            researchSchemas: [2],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;
      const caps = await capabilities();
      assert.equal(caps.platform, platform);
    }

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          protocol: 1,
          version: "1.2.0",
          platform: "darwin-arm64",
          activeJob: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    await assert.rejects(capabilities(), (err: unknown) => {
      return err instanceof Error && err.message.includes("compatible capabilities");
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resolveHelperConnectError preserves actionable startup errors when capabilities fail as unavailable", () => {
  const unavailable = new HelperError("Cannot reach the local helper.", "unavailable");
  const preserved = resolveHelperConnectError("Python 3.12 venv bootstrap failed: offline", unavailable);
  assert.ok(preserved instanceof HelperError);
  assert.equal(preserved.code, "unavailable");
  assert.equal(preserved.message, "Python 3.12 venv bootstrap failed: offline");

  const incompatible = new HelperError("Protocol mismatch", "incompatible");
  assert.equal(resolveHelperConnectError("Startup warning", incompatible), incompatible);

  const unpaired = new HelperError("Pairing required", "unpaired");
  assert.equal(resolveHelperConnectError("Startup warning", unpaired), unpaired);

  const invalidCode = new HelperError("Bad code", "invalid_code");
  assert.equal(resolveHelperConnectError("Startup warning", invalidCode), invalidCode);

  const rawError = new Error("network reset");
  const fromRaw = resolveHelperConnectError("Missing requirements.lock", rawError);
  assert.ok(fromRaw instanceof HelperError);
  assert.equal(fromRaw.code, "unavailable");
  assert.equal(fromRaw.message, "Missing requirements.lock");

  assert.equal(resolveHelperConnectError(null, unavailable), unavailable);
});

test("notifyNativeAuthChanged dispatches window event and BroadcastChannel message", () => {
  const originalWindow = globalThis.window;
  const originalBC = globalThis.BroadcastChannel;
  const dispatched: string[] = [];
  const bcMessages: Array<{ channel: string; payload: unknown; closed: boolean }> = [];

  const mockWindow = {
    dispatchEvent(event: Event) {
      dispatched.push(event.type);
      return true;
    },
  };

  class MockBroadcastChannel {
    entry: { channel: string; payload: unknown; closed: boolean };
    constructor(name: string) {
      this.entry = { channel: name, payload: null, closed: false };
      bcMessages.push(this.entry);
    }
    postMessage(payload: unknown) {
      this.entry.payload = payload;
    }
    close() {
      this.entry.closed = true;
    }
  }

  (globalThis as unknown as { window: unknown }).window = mockWindow;
  (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;
  try {
    notifyNativeAuthChanged();
    assert.deepEqual(dispatched, ["zterminal:native-auth-changed"]);
    assert.equal(bcMessages.length, 1);
    assert.equal(bcMessages[0].channel, "zterminal-native-auth");
    assert.deepEqual(bcMessages[0].payload, { type: "changed" });
    assert.equal(bcMessages[0].closed, true);
  } finally {
    (globalThis as unknown as { window: unknown }).window = originalWindow;
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = originalBC;
  }
});

test("isPairingInfoUsable rejects missing, consumed, locked, and expired pairing codes", () => {
  const now = 1_700_000_000_000;
  assert.equal(isPairingInfoUsable(null, now), false);
  assert.equal(isPairingInfoUsable({ code: "", expiresAt: now + 60_000, consumed: false, locked: false }, now), false);
  assert.equal(isPairingInfoUsable({ code: "12345678", expiresAt: now + 60_000, consumed: true, locked: false }, now), false);
  assert.equal(isPairingInfoUsable({ code: "12345678", expiresAt: now + 60_000, consumed: false, locked: true }, now), false);
  assert.equal(isPairingInfoUsable({ code: "12345678", expiresAt: now, consumed: false, locked: false }, now), false);
  assert.equal(isPairingInfoUsable({ code: "12345678", expiresAt: now - 1, consumed: false, locked: false }, now), false);
  assert.equal(isPairingInfoUsable({ code: "12345678", expiresAt: now + 1, consumed: false, locked: false }, now), true);
});

test("formatDesktopError handles Error instances, Tauri string rejections, and empty/unknown values", () => {
  const fallback = "Fallback sign-in error";
  assert.equal(formatDesktopError(new Error("Boom"), fallback), "Boom");
  assert.equal(formatDesktopError(new Error("   "), fallback), fallback);
  assert.equal(formatDesktopError("Desktop sign-in is disabled (HTTP 503)", fallback), "Desktop sign-in is disabled (HTTP 503)");
  assert.equal(formatDesktopError("   \n  ", fallback), fallback);
  assert.equal(formatDesktopError({ unexpected: true }, fallback), fallback);
  assert.equal(formatDesktopError(null, fallback), fallback);
});

test("fetchBarsDeduplicated blocks /api/bars fallback inside Tauri desktop runtime", async () => {
  const originalWindow = (globalThis as unknown as { window?: unknown }).window;
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  (globalThis as unknown as { window: unknown }).window = { __TAURI_INTERNALS__: {} };
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("Unexpected network fetch");
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => fetchBarsDeduplicated("coinbase", "BTCUSD", "1m", Date.now(), 100),
      /Direct local market history is unavailable/,
    );
    assert.equal(fetchCalls, 0);
  } finally {
    (globalThis as unknown as { window: unknown }).window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test("tauri.conf.json CSP blocks direct ZTerminal server requests while allowing local Python engine", () => {
  const confPath = path.join(process.cwd(), "src-tauri/tauri.conf.json");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8")) as {
    app: { security: { csp: string; devCsp: string } };
  };
  for (const [name, policy] of [
    ["csp", conf.app.security.csp],
    ["devCsp", conf.app.security.devCsp],
  ] as const) {
    assert.ok(
      !policy.includes("https://zterminal.dpdns.org"),
      `${name} must not permit direct webview requests to https://zterminal.dpdns.org`,
    );
    assert.ok(
      policy.includes("http://127.0.0.1:47321"),
      `${name} must allow loopback local Python engine on http://127.0.0.1:47321`,
    );
  }
});

test("desktop modules guard against unguarded /api/* server fallbacks", () => {
  const root = process.cwd();
  const guardedFiles = [
    "src/lib/market/bars-dedup.ts",
    "src/hooks/use-contract-catalog.ts",
    "src/components/terminal/workstation-dock.tsx",
    "src/components/views/python-strategy-view.tsx",
    "src/components/views/markets-view.tsx",
    "src/components/views/chart-view.tsx",
    "src/components/views/secondary-views.tsx",
    "src/components/terminal/economic-calendar/economic-calendar-table.tsx",
  ];
  for (const rel of guardedFiles) {
    const content = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(
      content.includes("IS_DESKTOP_EXPORT") && content.includes("isTauriRuntime"),
      `${rel} must import and check both IS_DESKTOP_EXPORT and isTauriRuntime`,
    );
    const firstGuard = Math.min(
      content.indexOf("IS_DESKTOP_EXPORT"),
      content.indexOf("isTauriRuntime"),
    );
    const apiMatches = [...content.matchAll(/(?:fetch\(\s*|const\s+url\s*=\s*)[`"']\/api\//g)];
    assert.ok(apiMatches.length > 0, `${rel} expected at least one guarded /api/ fetch call`);
    for (const match of apiMatches) {
      const idx = match.index ?? -1;
      const before = content.slice(Math.max(0, idx - 1000), idx);
      assert.ok(
        firstGuard >= 0 && (before.includes("IS_DESKTOP_EXPORT") || before.includes("isTauriRuntime")),
        `${rel} has an unguarded /api/ request near offset ${idx}`,
      );
    }
  }
});

test("research workbench and report present built-in local Python engine UX on desktop", () => {
  const root = process.cwd();
  const workbench = fs.readFileSync(path.join(root, "src/components/terminal/research-workbench.tsx"), "utf8");
  const report = fs.readFileSync(path.join(root, "src/components/terminal/research-report.tsx"), "utf8");

  assert.ok(workbench.includes("Built-in Python Engine"), "workbench must label built-in local engine on desktop");
  assert.ok(/zero server/i.test(workbench), "workbench must clarify zero server compute on desktop");
  assert.ok(
    workbench.includes("<details") && workbench.includes("Manual pairing code (advanced)"),
    "workbench must tuck manual pairing code inside <details> on desktop",
  );

  assert.ok(
    report.includes("recoverResearchDrafts") && report.includes("useResearch.getState().connect()"),
    "report must auto-connect the local Python engine on desktop",
  );
  assert.ok(/Zero server compute/i.test(report), "report empty state must clarify zero server compute on desktop");
});
