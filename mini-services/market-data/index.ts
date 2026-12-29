import { createServer } from "http";
import { Server } from "socket.io";
import { normalizeGateioSymbol } from "../../src/lib/market/gateio";
import { listContracts } from "../../src/lib/market/contracts";
import { MockLiveMarket } from "../../src/lib/market/mock-provider";
import type { ContractMetadata, DepthLevel, FeedHealth, QuoteEvent, TradeEvent } from "../../src/lib/market/types";
import { GateioFuturesProvider, type GateEvent, type ProviderStatus } from "./gateio-provider";
import { BinanceFuturesProvider, type BinanceEvent } from "./binance-provider";
import { BybitFuturesProvider, type BybitEvent } from "./bybit-provider";
import { OKXFuturesProvider, type OKXEvent } from "./okx-provider";
import { resolveGatewayOrigins, validateSubscriptionRequest } from "../../src/lib/market/gateway-policy";
import { ClientBackpressureTracker } from "../../src/lib/market/gateway-backpressure";

const PORT = Number(process.env.MARKET_DATA_PORT ?? 3003);
const PROVIDER_MODE = process.env.MARKET_PROVIDER === "binance"
  ? "binance"
  : process.env.MARKET_PROVIDER === "bybit"
    ? "bybit"
  : process.env.MARKET_PROVIDER === "okx"
    ? "okx"
  : process.env.MARKET_PROVIDER === "mock"
    ? "mock"
    : "gateio";
const ALLOWED_ORIGINS = resolveGatewayOrigins(process.env.NODE_ENV, process.env.ALLOWED_ORIGIN);
const MAX_SUBSCRIPTIONS_PER_CLIENT = Math.min(20, Math.max(1, Number(process.env.MAX_SUBSCRIPTIONS_PER_CLIENT ?? 8) || 8));
const parsePositiveIntEnv = (raw: string | undefined, fallback: number) => {
  if (!raw || !raw.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};
const MAX_CLIENT_QUEUED_BYTES = parsePositiveIntEnv(process.env.MAX_CLIENT_QUEUED_BYTES, 512 * 1024);
const MAX_CONSECUTIVE_DROPS = parsePositiveIntEnv(process.env.MAX_CONSECUTIVE_DROPS, 200);
const backpressure = new ClientBackpressureTracker({
  maxQueuedBytes: MAX_CLIENT_QUEUED_BYTES,
  maxConsecutiveDrops: MAX_CONSECUTIVE_DROPS,
});

interface ClientSubscription {
  symbol: string;
  types: Set<string>;
}

interface MockState {
  market: MockLiveMarket;
  interval: ReturnType<typeof setInterval>;
}

let providerStatus: ProviderStatus | "simulated" = PROVIDER_MODE === "mock" ? "simulated" : "connecting";
let providerReason: string | undefined;
let providerInitialized = PROVIDER_MODE === "mock";
let liveContracts: ContractMetadata[] = PROVIDER_MODE === "mock" ? listContracts() : [];
const subscriptions = new Map<string, Set<string>>();
const clientSubscriptions = new Map<string, Map<string, ClientSubscription>>();
const mockStates = new Map<string, MockState>();
let bootRetryTimer: ReturnType<typeof setTimeout> | null = null;
let bootRetryAttempt = 0;
const providerEventCounts = { trade: 0, quote: 0, depth: 0, derivatives: 0, liquidation: 0 };

function feedHealth(symbol: string): FeedHealth {
  if (PROVIDER_MODE === "okx" && okx) return okx.health(symbol);
  if (PROVIDER_MODE === "bybit" && bybit) return bybit.health(symbol);
  if (PROVIDER_MODE === "binance" && binance) return binance.health(symbol);
  if (PROVIDER_MODE === "gateio" && gateio) return gateio.health(symbol);
  return { provider: "mock", symbol, state: "LIVE", updatedAt: Date.now(), reason: "Explicit simulation; not a live exchange feed" };
}

function healthPayload() {
  const activeSymbols = [...subscriptions.keys()];
  return {
    ok: true,
    dataStatus: PROVIDER_MODE === "mock" ? "SIMULATED" : providerStatus === "unavailable" ? "UNAVAILABLE" : !activeSymbols.length ? "DISCONNECTED" : activeSymbols.every(symbol => feedHealth(symbol).state === "LIVE") ? "LIVE" : activeSymbols.some(symbol => feedHealth(symbol).state === "STALE") ? "STALE" : "DEGRADED",
    provider: PROVIDER_MODE,
    state: providerStatus,
    reason: providerReason,
    initialized: providerInitialized,
    activeSymbols,
    feeds: activeSymbols.map(feedHealth),
    eventCounts: providerEventCounts,
    backpressure: backpressure.summary(),
    at: Date.now(),
  };
}

const httpServer = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname === "/healthz" || url.pathname === "/health/market-data") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(healthPayload()));
    return;
  }
  if (url.pathname === "/readyz") {
    // Readiness means the service has discovered the provider contract catalogue
    // and can accept a new subscription. Live freshness remains per-symbol and
    // is emitted over Socket.IO once a client subscribes.
    const ready = providerInitialized && liveContracts.length > 0;
    response.writeHead(ready ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify({ ready, provider: PROVIDER_MODE, state: providerStatus, reason: providerReason, at: Date.now() }));
    return;
  }
  if (url.pathname === "/contracts") {
    // The browser catalogue is a direct projection of contracts accepted by the
    // active provider adapter. A discovery failure remains visible and never
    // falls back to a different venue or a guessed static universe.
    const ready = providerInitialized && liveContracts.length > 0;
    response.writeHead(ready ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({
      provider: PROVIDER_MODE,
      environment: PROVIDER_MODE === "mock" ? "simulation" : "live",
      state: providerStatus,
      reason: providerReason,
      contracts: liveContracts,
      at: Date.now(),
    }));
    return;
  }
  response.writeHead(404, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: "not found" }));
});

