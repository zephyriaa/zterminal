export type GatewayEventKind = "trade" | "quote" | "depth" | "derivatives" | "liquidation";

export interface BackpressureDecision {
  deliver: boolean;
  notifyDegraded: boolean;
  disconnect: boolean;
}

export interface BackpressureSummary {
  droppedEvents: number;
  disconnectedClients: number;
  maxQueuedBytes: number;
  maxConsecutiveDrops: number;
}

interface ClientCounter {
  consecutiveDrops: number;
  degradedNotified: boolean;
}

/**
 * Tracks per-client queued byte pressure on the market-data Socket.IO gateway
 * so slow consumers drop excess updates explicitly instead of growing memory unboundedly.
 */
export class ClientBackpressureTracker {
  private readonly maxQueuedBytes: number;
  private readonly maxConsecutiveDrops: number;
  private readonly clients = new Map<string, ClientCounter>();
  private droppedEvents = 0;
  private disconnectedClients = 0;

  constructor(options?: { maxQueuedBytes?: number; maxConsecutiveDrops?: number }) {
    this.maxQueuedBytes = Math.max(1_024, Math.floor(options?.maxQueuedBytes ?? 512 * 1024));
    this.maxConsecutiveDrops = Math.max(1, Math.floor(options?.maxConsecutiveDrops ?? 200));
  }

  evaluate(
    socketId: string,
    _event: GatewayEventKind,
    estimatedBytes: number,
    queuedBytes: number,
  ): BackpressureDecision {
    const projected = Math.max(0, queuedBytes) + Math.max(0, estimatedBytes);
    const entry = this.clients.get(socketId) ?? { consecutiveDrops: 0, degradedNotified: false };
    this.clients.set(socketId, entry);

    if (projected <= this.maxQueuedBytes) {
      entry.consecutiveDrops = 0;
      entry.degradedNotified = false;
      return { deliver: true, notifyDegraded: false, disconnect: false };
    }

    this.droppedEvents += 1;
    entry.consecutiveDrops += 1;
    const notifyDegraded = !entry.degradedNotified;
    if (notifyDegraded) entry.degradedNotified = true;
    const disconnect = entry.consecutiveDrops >= this.maxConsecutiveDrops;
    return { deliver: false, notifyDegraded, disconnect };
  }

  recordDisconnect(socketId: string) {
    if (this.clients.has(socketId)) {
      this.clients.delete(socketId);
      this.disconnectedClients += 1;
    }
  }

  removeClient(socketId: string) {
    this.clients.delete(socketId);
  }

  summary(): BackpressureSummary {
    return {
      droppedEvents: this.droppedEvents,
      disconnectedClients: this.disconnectedClients,
      maxQueuedBytes: this.maxQueuedBytes,
      maxConsecutiveDrops: this.maxConsecutiveDrops,
    };
  }
}
