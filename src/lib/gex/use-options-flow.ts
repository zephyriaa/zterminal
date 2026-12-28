"use client";

import { useEffect, useState } from "react";
import {
  isTauriRuntime,
  stopOptionsFlow,
  streamOptionsFlow,
  type OptionFlowPrint,
  type OptionFlowSummary,
} from "@/lib/desktop/runtime";
import {
  appendOptionPrint,
  MAX_OPTIONS_FLOW_PRINTS,
  parseDeribitOptionTrade,
  summarizeOptionFlow,
} from "./options-flow-classifier";

const emptySummary = (underlying: string): OptionFlowSummary => ({
  underlying,
  totalCallPremiumUsd: 0,
  totalPutPremiumUsd: 0,
  netPremiumUsd: 0,
  blockCount: 0,
  sweepCount: 0,
  callPutRatio: 0,
  updatedAtMs: 0,
});

export function useOptionsFlow(underlying: "BTC" | "ETH" | null, enabled: boolean) {
  const [prints, setPrints] = useState<OptionFlowPrint[]>([]);
  const [summary, setSummary] = useState<OptionFlowSummary>(() => emptySummary(underlying ?? "BTC"));
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "reconnecting">("idle");
  const [detail, setDetail] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !underlying || typeof window === "undefined") {
      setPrints([]);
      setSummary(emptySummary(underlying ?? "BTC"));
      setStatus("idle");
      setDetail(null);
      return;
    }

    let disposed = false;
    setStatus("connecting");
    setSummary(emptySummary(underlying));
    setPrints([]);

    if (isTauriRuntime()) {
      let activeChannel: { onmessage: (frame: never) => void } | null = null;
      void streamOptionsFlow(underlying, frame => {
        if (disposed) return;
        if (frame.kind === "snapshot") {
          setPrints(frame.prints.slice(-MAX_OPTIONS_FLOW_PRINTS));
          setSummary(frame.summary);
        } else if (frame.kind === "print") {
          setPrints(prev => {
            const next = prev.some(p => p.id === frame.print.id) ? prev : [...prev, frame.print];
            return next.length > MAX_OPTIONS_FLOW_PRINTS ? next.slice(next.length - MAX_OPTIONS_FLOW_PRINTS) : next;
          });
          setSummary(frame.summary);
        } else if (frame.kind === "status") {
          const st = frame.state === "connected" || frame.state === "reconnecting" ? frame.state : "connecting";
          setStatus(st);
          setDetail(frame.detail ?? null);
        }
      })
        .then(ch => {
          activeChannel = ch as never;
        })
        .catch(err => {
          if (disposed) return;
          setStatus("reconnecting");
          setDetail(err instanceof Error ? err.message : String(err));
        });

      return () => {
        disposed = true;
        if (activeChannel) activeChannel.onmessage = () => {};
        void stopOptionsFlow(underlying).catch(() => {});
      };
    }

    // Web browser fallback: direct public Deribit 1-shot REST seed + public WS
    let ws: WebSocket | null = null;
    let ring: OptionFlowPrint[] = [];

    void fetch(`https://www.deribit.com/api/v2/public/get_last_trades_by_currency?currency=${underlying}&kind=option&count=120`)
      .then(r => (r.ok ? r.json() : null))
      .then(json => {
        if (disposed || !json?.result?.trades) return;
        const parsed = (json.result.trades as unknown[])
          .map(parseDeribitOptionTrade)
          .filter((p): p is OptionFlowPrint => p !== null)
          .sort((a, b) => a.tsMs - b.tsMs);
        for (const p of parsed) ring = appendOptionPrint(ring, p);
        setPrints(ring);
        setSummary(summarizeOptionFlow(underlying, ring));
      })
      .catch(() => {});

    try {
      ws = new WebSocket("wss://www.deribit.com/ws/api/v2");
      ws.onopen = () => {
        if (disposed || !ws) return;
        setStatus("connected");
        setDetail(`Live Deribit ${underlying} options flow`);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "public/set_heartbeat", params: { interval: 30 } }));
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "public/subscribe", params: { channels: [`trades.option.${underlying}.raw`] } }));
      };
      ws.onmessage = event => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(event.data));
          if (msg?.method === "heartbeat" && msg?.params?.type === "test_request") {
            ws?.send(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "public/test", params: {} }));
            return;
          }
          const rows = msg?.params?.data;
          if (!Array.isArray(rows)) return;
          for (const raw of rows) {
            const p = parseDeribitOptionTrade(raw);
            if (!p) continue;
            ring = appendOptionPrint(ring, p);
          }
          setPrints(ring);
          setSummary(summarizeOptionFlow(underlying, ring));
        } catch {
          /* Ignore malformed frames. */
        }
      };
      ws.onclose = () => { if (!disposed) setStatus("reconnecting"); };
      ws.onerror = () => { if (!disposed) setStatus("reconnecting"); };
    } catch {
      setStatus("reconnecting");
    }

    return () => {
      disposed = true;
      try { ws?.close(); } catch { /* Ignore close errors. */ }
    };
  }, [underlying, enabled]);

  return { prints, summary, status, detail };
}
