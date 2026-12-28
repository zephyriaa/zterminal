"use client";

import type { Channel } from "@tauri-apps/api/core";
import {
  isTauriRuntime,
  stopMarketStream,
  streamMarketData,
  type MarketStreamFrame,
  type MarketStreamVenue,
} from "@/lib/desktop/runtime";
import { getContract } from "./contracts";
import { fetchPublicInstrument } from "./public-data";
import {
  normalizeSymbolForProvider,
  type StreamEvent,
  type StreamListener,
  type StreamState,
} from "./public-stream";
import { depthStateForTransport } from "./feed-state";
import type { DepthEvent, DepthLevel, DerivativesEvent, FeedHealth, LiquidationEvent, QuoteEvent, TradeEvent } from "./types";

const EXCHANGE_BY_VENUE: Record<MarketStreamVenue, "BINANCE" | "GATEIO" | "BYBIT" | "OKX" | "HYPERLIQUID"> = {
  binance: "BINANCE",
  gateio: "GATEIO",
  bybit: "BYBIT",
  okx: "OKX",
  hyperliquid: "HYPERLIQUID",
};

const SUPPORTED_VENUES = new Set<string>(["binance", "gateio", "bybit", "okx", "hyperliquid"]);

export class DesktopMarketDataProvider {
  private provider: MarketStreamVenue;
  private listeners = new Map<string, Set<StreamListener>>();
  private stateListeners = new Set<(state: StreamState) => void>();
  private activeChannels = new Map<string, Channel<MarketStreamFrame>>();
  private feedHealth = new Map<string, FeedHealth>();
  private symbolEpochs = new Map<string, number>();
  private pendingInstrumentFetches = new Set<string>();
  private lastBookTimestamps = new Map<string, number>();
  private transportState: "connecting" | "connected" | "reconnecting" | "degraded" | "disconnected" = "connecting";
  private transportReason?: string;
  private epoch = 0;
  private static tradeSequences = new Map<string, number>();
  private static depthSequences = new Map<string, number>();

  constructor(provider: MarketStreamVenue) {
    if (!SUPPORTED_VENUES.has(provider)) {
      throw new Error(`Unsupported desktop market stream venue: ${String(provider)}`);
    }
    this.provider = provider;
  }

  getProvider(): MarketStreamVenue {
    return this.provider;
  }

