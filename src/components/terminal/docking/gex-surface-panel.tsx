"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useGexSurface } from "@/lib/gex/use-gex-surface";
import { useOptionsFlow } from "@/lib/gex/use-options-flow";
import { formatCompactUsd } from "@/lib/chart/overlays/big-trades";
import type { DealerConvention, IvTermPoint } from "@/lib/gex/types";

type HubTab = "flow" | "gex" | "skew";
type FlowFilter = "all" | "blocks" | "sweeps" | "50k" | "250k" | "calls" | "puts" | "bullish" | "bearish";

export function GexSurfacePanel() {
  const [underlying, setUnderlying] = useState<"BTC" | "ETH">("BTC");
  const [tab, setTab] = useState<HubTab>("flow");
  const [convention, setConvention] = useState<DealerConvention>("DEALER_LONG_CALLS_SHORT_PUTS");
  const [maxDte, setMaxDte] = useState<number | undefined>(undefined);
  const [flowFilter, setFlowFilter] = useState<FlowFilter>("all");

  const { profile, error, isLive, isDegraded } = useGexSurface(underlying, {
    dealerConvention: convention,
    maxDteDays: maxDte,
  });
  const { prints, summary, status: flowStatus, detail: flowDetail } = useOptionsFlow(underlying, true);

  const formatUsd = (val: number | null | undefined) => {
    if (val == null || !Number.isFinite(val)) return "N/A";
    return `$${val.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  };

  const formatGex = (val: number | null | undefined) => {
    if (val == null || !Number.isFinite(val)) return "N/A";
    const abs = Math.abs(val);
    if (abs >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `$${(val / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `$${(val / 1e3).toFixed(2)}K`;
    return `$${val.toFixed(0)}`;
  };

  const filteredPrints = useMemo(() => {
    return [...prints].reverse().filter(p => {
      switch (flowFilter) {
        case "blocks": return p.isBlock;
        case "sweeps": return p.isSweep;
        case "50k": return p.premiumUsd >= 50_000;
        case "250k": return p.premiumUsd >= 250_000;
        case "calls": return p.optionType === "call";
        case "puts": return p.optionType === "put";
        case "bullish": return p.sentiment === "bullish";
        case "bearish": return p.sentiment === "bearish";
        default: return true;
      }
    }).slice(0, 120);
  }, [prints, flowFilter]);

  const totalPrem = summary.totalCallPremiumUsd + summary.totalPutPremiumUsd;
  const callSharePct = totalPrem > 0 ? (summary.totalCallPremiumUsd / totalPrem) * 100 : 50;

  const isUnavailable = profile.health === "UNAVAILABLE" || profile.health === "FAILED";
  const spot = profile.indexPrice;
  const filteredStrikes = spot > 0
    ? profile.strikes.filter(s => s.strike >= spot * 0.7 && s.strike <= spot * 1.3).slice(0, 24)
    : profile.strikes.slice(0, 24);
  const maxStrikeGex = Math.max(1, ...filteredStrikes.map(s => Math.max(s.callGex, s.putGex)));

  return (
    <section className="zt-gex-panel flex flex-col h-full bg-background text-foreground text-xs" aria-label="Options Flow and GEX Hub" data-testid="gex-surface-panel">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 border-b border-border bg-muted/20">
        <div className="flex items-center gap-2">
          <b>{underlying} Options Flow & GEX</b>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 font-mono border border-violet-500/25">
            DERIBIT · $0
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <select
            aria-label="Options underlying"
            className="bg-secondary text-foreground text-[11px] rounded px-1.5 py-0.5 border border-border"
            value={underlying}
            onChange={e => setUnderlying(e.target.value as "BTC" | "ETH")}
          >
            <option value="BTC">BTC</option>
            <option value="ETH">ETH</option>
          </select>
          <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
            (tab === "flow" ? flowStatus === "connected" : isLive)
              ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/25"
              : isDegraded || flowStatus === "reconnecting"
                ? "bg-amber-500/10 text-amber-400 border border-amber-500/25"
                : "bg-white/[0.06] text-muted-foreground border border-white/[0.1]"
          }`}>
            {tab === "flow" ? flowStatus.toUpperCase() : profile.health}
          </span>
        </div>
      </header>

      {/* Tabs */}
      <nav className="flex items-center gap-1 px-2 py-1 border-b border-border bg-card/60" role="tablist" aria-label="Options views">
        {([
          { id: "flow", label: `Live Flow (${prints.length})` },
          { id: "gex", label: "GEX & DEX Surface" },
          { id: "skew", label: "IV Term & Skew" },
        ] as const).map(item => (
          <button
            key={item.id}
            role="tab"
            type="button"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={`px-2 py-1 rounded-[4px] text-[11px] font-medium transition-colors ${
              tab === item.id ? "bg-[#b5a2e8]/20 text-[#e4dcff] border border-[#b5a2e8]/40" : "text-muted-foreground hover:text-foreground border border-transparent"
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {/* TAB 1: LIVE FLOW TAPE */}
      {tab === "flow" && (
        <div className="flex flex-col flex-1 min-h-0">
          {/* Net Premium Meter */}
          <div className="px-2 py-2 border-b border-border bg-card space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="text-emerald-400">CALLS {formatCompactUsd(summary.totalCallPremiumUsd)}</span>
              <span className={summary.netPremiumUsd >= 0 ? "text-emerald-300 font-semibold" : "text-rose-300 font-semibold"}>
                NET {summary.netPremiumUsd >= 0 ? "+" : "-"}{formatCompactUsd(Math.abs(summary.netPremiumUsd))}
              </span>
              <span className="text-rose-400">PUTS {formatCompactUsd(summary.totalPutPremiumUsd)}</span>
            </div>
            <div className="h-1.5 w-full rounded-full overflow-hidden bg-rose-500/30">
              <div className="h-full bg-emerald-400 transition-all" style={{ width: `${callSharePct.toFixed(1)}%` }} />
            </div>
            <div className="flex items-center justify-between text-[10px] text-muted-foreground font-mono">
              <span>Blocks: {summary.blockCount}</span>
              <span>Sweeps: {summary.sweepCount}</span>
              <span>C/P: {summary.callPutRatio.toFixed(2)}</span>
            </div>
          </div>

          {/* 1-Click Filter Chips */}
          <div className="flex flex-wrap gap-1 px-2 py-1.5 border-b border-border bg-muted/10">
            {([
              ["all", "All"], ["blocks", "Blocks"], ["sweeps", "Sweeps"],
              ["50k", "≥$50K"], ["250k", "≥$250K"], ["calls", "Calls"],
              ["puts", "Puts"], ["bullish", "Bullish"], ["bearish", "Bearish"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={flowFilter === key}
                onClick={() => setFlowFilter(key)}
                className={`px-1.5 py-0.5 rounded-[4px] text-[10px] border transition-colors ${
                  flowFilter === key
                    ? "bg-violet-500/20 border-violet-400/50 text-violet-200 font-semibold"
                    : "border-white/[0.08] text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {filteredPrints.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-4 text-center text-muted-foreground" role="status">
              <b className="text-xs text-foreground mb-1">
                {prints.length === 0 ? "Listening to Deribit Options Tape" : "No prints match this filter"}
              </b>
              <p className="text-[11px] max-w-xs">{flowDetail ?? "Live BTC/ETH options flow streams directly over Deribit public WebSocket."}</p>
            </div>
          ) : (
            <div className="flex-1 overflow-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-muted text-[10px] text-muted-foreground border-b border-border">
                  <tr>
                    <th className="py-1 px-2">Time</th>
                    <th className="py-1 px-2">Contract</th>
                    <th className="py-1 px-2">Side</th>
                    <th className="py-1 px-2 text-right">Premium</th>
                    <th className="py-1 px-2 text-right">Δ Notional</th>
                    <th className="py-1 px-2 text-right">IV</th>
                    <th className="py-1 px-2 text-right">Tag</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-[10px] divide-y divide-border/40">
                  {filteredPrints.map(p => (
                    <tr key={p.id} className="hover:bg-white/[0.04]">
                      <td className="py-1 px-2 text-muted-foreground">{new Date(p.tsMs).toLocaleTimeString()}</td>
                      <td className={`py-1 px-2 font-semibold ${p.optionType === "call" ? "text-emerald-400" : "text-rose-400"}`}>
                        {p.instrument}
                      </td>
                      <td className={`py-1 px-2 ${p.sentiment === "bullish" ? "text-emerald-300" : "text-rose-300"}`}>
                        {p.side.toUpperCase()} {p.contracts}
                      </td>
                      <td className="py-1 px-2 text-right font-semibold">{formatCompactUsd(p.premiumUsd)}</td>
                      <td className="py-1 px-2 text-right text-muted-foreground">{formatCompactUsd(p.deltaNotionalUsd)}</td>
                      <td className="py-1 px-2 text-right text-muted-foreground">{(p.iv * 100).toFixed(0)}%</td>
                      <td className="py-1 px-2 text-right">
                        {p.isBlock ? <span className="px-1 rounded bg-amber-500/20 text-amber-300">BLK</span>
                          : p.isSweep ? <span className="px-1 rounded bg-cyan-500/20 text-cyan-300">SWP</span>
                            : <span className="text-muted-foreground">{p.moneyness}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: GEX & DEX SURFACE */}
      {tab === "gex" && (
        <div className="flex flex-col flex-1 min-h-0">
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 border-b border-border bg-muted/10 text-[10px]">
            <div className="flex items-center gap-1">
              {([
                [undefined, "All Exp"],
                [7, "≤7D"],
                [30, "≤30D"],
              ] as const).map(([val, label]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={maxDte === val}
                  onClick={() => setMaxDte(val)}
                  className={`px-1.5 py-0.5 rounded-[4px] border ${maxDte === val ? "border-violet-400/50 bg-violet-500/20 text-violet-200" : "border-white/[0.08] text-muted-foreground"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <select
              aria-label="Dealer convention"
              className="bg-secondary text-foreground text-[10px] rounded px-1.5 py-0.5 border border-border"
              value={convention}
              onChange={e => setConvention(e.target.value as DealerConvention)}
            >
              <option value="DEALER_LONG_CALLS_SHORT_PUTS">Long C / Short P</option>
              <option value="DEALER_SHORT_ALL">Short All Gamma</option>
            </select>
          </div>

          <div className="grid grid-cols-5 gap-2 p-2 border-b border-border bg-card text-[11px]">
            <div>
              <div className="text-muted-foreground text-[10px]">Spot</div>
              <div className="font-mono font-semibold">{spot > 0 ? formatUsd(spot) : "—"}</div>
            </div>
            <div>
              <div className="text-muted-foreground text-[10px]">γ Flip</div>
              <div className="font-mono font-semibold text-amber-400">{profile.gammaFlip ? formatUsd(profile.gammaFlip) : "—"}</div>
            </div>
            <div>
              <div className="text-muted-foreground text-[10px]">Call Wall</div>
              <div className="font-mono font-semibold text-emerald-400">{formatUsd(profile.callOiWall)}</div>
            </div>
            <div>
              <div className="text-muted-foreground text-[10px]">Put Wall</div>
              <div className="font-mono font-semibold text-rose-400">{formatUsd(profile.putOiWall)}</div>
            </div>
            <div>
              <div className="text-muted-foreground text-[10px]">Max Pain</div>
              <div className="font-mono font-semibold text-violet-300">{formatUsd(profile.maxPainStrike)}</div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 px-2 py-1 border-b border-border bg-muted/10 text-[10px] font-mono">
            <div><span className="text-muted-foreground">Net GEX: </span><span className={profile.netGex >= 0 ? "text-emerald-400" : "text-rose-400"}>{formatGex(profile.netGex)}</span></div>
            <div><span className="text-muted-foreground">Net DEX: </span><span className={(profile.totalNetDex ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"}>{formatGex(profile.totalNetDex)}</span></div>
            <div className="text-right"><span className="text-muted-foreground">25Δ Skew: </span><span>{profile.ivSkew25d != null ? `${(profile.ivSkew25d * 100).toFixed(1)}%` : "—"}</span></div>
          </div>

          {isUnavailable || (!isLive && !profile.strikes.length) ? (
            <div className="flex-1 flex flex-col items-center justify-center p-4 text-center text-muted-foreground" role="status">
              <b className="text-sm font-semibold mb-1 text-foreground">{isUnavailable ? "FEED: UNAVAILABLE" : "FEED: CONNECTING"}</b>
              <p className="text-xs max-w-sm">{error ?? "Connecting directly to Deribit options chain."}</p>
            </div>
          ) : (
            <div className="flex-1 overflow-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-muted text-[10px] text-muted-foreground border-b border-border">
                  <tr>
                    <th className="py-1 px-2">Strike</th>
                    <th className="py-1 px-2 text-right">Call GEX</th>
                    <th className="py-1 px-2 w-24 text-center">Profile</th>
                    <th className="py-1 px-2 text-right">Put GEX</th>
                    <th className="py-1 px-2 text-right">Net GEX</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-[10px] divide-y divide-border/40">
                  {filteredStrikes.map(s => {
                    const isAtm = spot > 0 && Math.abs(s.strike - spot) / spot < 0.015;
                    const isFlip = profile.gammaFlip && Math.abs(s.strike - profile.gammaFlip) / profile.gammaFlip < 0.015;
                    const cPct = Math.min(100, (s.callGex / maxStrikeGex) * 100);
                    const pPct = Math.min(100, (s.putGex / maxStrikeGex) * 100);
                    return (
                      <tr key={s.strike} className={isAtm ? "bg-violet-500/10 font-semibold" : isFlip ? "bg-amber-500/10 font-semibold" : "hover:bg-white/[0.03]"}>
                        <td className="py-1 px-2 flex items-center gap-1">
                          <span>{s.strike.toLocaleString()}</span>
                          {isAtm && <span className="text-[9px] px-1 rounded bg-violet-500 text-white font-sans">ATM</span>}
                          {isFlip && <span className="text-[9px] px-1 rounded bg-amber-500 text-black font-sans">FLIP</span>}
                        </td>
                        <td className="py-1 px-2 text-right text-emerald-400">{formatGex(s.callGex)}</td>
                        <td className="py-1 px-2">
                          <div className="flex items-center gap-0.5 h-2">
                            <div className="flex-1 flex justify-end"><div className="h-2 rounded-l bg-rose-500/75" style={{ width: `${pPct}%` }} /></div>
                            <div className="flex-1 flex justify-start"><div className="h-2 rounded-r bg-emerald-500/75" style={{ width: `${cPct}%` }} /></div>
                          </div>
                        </td>
                        <td className="py-1 px-2 text-right text-rose-400">{formatGex(s.putGex)}</td>
                        <td className={`py-1 px-2 text-right ${s.netGex >= 0 ? "text-emerald-400" : "text-rose-400"}`}>{formatGex(s.netGex)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: IV TERM STRUCTURE & SKEW */}
      {tab === "skew" && (
        <div className="flex flex-col flex-1 min-h-0 p-3 gap-3">
          <div className="grid grid-cols-3 gap-2 rounded-[6px] border border-border bg-card p-2 text-[11px]">
            <div>
              <div className="text-[10px] text-muted-foreground">25Δ Risk Reversal (P − C)</div>
              <div className="font-mono font-semibold text-violet-300">
                {profile.ivSkew25d != null ? `${(profile.ivSkew25d * 100).toFixed(2)}%` : "Unavailable"}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Expiries Tracked</div>
              <div className="font-mono font-semibold">{profile.termStructure?.length ?? 0}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted-foreground">Max Pain Strike</div>
              <div className="font-mono font-semibold text-amber-300">{formatUsd(profile.maxPainStrike)}</div>
            </div>
          </div>
          <IvTermCanvas points={profile.termStructure ?? []} />
        </div>
      )}

      <footer className="px-2 py-1 border-t border-border bg-muted/20 text-[10px] text-muted-foreground flex justify-between items-center">
        <span>Estimates only · local Rust Black-Scholes compute</span>
        <span>Updated: {profile.timestamp ? new Date(profile.timestamp).toLocaleTimeString() : "—"}</span>
      </footer>
    </section>
  );
}

function IvTermCanvas({ points }: { points: readonly IvTermPoint[] }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !points.length) return;
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width > 0 ? rect.width : 460;
      const h = rect.height > 0 ? rect.height : 180;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      const padL = 40, padR = 16, padT = 18, padB = 26;
      const sorted = [...points].sort((a, b) => a.dteDays - b.dteDays);
      const minX = sorted[0].dteDays;
      const maxX = Math.max(minX + 1, sorted[sorted.length - 1].dteDays);
      const minY = Math.min(...sorted.map(p => p.atmIv)) * 0.9;
      const maxY = Math.max(minY + 0.05, Math.max(...sorted.map(p => p.atmIv)) * 1.1);
      const sx = (d: number) => padL + ((d - minX) / (maxX - minX)) * (w - padL - padR);
      const sy = (iv: number) => h - padB - ((iv - minY) / (maxY - minY)) * (h - padT - padB);
      ctx.strokeStyle = "rgba(255,255,255,0.1)";
      ctx.lineWidth = 1;
      for (let i = 0; i <= 3; i++) {
        const y = padT + ((h - padT - padB) * i) / 3;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        const ivVal = maxY - ((maxY - minY) * i) / 3;
        ctx.fillStyle = "#a5a0b8";
        ctx.font = "10px ui-monospace, monospace";
        ctx.textAlign = "right";
        ctx.fillText(`${(ivVal * 100).toFixed(0)}%`, padL - 6, y + 3);
      }
      ctx.strokeStyle = "#c4b5fd";
      ctx.lineWidth = 2;
      ctx.beginPath();
      sorted.forEach((p, i) => {
        const x = sx(p.dteDays), y = sy(p.atmIv);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      for (const p of sorted) {
        const x = sx(p.dteDays), y = sy(p.atmIv);
        ctx.fillStyle = "#a78bfa";
        ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#cfcadc";
        ctx.textAlign = "center";
        ctx.font = "9px ui-monospace, monospace";
        ctx.fillText(`${Math.round(p.dteDays)}d`, x, h - 8);
      }
      ctx.restore();
    };
    draw();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [points]);

  if (!points.length) {
    return <p className="text-xs text-muted-foreground" role="status">Waiting for multi-expiry Deribit IV term structure data.</p>;
  }
  return <canvas ref={ref} role="img" aria-label="Deribit ATM implied volatility term structure curve" className="w-full h-[200px] block rounded-[6px] border border-border bg-card" />;
}
