"use client";

import Link from "next/link";
import { useState } from "react";
import { ProductFigure } from "./ProductFigure";
import { captures, sampleTrades } from "./landing-content";
import styles from "./landing.module.css";

type LensView = "trade" | "market";

export function TradeInspectorShowcase() {
  const [selectedTradeId, setSelectedTradeId] = useState<string>(sampleTrades[0].id);
  const [lens, setLens] = useState<LensView>("trade");

  const activeTrade = sampleTrades.find((t) => t.id === selectedTradeId) ?? sampleTrades[0];

  return (
    <article
      className={styles.capability}
      aria-labelledby="trade-inspection-heading"
    >
      <div className={styles.capabilityCopy}>
        <p className={styles.eyebrow}>02 / Trade-to-chart verification</p>
        <h2 id="trade-inspection-heading">
          Click any trade.<br />
          <em>Land on the fill.</em>
        </h2>
        <p>
          Every report row stays pinned to the immutable archived dataset that generated it.
          Select a trade to inspect its exact entry and exit fills—never silently overwritten
          by a later market refresh.
        </p>

        <div className={styles.tradeLedger} role="group" aria-label="Sample trade fills">
          {sampleTrades.map((trade) => {
            const active = trade.id === activeTrade.id;
            return (
              <button
                key={trade.id}
                type="button"
                className={`${styles.tradeRow} ${active ? styles.tradeRowActive : ""}`}
                aria-pressed={active}
                onClick={() => {
                  setSelectedTradeId(trade.id);
                  setLens("trade");
                }}
              >
                <span className={styles.tradeIndex}>#{trade.index}</span>
                <span className={styles.tradeMain}>
                  <strong>{trade.side}</strong>
                  <span>{trade.entryTime} → {trade.exitTime.replace("2025-01-01 ", "").replace("2025-01-02 ", "")}</span>
                </span>
                <span className={trade.positive ? styles.pnlPos : styles.pnlNeg}>
                  {trade.returnPct}
                </span>
              </button>
            );
          })}
        </div>

        <div className={styles.tradeDetailCard} aria-live="polite">
          <div className={styles.tradeDetailMeta}>
            <span>Trade {activeTrade.index} · {activeTrade.entryPrice} → {activeTrade.exitPrice}</span>
            <span className={styles.evidenceFlag}>Sample · Insufficient evidence</span>
          </div>
          <p>{activeTrade.note}</p>
        </div>

        <div className={styles.inlineLinks}>
          <Link href="/research/example" className={styles.textLink}>
            Inspect full example report<span aria-hidden="true">↗</span>
          </Link>
          <Link href="/workspaces" className={styles.textLinkMuted}>
            Open sample workspace<span aria-hidden="true">↗</span>
          </Link>
        </div>
      </div>

      <div className={styles.capabilityVisual}>
        <div className={styles.lensHeader}>
          <div className={styles.lensTabs} role="tablist" aria-label="Chart inspection view">
            <button
              type="button"
              role="tab"
              aria-selected={lens === "trade"}
              className={`${styles.lensTab} ${lens === "trade" ? styles.lensTabActive : ""}`}
              onClick={() => setLens("trade")}
            >
              Trade fill inspection
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={lens === "market"}
              className={`${styles.lensTab} ${lens === "market" ? styles.lensTabActive : ""}`}
              onClick={() => setLens("market")}
            >
              Market canvas &amp; studies
            </button>
          </div>
          <span className={styles.lensBadge}>
            {lens === "trade" ? "128h synthetic sample" : "Archived BTC/USDT 1h"}
          </span>
        </div>

        <div className={styles.lensStage}>
          <div className={`${styles.lensPanel} ${lens === "trade" ? styles.lensPanelActive : ""}`}>
            <ProductFigure capture={captures.desktopTrade} eager />
          </div>
          <div className={`${styles.lensPanel} ${lens === "market" ? styles.lensPanelActive : ""}`}>
            <ProductFigure capture={captures.market} eager />
          </div>
        </div>
      </div>
    </article>
  );
}