  onState(listener: (state: StreamState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.createState("connecting", "DISCONNECTED"));
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribe(symbol: string, listener: StreamListener): () => void {
    const normalized = normalizeSymbolForProvider(symbol, this.provider);
    const set = this.listeners.get(normalized) ?? new Set<StreamListener>();
    const isFirst = set.size === 0;
    set.add(listener);
    this.listeners.set(normalized, set);

    if (isFirst) {
      this.ensureInstrumentFetched(normalized);
      this.startStream(normalized);
    }

    return () => {
      set.delete(listener);
      if (set.size === 0) {
        this.listeners.delete(normalized);
        this.feedHealth.delete(normalized);
        this.activeChannels.delete(normalized);
        this.symbolEpochs.set(normalized, (this.symbolEpochs.get(normalized) ?? 0) + 1);
        if (isTauriRuntime()) {
          void stopMarketStream({ venue: this.provider, symbol: normalized }).catch(() => {});
        }
      }
    };
  }

  reconnect(force = false): void {
    if (!force && this.activeChannels.size === this.listeners.size && this.listeners.size > 0) return;
    this.stopAllStreams();
    for (const symbol of this.listeners.keys()) {
      this.startStream(symbol);
    }
  }

  disconnect(): void {
    this.stopAllStreams();
    this.announce("disconnected", "DISCONNECTED");
  }

  health(symbol: string): FeedHealth {
    const normalized = normalizeSymbolForProvider(symbol, this.provider);
    const now = Date.now();
    const old = this.feedHealth.get(normalized) ?? this.feedHealth.get(symbol);
    const lastTrade = old?.streams?.trades.lastMessageAt;
    const lastDepth = old?.lastDepthAt;
    const trades = lastTrade && now - lastTrade <= 15_000 && lastTrade <= now ? "LIVE" : lastTrade ? "STALE" : this.transportState === "degraded" ? "UNAVAILABLE" : this.transportState === "disconnected" ? "DISCONNECTED" : "SYNCING";
    const depth = old?.depthReady && lastDepth && now - lastDepth <= 15_000 && lastDepth <= now && this.transportState === "connected"
      ? "LIVE"
      : old?.depthReady && this.transportState === "connected"
        ? "STALE"
        : depthStateForTransport(this.transportState, old?.streams?.depth.state);
    const reason = old?.reason ?? this.transportReason;
    return {
      provider: this.provider,
      symbol: normalized,
      state: trades === "LIVE" && depth === "LIVE" ? "LIVE" : trades === "STALE" || depth === "STALE" ? "STALE" : this.transportState === "disconnected" ? "DISCONNECTED" : "DEGRADED",
      updatedAt: now,
      lastMessageAt: lastTrade,
      lastDepthAt: lastDepth,
      depthReady: depth === "LIVE",
      sequence: old?.sequence,
      reason,
      streams: {
        trades: { state: trades, lastMessageAt: lastTrade },
        depth: { state: depth, lastMessageAt: lastDepth, reason },
      },
    };
  }

  private startStream(symbol: string): void {
    const epoch = this.epoch;
    const symbolEpoch = (this.symbolEpochs.get(symbol) ?? 0) + 1;
    this.symbolEpochs.set(symbol, symbolEpoch);
    const isStale = () =>
      epoch !== this.epoch ||
      (this.symbolEpochs.get(symbol) ?? 0) !== symbolEpoch ||
      !this.listeners.has(symbol);
    this.announce("connecting", "DISCONNECTED");
    void streamMarketData(
      { venue: this.provider, symbol, interval: "1m", decodeInRust: true },
      frame => this.handleFrame(symbol, frame, epoch, symbolEpoch),
    )
      .then(channel => {
        if (!channel) return;
        if (isStale()) {
          channel.onmessage = () => {};
          if (!this.listeners.has(symbol)) {
            void stopMarketStream({ venue: this.provider, symbol }).catch(() => {});
          }
          return;
        }
        this.activeChannels.set(symbol, channel);
      })
      .catch(error => {
        if (isStale()) return;
        this.announce(
          "degraded",
          "UNAVAILABLE",
          error instanceof Error ? error.message : String(error),
        );
      });
  }

  private stopAllStreams(): void {
    this.epoch += 1;
    const symbols = Array.from(this.activeChannels.keys());
    this.activeChannels.clear();
    this.feedHealth.clear();
    if (isTauriRuntime()) {
      for (const symbol of symbols) {
        void stopMarketStream({ venue: this.provider, symbol }).catch(() => {});
      }
    }
  }

  private handleFrame(symbol: string, frame: MarketStreamFrame, epoch: number, symbolEpoch: number): void {
    if (
      epoch !== this.epoch ||
      (this.symbolEpochs.get(symbol) ?? 0) !== symbolEpoch ||
      !this.listeners.has(symbol)
    ) {
      return;
    }
    if (frame.kind === "status") {
      const detail = frame.detail ?? undefined;
      if (frame.state === "connected") {
        this.announce("connected", "DISCONNECTED", detail ?? "Waiting for verified instrument observations");
      } else if (frame.state === "degraded") {
        this.announce("degraded", "DEGRADED", detail);
      } else if (frame.state === "reconnecting") {
        this.announce("reconnecting", "DISCONNECTED", detail);
      } else if (frame.state === "disconnected") {
        this.announce("disconnected", "DISCONNECTED", detail);
      } else {
        this.announce("connecting", "DISCONNECTED", detail);
      }
      return;
    }

    if (frame.kind === "trade") {
      if (!Number.isFinite(frame.price) || frame.price <= 0 || !Number.isFinite(frame.qty) || frame.qty <= 0) return;
      const multiplier = this.resolveContractMultiplier(symbol);
      if ((this.provider === "gateio" || this.provider === "okx") && multiplier === undefined) {
        this.ensureInstrumentFetched(symbol);
        return;
      }
      const timestamp = Number.isFinite(frame.tsMs) && frame.tsMs > 0 ? frame.tsMs : Date.now();
      const trade: TradeEvent = {
        type: "trade",
        provider: this.provider,
        environment: "live",
        symbol,
        exchange: EXCHANGE_BY_VENUE[this.provider],
        timestamp,
        sequence: this.nextSequence(DesktopMarketDataProvider.tradeSequences, symbol),
        price: frame.price,
        quantity: frame.qty,
        side: frame.isBuyerMaker ? "sell" : "buy",
        quantityUnit: this.provider === "gateio" || this.provider === "okx" ? "contracts" : "base",
        ...(multiplier !== undefined ? { contractMultiplier: multiplier } : {}),
        conditions: ["raw-trade"],
      };
      this.emitEvent(symbol, trade);
      return;
    }

    if (frame.kind === "book") {
      const bids = frame.bids
        .filter(level => Array.isArray(level) && Number.isFinite(level[0]) && level[0] > 0 && Number.isFinite(level[1]) && level[1] > 0)
        .sort((a, b) => b[0] - a[0]);
      const asks = frame.asks
        .filter(level => Array.isArray(level) && Number.isFinite(level[0]) && level[0] > 0 && Number.isFinite(level[1]) && level[1] > 0)
        .sort((a, b) => a[0] - b[0]);

      if (!bids.length || !asks.length || bids[0][0] >= asks[0][0]) {
        this.invalidateDepth(symbol, "GAP_DETECTED", "Invalid or incomplete order book");
        return;
      }

      const rawTs = Number.isFinite(frame.tsMs) && frame.tsMs > 0 ? frame.tsMs : Date.now();
      const prevTs = this.lastBookTimestamps.get(symbol) ?? 0;
      const timestamp = rawTs > Date.now() + 5000 ? rawTs : Math.max(prevTs, rawTs);
      if (timestamp <= Date.now() + 5000) {
        this.lastBookTimestamps.set(symbol, timestamp);
      }
      const exchange = EXCHANGE_BY_VENUE[this.provider];
      const sequence = this.nextSequence(DesktopMarketDataProvider.depthSequences, symbol);
      const levels: DepthLevel[] = [
        ...bids.slice(0, 100).map(([price, size]) => ({ side: "buy" as const, price, size })),
        ...asks.slice(0, 100).map(([price, size]) => ({ side: "sell" as const, price, size })),
      ];
      const depthEvent: DepthEvent = {
        type: "depth",
        provider: this.provider,
        environment: "live",
        symbol,
        exchange,
        timestamp,
        sequence,
        levels,
      };
      this.emitEvent(symbol, depthEvent);

      const quoteEvent: QuoteEvent = {
        type: "quote",
        provider: this.provider,
        environment: "live",
        symbol,
        exchange,
        timestamp,
        sequence,
        bid: bids[0][0],
        bidSize: bids[0][1],
        ask: asks[0][0],
        askSize: asks[0][1],
      };
      this.emitEvent(symbol, quoteEvent);
      return;
    }

    if (frame.kind === "liquidation") {
      const seqKey = `${this.provider}:${symbol}`;
      const sequence = (DesktopMarketDataProvider.tradeSequences.get(seqKey) ?? 0) + 1;
      DesktopMarketDataProvider.tradeSequences.set(seqKey, sequence);
      const liqEvent: LiquidationEvent = {
        type: "liquidation",
        provider: this.provider,
        environment: "live",
        symbol,
        exchange: EXCHANGE_BY_VENUE[this.provider],
        timestamp: frame.tsMs,
        sequence,
        side: frame.side === "buy" ? "buy" : "sell",
        quantity: frame.qty,
        filledQuantity: frame.qty,
        averagePrice: frame.price,
        lastFilledPrice: frame.price,
      };
      this.emitEvent(symbol, liqEvent);
      return;
    }

    if (frame.kind === "derivatives") {
      const derivEvent: DerivativesEvent = {
        type: "derivatives",
        provider: this.provider,
        environment: "live",
        symbol,
        exchange: EXCHANGE_BY_VENUE[this.provider],
        timestamp: frame.tsMs,
        ...(frame.markPrice != null ? { markPrice: frame.markPrice } : {}),
        ...(frame.indexPrice != null ? { indexPrice: frame.indexPrice } : {}),
        ...(frame.fundingRate != null ? { fundingRate: frame.fundingRate } : {}),
        ...(frame.nextFundingMs != null ? { nextFundingTime: frame.nextFundingMs } : {}),
        ...(frame.openInterest != null
          ? {
              openInterest: frame.openInterest,
              openInterestTimestamp: frame.tsMs,
              openInterestStatus: "live" as const,
            }
          : {}),
      };
      this.emitEvent(symbol, derivEvent);
    }
  }

  private emitEvent(symbol: string, event: StreamEvent): void {
    if (!Number.isFinite(event.timestamp) || event.timestamp <= 0) return;
    if (event.timestamp > Date.now() + 5000) {
      this.announce(
        "degraded",
        "UNAVAILABLE",
        `Exchange timestamp is ${((event.timestamp - Date.now()) / 1000).toFixed(1)}s ahead of this device clock. Synchronize your device clock, then reconnect the feed.`,
      );
      return;
    }
    const targetListeners = this.listeners.get(symbol);
    if (!targetListeners?.size) return;

    if (event.type === "trade" || event.type === "depth") {
      const now = Date.now();
      const previous = this.health(symbol);
      this.feedHealth.set(symbol, {
        ...previous,
        reason: event.type === "depth" ? undefined : previous.reason,
        depthReady: event.type === "depth" || previous.depthReady,
        lastMessageAt: event.type === "trade" ? now : previous.lastMessageAt,
        lastDepthAt: event.type === "depth" ? now : previous.lastDepthAt,
        sequence: event.type === "depth" ? event.sequence : previous.sequence,
        streams: {
          trades: event.type === "trade" ? { state: "LIVE", lastMessageAt: now } : previous.streams!.trades,
          depth: event.type === "depth" ? { state: "LIVE", lastMessageAt: now } : previous.streams!.depth,
        },
      });
      const health = this.health(symbol);
      for (const listener of targetListeners) listener(health);
    }

    for (const listener of targetListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error("Desktop stream listener error:", err);
      }
    }
  }

