"use client";

import { useState } from "react";
import { EXAMPLES } from "@/lib/local-research/examples";
import styles from "./landing.module.css";

type EvidenceTab = "assumptions" | "provenance" | "diagnostics";

const EVIDENCE_TABS: Record<
  EvidenceTab,
  { label: string; headline: string; items: string[] }
> = {
  assumptions: {
    label: "Assumptions",
    headline: "Explicit friction attached before Run",
    items: ["10 bps fees", "5 bps slippage", "Next-open fills", "No lookahead"],
  },
  provenance: {
    label: "Provenance",
    headline: "Cryptographic hashes stored locally",
    items: ["Source SHA-256", "Dataset SHA-256", "Result SHA-256", "Engine version"],
  },
  diagnostics: {
    label: "Diagnostics",
    headline: "Resampling beyond headline returns",
    items: ["IID trade bootstrap", "Daily block bootstrap", "Seeded reproducibility", "Overfitting check"],
  },
};

function renderHighlightedPython(source: string) {
  const keywords = /\b(import|as|def|return|int)\b/;
  const tokenRegex = /(#[^\n]*|"[^"]*"|\b(?:import|as|def|return|int)\b|\b(?:strategy|ema|crossover|crossunder|Strategy|get)\b|\b\d+\b)/g;

  return source.split("\n").map((line, lineIdx) => {
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    tokenRegex.lastIndex = 0;

    while ((match = tokenRegex.exec(line)) !== null) {
      if (match.index > lastIndex) {
        parts.push(line.slice(lastIndex, match.index));
      }
      const token = match[0];
      let cls = "";
      if (token.startsWith("#")) cls = styles.tokComment;
      else if (token.startsWith('"')) cls = styles.tokString;
      else if (keywords.test(token)) cls = styles.tokKeyword;
      else if (/^\d+$/.test(token)) cls = styles.tokNumber;
      else cls = styles.tokFn;

      parts.push(
        <span key={`${lineIdx}-${match.index}`} className={cls}>
          {token}
        </span>,
      );
      lastIndex = tokenRegex.lastIndex;
    }

    if (lastIndex < line.length) {
      parts.push(line.slice(lastIndex));
    }

    return (
      <span key={lineIdx} className={styles.codeLine}>
        <span className={styles.lineNum} aria-hidden="true">
          {String(lineIdx + 1).padStart(2, " ")}
        </span>
        <span>{parts.length > 0 ? parts : " "}</span>
      </span>
    );
  });
}

export function CodeEvidencePanel() {
  const [activeTab, setActiveTab] = useState<EvidenceTab>("assumptions");
  const current = EVIDENCE_TABS[activeTab];

  return (
    <div className={styles.codeEvidence}>
      <div className={styles.codeHeader}>
        <span className={styles.codeDot} aria-hidden="true" />
        <span>moving_average.py</span>
        <span>Python 3.12+ · ZTerminal SDK</span>
      </div>

      <pre className={styles.codeSnippet}>
        <code>{renderHighlightedPython(EXAMPLES[0].source.trimEnd())}</code>
      </pre>

      <div className={styles.evidenceDrawer}>
        <div className={styles.evidenceTabs} role="tablist" aria-label="Research record contents">
          {(Object.keys(EVIDENCE_TABS) as EvidenceTab[]).map((key) => {
            const selected = key === activeTab;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`${styles.evidenceTab} ${selected ? styles.evidenceTabActive : ""}`}
                onClick={() => setActiveTab(key)}
              >
                {EVIDENCE_TABS[key].label}
              </button>
            );
          })}
        </div>

        <div className={styles.evidenceBody} key={activeTab}>
          <p className={styles.evidenceHeadline}>{current.headline}</p>
          <div className={styles.evidenceChips}>
            {current.items.map((item) => (
              <span key={item}>{item}</span>
            ))}
          </div>
        </div>
      </div>

      <div className={styles.codeFooter}>
        <span>Educational strategy example · Local execution</span>
        <span>No server compute</span>
      </div>
    </div>
  );
}
