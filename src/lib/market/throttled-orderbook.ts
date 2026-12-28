import type { L2OrderBookSnapshot } from "./l2-types";

export type ThrottleListener = (snapshot: L2OrderBookSnapshot) => void;

/**
 * Decouples high-frequency exchange WebSocket ingestion (1000+ msgs/sec)
 * from React rendering by throttling UI emissions to a fixed target rate (30-60 Hz).
 * Prevents V8 main-thread garbage collection stutter.
 */
export class ThrottledOrderBookBuffer {
  private latestSnapshot: L2OrderBookSnapshot | null = null;
  private listeners = new Set<ThrottleListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;
  private targetFps: number;
  private intervalMs: number;
  private isDirty = false;
  private depthLimit: number;

  constructor(targetFps = 30, depthLimit = 25) {
    this.targetFps = Math.max(1, Math.min(60, targetFps));
    this.intervalMs = Math.floor(1000 / this.targetFps);
    this.depthLimit = depthLimit;
  }

  push(snapshot: L2OrderBookSnapshot) {
    // Trim snapshot to prevent retaining large heap objects
    this.latestSnapshot = {
      ...snapshot,
      bids: snapshot.bids.slice(0, this.depthLimit),
      asks: snapshot.asks.slice(0, this.depthLimit),
    };
    this.isDirty = true;

    if (!this.timer && !this.rafId) {
      this.startLoop();
    }
  }

  subscribe(listener: ThrottleListener): () => void {
    this.listeners.add(listener);
    if (this.latestSnapshot) {
      listener(this.latestSnapshot);
    }
    if (!this.timer && !this.rafId && this.listeners.size > 0) {
      this.startLoop();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stopLoop();
      }
    };
  }

  private startLoop() {
    this.stopLoop();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      let lastTime = performance.now();
      const step = (time: number) => {
        this.rafId = null;
        if (time - lastTime >= this.intervalMs) {
          lastTime = time;
          this.flush();
        }
        if (this.listeners.size > 0) {
          this.rafId = window.requestAnimationFrame(step);
        }
      };
      this.rafId = window.requestAnimationFrame(step);
    } else {
      // Node.js or SSR environment fallback
      this.timer = setInterval(() => {
        this.flush();
      }, this.intervalMs);
    }
  }

  private stopLoop() {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private flush() {
    if (!this.isDirty || !this.latestSnapshot || this.listeners.size === 0) {
      return;
    }
    this.isDirty = false;
    const snap = this.latestSnapshot;
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch (err) {
        console.error("ThrottledOrderBookBuffer listener error:", err);
      }
    }
  }

  destroy() {
    this.stopLoop();
    this.listeners.clear();
    this.latestSnapshot = null;
  }
}

/**
 * Coalesces rapid non-L2 stream updates (quote, derivatives, liquidations) onto a
 * fixed cadence (e.g. 50ms / 20Hz) so React state commits stay bounded.
 */
export class ThrottledValueBuffer<T> {
  private pending: T | undefined;
  private hasPending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly intervalMs: number;
  private readonly onFlush: (value: T) => void;
  private readonly merge?: (previous: T | undefined, incoming: T) => T;

  constructor(
    intervalMs: number,
    onFlush: (value: T) => void,
    merge?: (previous: T | undefined, incoming: T) => T,
  ) {
    this.intervalMs = Math.max(1, Math.floor(intervalMs));
    this.onFlush = onFlush;
    this.merge = merge;
  }

  push(value: T): void {
    this.pending = this.merge
      ? this.merge(this.hasPending ? this.pending : undefined, value)
      : value;
    this.hasPending = true;
    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flushNow();
      }, this.intervalMs);
    }
  }

  flushNow(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.hasPending) return;
    const value = this.pending as T;
    this.pending = undefined;
    this.hasPending = false;
    this.onFlush(value);
  }

  destroy(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = undefined;
    this.hasPending = false;
  }
}