  private invalidateDepth(symbol: string, state: "GAP_DETECTED" | "UNAVAILABLE", reason: string): void {
    const previous = this.health(symbol);
    const next: FeedHealth = {
      ...previous,
      state: "DEGRADED",
      depthReady: false,
      reason,
      streams: {
        trades: previous.streams!.trades,
        depth: { state, reason },
      },
    };
    this.feedHealth.set(symbol, next);
    for (const listener of this.listeners.get(symbol) ?? []) listener(next);
  }

  private nextSequence(store: Map<string, number>, symbol: string): number {
    const key = `${this.provider}:${symbol}`;
    const next = (store.get(key) ?? 0) + 1;
    store.set(key, next);
    return next;
  }

  private ensureInstrumentFetched(symbol: string): void {
    if (this.provider !== "gateio" && this.provider !== "okx") return;
    if (this.pendingInstrumentFetches.has(symbol)) return;
    this.pendingInstrumentFetches.add(symbol);
    void fetchPublicInstrument(this.provider, symbol)
      .catch(() => {})
      .finally(() => {
        this.pendingInstrumentFetches.delete(symbol);
      });
  }

  private resolveContractMultiplier(symbol: string): number | undefined {
    if (this.provider !== "gateio" && this.provider !== "okx") return undefined;
    try {
      const contract = getContract(symbol, this.provider);
      const expectedExchange = EXCHANGE_BY_VENUE[this.provider];
      if (
        contract.verified &&
        contract.exchange === expectedExchange &&
        Number.isFinite(contract.multiplier) &&
        contract.multiplier > 0
      ) {
        return contract.multiplier;
      }
    } catch {
      /* Contract metadata not yet registered. */
    }
    return undefined;
  }