const io = new Server(httpServer, {
  path: "/socket.io",
  addTrailingSlash: false,
  cors: { origin: ALLOWED_ORIGINS, methods: ["GET", "POST"] },
  pingTimeout: 20_000,
  pingInterval: 25_000,
});

const gateio = PROVIDER_MODE === "gateio" ? new GateioFuturesProvider() : null;
const binance = PROVIDER_MODE === "binance" ? new BinanceFuturesProvider() : null;
const bybit = PROVIDER_MODE === "bybit" ? new BybitFuturesProvider() : null;
const okx = PROVIDER_MODE === "okx" ? new OKXFuturesProvider() : null;

function emitStatus(socket?: Parameters<typeof io.to>[0]) {
  const payload = {
    state: providerStatus,
    provider: providerInitialized ? PROVIDER_MODE : undefined,
          environment: PROVIDER_MODE === "mock" ? "simulation" : "live",

    dataStatus:
      PROVIDER_MODE === "mock"
        ? "SIMULATED"
        : providerStatus === "live"
          ? "LIVE"
          : providerStatus === "stale"
            ? "STALE"
            : providerStatus === "degraded"
              ? "DEGRADED"
              : providerStatus === "unavailable"
                ? "UNAVAILABLE"
                : "DISCONNECTED",
    reason: providerReason,
    at: Date.now(),
  };
  if (socket) io.to(socket).emit("state", payload);
  else io.emit("state", payload);
}

function emitFeedHealth(symbol: string, socket?: string) {
  const health = feedHealth(symbol);
  if (socket) io.to(socket).emit("health", health);
  else for (const socketId of subscribersFor(symbol)) io.to(socketId).emit("health", health);
  return health;
}

function subscribersFor(symbol: string) {
  return subscriptions.get(symbol) ?? new Set<string>();
}

function socketQueuedBytes(socketId: string): number {
  const socket = io.sockets.sockets.get(socketId) as unknown as {
    conn?: { transport?: { socket?: { _socket?: { writableLength?: number }; bufferedAmount?: number } } };
  } | undefined;
  const raw = socket?.conn?.transport?.socket;
  // ws.bufferedAmount already includes _socket._writableState.length + sender buffered bytes.
  if (typeof raw?.bufferedAmount === "number" && Number.isFinite(raw.bufferedAmount)) {
    return raw.bufferedAmount;
  }
  return typeof raw?._socket?.writableLength === "number" && Number.isFinite(raw._socket.writableLength)
    ? raw._socket.writableLength
    : 0;
}

function publishToSubscribers(symbol: string, event: "trade" | "quote" | "depth" | "derivatives" | "liquidation", payload: unknown) {
  providerEventCounts[event] += 1;
  const targets = [...subscribersFor(symbol)].filter(socketId =>
    Boolean(clientSubscriptions.get(socketId)?.get(symbol)?.types.has(event)),
  );
  if (!targets.length) return;
  const estimatedBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  for (const socketId of targets) {
    const socket = io.sockets.sockets.get(socketId);
    if (!socket) continue;
    const decision = backpressure.evaluate(socketId, event, estimatedBytes, socketQueuedBytes(socketId));
    if (!decision.deliver) {
      if (decision.notifyDegraded) {
        socket.emit("state", {
          state: "degraded",
          provider: providerInitialized ? PROVIDER_MODE : undefined,
          environment: PROVIDER_MODE === "mock" ? "simulation" : "live",
          dataStatus: "DEGRADED",
          reason: "Slow consumer queued byte budget exceeded; dropping updates",
          at: Date.now(),
        });
      }
      if (decision.disconnect) {
        backpressure.recordDisconnect(socketId);
        socket.disconnect(true);
      }
      continue;
    }
    socket.emit(event, payload);
  }
}