  private createState(state: string, dataStatus: StreamState["dataStatus"], reason?: string): StreamState {
    return {
      state,
      provider: this.provider as StreamState["provider"],
      environment: "live",
      dataStatus,
      reason,
      at: Date.now(),
    };
  }

  private announce(state: string, dataStatus: StreamState["dataStatus"], reason?: string): void {
    if (state === "connected" || state === "connecting" || state === "reconnecting" || state === "degraded" || state === "disconnected") {
      this.transportState = state;
      this.transportReason = reason;
    }
    if (state === "degraded" || state === "disconnected" || state === "reconnecting") {
      for (const [symbol, listeners] of this.listeners.entries()) {
        const previous = this.feedHealth.get(symbol);
        const depthState = depthStateForTransport(state, previous?.streams?.depth.state);
        const tradeState = state === "degraded" ? "UNAVAILABLE" : state === "disconnected" ? "DISCONNECTED" : "RESYNCING";
        const now = Date.now();
        const next: FeedHealth = {
          provider: this.provider,
          symbol,
          state: state === "disconnected" ? "DISCONNECTED" : "DEGRADED",
          updatedAt: now,
          lastMessageAt: previous?.lastMessageAt,
          lastDepthAt: previous?.lastDepthAt,
          depthReady: false,
          sequence: previous?.sequence,
          reason,
          streams: {
            trades: { state: tradeState, lastMessageAt: previous?.lastMessageAt },
            depth: { state: depthState, lastMessageAt: previous?.lastDepthAt, reason },
          },
        };
        this.feedHealth.set(symbol, next);
        for (const listener of listeners) {
          try {
            listener(next);
          } catch (err) {
            console.error("Desktop stream health listener error:", err);
          }
        }
      }
    }
    const snapshot = this.createState(state, dataStatus, reason);
    for (const listener of this.stateListeners) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error("Desktop stream state listener error:", err);
      }
    }
  }
}