function handleGateEvent(event: GateEvent) {
  if (event.type === "contracts") {
    liveContracts = event.contracts;
    io.emit("contracts", liveContracts);
    return;
  }
  if (event.type === "status") {
    providerStatus = event.state;
    providerReason = event.reason;
    emitStatus();
    return;
  }
  if (event.type === "trade") publishToSubscribers(event.data.symbol, "trade", event.data);
  if (event.type === "quote") publishToSubscribers(event.data.symbol, "quote", event.data);
  if (event.type === "depth") publishToSubscribers(event.symbol, "depth", { ...event, provider: "gateio", environment: "live" });
}

gateio?.on(handleGateEvent);

function handleBinanceEvent(event: BinanceEvent) {
  if (event.type === "contracts") {
    liveContracts = event.contracts;
    io.emit("contracts", liveContracts);
    return;
  }
  if (event.type === "status") {
    providerStatus = event.state;
    providerReason = event.reason;
    emitStatus();
    return;
  }
  if (event.type === "trade") publishToSubscribers(event.data.symbol, "trade", event.data);
  if (event.type === "quote") publishToSubscribers(event.data.symbol, "quote", event.data);
  if (event.type === "depth") publishToSubscribers(event.symbol, "depth", { ...event, provider: "binance", environment: "live" });
  if (event.type === "derivatives") publishToSubscribers(event.data.symbol, "derivatives", event.data);
  if (event.type === "liquidation") publishToSubscribers(event.data.symbol, "liquidation", event.data);
}

binance?.on(handleBinanceEvent);

function handlePublicEvent(event: BybitEvent | OKXEvent) {
  if (event.type === "contracts") {
    liveContracts = event.contracts;
    io.emit("contracts", liveContracts);
    return;
  }
  if (event.type === "status") {
    providerStatus = event.state;
    providerReason = event.reason;
    emitStatus();
    if (event.symbol) emitFeedHealth(event.symbol);
    return;
  }
  publishToSubscribers(event.data.symbol, event.type, event.data);
}

bybit?.on(handlePublicEvent);
okx?.on(handlePublicEvent);

async function bootLiveProvider() {
  if (PROVIDER_MODE === "mock" || bootRetryTimer) return;
  const provider = PROVIDER_MODE === "okx" ? okx : PROVIDER_MODE === "bybit" ? bybit : PROVIDER_MODE === "binance" ? binance : gateio;
  if (!provider) return;
  try {
    liveContracts = await provider.discoverContracts();
    providerInitialized = true;
    providerStatus = "connecting";
    providerReason = undefined;
    bootRetryAttempt = 0;
    emitStatus();
  } catch (error) {
    providerInitialized = false;
    providerStatus = "unavailable";
    providerReason = error instanceof Error
      ? error.message
      : `${PROVIDER_MODE} contract discovery failed`;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(bootRetryAttempt, 5));
    bootRetryAttempt += 1;
    console.warn(`[market-data] ${providerReason}; retrying contract discovery in ${delay}ms`);
    bootRetryTimer = setTimeout(() => {
      bootRetryTimer = null;
      void bootLiveProvider();
    }, delay);
  }
}

function startMockSymbol(symbol: string) {
  if (mockStates.has(symbol)) return;
  const market = new MockLiveMarket(symbol);
  const interval = setInterval(() => {
    const interested = subscribersFor(symbol);
    if (!interested.size) return;
    const now = Date.now();
    const { trade, quote } = market.tick(now);
    const depth = {
      type: "depth" as const,
      provider: "mock" as const,
      environment: "simulation" as const,
      symbol,
      exchange: market.contract.exchange,
      timestamp: now,
      sequence: trade.sequence,
      levels: market.depth(now) as DepthLevel[],
    };
    publishToSubscribers(symbol, "trade", trade);
    publishToSubscribers(symbol, "quote", quote);
    publishToSubscribers(symbol, "depth", depth);
  }, 160);
  mockStates.set(symbol, { market, interval });
}

function stopMockSymbol(symbol: string) {
  const state = mockStates.get(symbol);
  if (state) clearInterval(state.interval);
  mockStates.delete(symbol);
}

function normalizeSymbol(input: string) {
  const candidate = input.trim().toUpperCase();
  if (PROVIDER_MODE === "gateio") return normalizeGateioSymbol(candidate);
  return liveContracts.some((contract) => contract.symbol === candidate) ? candidate : null;
}

async function startSymbol(symbol: string) {
  if (PROVIDER_MODE === "gateio") await gateio?.subscribe(symbol);
  else if (PROVIDER_MODE === "binance") await binance?.subscribe(symbol);
  else if (PROVIDER_MODE === "bybit") await bybit?.subscribe(symbol);
  else if (PROVIDER_MODE === "okx") await okx?.subscribe(symbol);
  else startMockSymbol(symbol);
}

function stopSymbol(symbol: string) {
  if (PROVIDER_MODE === "gateio") gateio?.unsubscribe(symbol);
  else if (PROVIDER_MODE === "binance") binance?.unsubscribe(symbol);
  else if (PROVIDER_MODE === "bybit") bybit?.unsubscribe(symbol);
  else if (PROVIDER_MODE === "okx") okx?.unsubscribe(symbol);
  else stopMockSymbol(symbol);
}

io.on("connection", (socket) => {
  clientSubscriptions.set(socket.id, new Map());
  socket.emit("contracts", liveContracts);
  emitStatus(socket.id);

  socket.on("subscribe", async (message: { symbol?: string; types?: string[]; provider?: string }, acknowledge?: (result: unknown) => void) => {
    const client = clientSubscriptions.get(socket.id);
    if (!client || (message?.provider && message.provider !== PROVIDER_MODE)) { acknowledge?.({ ok: false, error: "Selected venue is not served by this gateway" }); return; }
    const symbol = typeof message?.symbol === "string" ? normalizeSymbol(message.symbol) : null;
    const request = validateSubscriptionRequest(message ?? {}, {
      activeSubscriptionCount: client.size - (symbol && client.has(symbol) ? 1 : 0),
      maximumSubscriptions: MAX_SUBSCRIPTIONS_PER_CLIENT,
    });
    if (!request.ok) {
      acknowledge?.({ ok: false, error: request.error });
      return;
    }
    if (!symbol) {
      acknowledge?.({ ok: false, error: "unsupported symbol" });
      return;
    }
    const types = request.types;
    client?.set(symbol, { symbol, types });
    let interested = subscriptions.get(symbol);
    const firstSubscriber = !interested || interested.size === 0;
    if (!interested) {
      interested = new Set();
      subscriptions.set(symbol, interested);
    }
    interested.add(socket.id);
    try {
      if (firstSubscriber) await startSymbol(symbol);
      if (!socket.connected || client.get(symbol)?.types !== types) {
        if (!subscriptions.get(symbol)?.size) stopSymbol(symbol);
        return;
      }
      socket.emit("subscribed", { ok: true, symbol, provider: PROVIDER_MODE });
      emitFeedHealth(symbol, socket.id);
      acknowledge?.({ ok: true, symbol, provider: PROVIDER_MODE });
    } catch (error) {
      client.delete(symbol); interested.delete(socket.id);
      if (!interested.size) { subscriptions.delete(symbol); stopSymbol(symbol); }
      providerStatus = "degraded";
      providerReason = error instanceof Error ? error.message : "provider subscription failed";
      emitStatus();
      acknowledge?.({ ok: false, error: providerReason });
    }
  });

  socket.on("health", (message: { symbol?: string }, acknowledge?: (result: unknown) => void) => {
    const symbol = typeof message?.symbol === "string" ? normalizeSymbol(message.symbol) : null;
    if (!symbol) {
      acknowledge?.({ ok: false, error: "unsupported symbol" });
      return;
    }
    acknowledge?.({ ok: true, health: emitFeedHealth(symbol, socket.id) });
  });

  socket.on("unsubscribe", (message: { symbol?: string }) => {
    const symbol = typeof message?.symbol === "string" ? normalizeSymbol(message.symbol) : null;
    if (!symbol) return;
    clientSubscriptions.get(socket.id)?.delete(symbol);
    const interested = subscriptions.get(symbol);
    interested?.delete(socket.id);
    if (!interested || interested.size === 0) {
      subscriptions.delete(symbol);
      stopSymbol(symbol);
    }
  });

  socket.on("disconnect", () => {
    const client = clientSubscriptions.get(socket.id);
    for (const symbol of client?.keys() ?? []) {
      const interested = subscriptions.get(symbol);
      interested?.delete(socket.id);
      if (!interested || interested.size === 0) {
        subscriptions.delete(symbol);
        stopSymbol(symbol);
      }
    }
    clientSubscriptions.delete(socket.id);
    backpressure.removeClient(socket.id);
  });
});

const healthTimer = setInterval(() => { for (const symbol of subscriptions.keys()) emitFeedHealth(symbol); }, 2000);

httpServer.listen(PORT, () => {
  console.log(`[market-data] socket.io listening on ${(httpServer.address() as { port: number }).port} (${PROVIDER_MODE.toUpperCase()})`);
  emitStatus();
  void bootLiveProvider();
});

function shutdown() {
  clearInterval(healthTimer);
  io.close();
  if (bootRetryTimer) clearTimeout(bootRetryTimer);
  for (const symbol of mockStates.keys()) stopMockSymbol(symbol);
  gateio?.close();
  binance?.close();
  bybit?.close();
  okx?.close();
  httpServer.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
