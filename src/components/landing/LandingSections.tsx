import Link from "next/link";
import { IS_DESKTOP_EXPORT } from "@/lib/desktop/runtime";
import { TradeInspectorShowcase } from "./TradeInspectorShowcase";
import { CodeEvidencePanel } from "./CodeEvidencePanel";
import styles from "./landing.module.css";

export function CapabilitySections() {
  return (
    <section className={`${styles.capabilities} ${styles.container}`} aria-label="Inside ZTerminal">
      <TradeInspectorShowcase />

      <article className={`${styles.capability} ${styles.researchCapability}`} aria-labelledby="evidence-heading">
        <div className={styles.capabilityCopy}>
          <p className={styles.eyebrow}>03 / Standard Python, local compute</p>
          <h2 id="evidence-heading">
            Own the rule.<br />
            <em>Keep the evidence.</em>
          </h2>
          <p>
            Write strategies in familiar Python with NumPy, pandas, and vectorbt running on your
            own hardware. Every result binds the executed code, dataset snapshot, and friction
            assumptions together for inspection.
          </p>
          <dl className={styles.capabilityList}>
            <div>
              <dt>Explicit assumptions</dt>
              <dd>Fees, slippage, cash allocation, and completed-bar fill timing declared before Run.</dd>
            </div>
            <div>
              <dt>Bootstrap diagnostics</dt>
              <dd>Seeded IID trade resampling and stationary daily block bootstrap in Monte Carlo.</dd>
            </div>
            <div>
              <dt>Cryptographic provenance</dt>
              <dd>Source, dataset, and result SHA-256 hashes archived directly on your device.</dd>
            </div>
          </dl>
          <Link href="/docs/python-research" className={styles.textLink}>
            Read the Python research guide<span aria-hidden="true">↗</span>
          </Link>
        </div>

        <CodeEvidencePanel />
      </article>
    </section>
  );
}

export function EcosystemSection() {
  return (
    <section className={styles.ecosystem} aria-labelledby="ecosystem-heading">
      <div className={styles.container}>
        <div className={styles.ecosystemHeader}>
          <p className={styles.eyebrow}>04 / Browser &amp; desktop</p>
          <h2 id="ecosystem-heading">
            Open in your browser.<br />
            <em>Run natively on your machine.</em>
          </h2>
          <p>
            Start immediately on the web with zero installation, or choose a local runtime when
            you want native desktop speed and offline Python execution.
          </p>
        </div>

        <div className={styles.platformGrid}>
          <div className={styles.platformCard}>
            <div className={styles.platformTop}>
              <h3>Web Terminal</h3>
              <span className={`${styles.platformStatus} ${styles.statusLive}`}>Live</span>
            </div>
            <p>
              Launch charts, inspect the archived research report, and manage local workspaces in
              any modern browser.
            </p>
            <div className={styles.platformSpec}>
              <span>Zero install · Saved locally</span>
              <span>Pair Windows Helper anytime</span>
            </div>
            <div className={styles.platformActions}>
              <Link href="/workspaces" className={styles.primaryButtonSmall}>
                Open Web Terminal<span aria-hidden="true">↗</span>
              </Link>
            </div>
          </div>

          <div className={`${styles.platformCard} ${styles.platformCardFeatured}`}>
            <div className={styles.platformTop}>
              <h3>Linux Desktop</h3>
              <span className={`${styles.platformStatus} ${styles.statusPreview}`}>
                {IS_DESKTOP_EXPORT ? "Installed" : "Preview · v0.2.1"}
              </span>
            </div>
            <p>
              Native Rust &amp; Tauri v2 workstation with bundled offline sample workspace and
              automatic loopback Python research engine.
            </p>
            <div className={styles.platformSpec}>
              <span>.deb (amd64) · 20.8 MiB · Unsigned preview</span>
              <span>Tested: Debian 13 (Cutefish 1.0) · SHA-256 published</span>
            </div>
            <div className={styles.platformActions}>
              {IS_DESKTOP_EXPORT ? (
                <Link href="/workspaces" className={styles.primaryButtonSmall}>
                  Open workspaces<span aria-hidden="true">↗</span>
                </Link>
              ) : (
                <>
                  <a href="/download/linux" className={styles.primaryButtonSmall}>
                    Download for Linux<span aria-hidden="true">↓</span>
                  </a>
                  <Link href="/download#linux" className={styles.textLinkMuted}>
                    Checksum &amp; guide<span aria-hidden="true">→</span>
                  </Link>
                </>
              )}
            </div>
          </div>

          <div className={styles.platformCard}>
            <div className={styles.platformTop}>
              <h3>Windows</h3>
              <span className={`${styles.platformStatus} ${styles.statusMuted}`}>
                Helper 1.2.0-preview.1
              </span>
            </div>
            <p>
              Portable Python Research Helper is available to run local backtests from your
              browser. The signed native desktop installer is in development.
            </p>
            <div className={styles.platformSpec}>
              <span>Windows x64 portable zip · 170 MiB</span>
              <span>Native installer pending signing</span>
            </div>
            <div className={styles.platformActions}>
              <Link href="/download#windows" className={styles.textLink}>
                View Windows options<span aria-hidden="true">→</span>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function FinalCTA() {
  return (
    <section className={styles.finalSection} aria-labelledby="final-heading">
      <div className={styles.finalGlow} aria-hidden="true" />
      <div className={styles.container}>
        <p className={styles.eyebrow}>Start researching</p>
        <h2 id="final-heading">
          Research, <em>with context.</em>
        </h2>
        <p>Follow the market. Test the rule. Keep the evidence.</p>
        <div className={styles.actions}>
          <Link href="/workspaces" className={styles.primaryButton}>
            Open ZTerminal<span aria-hidden="true">↗</span>
          </Link>
          {!IS_DESKTOP_EXPORT ? (
            <Link href="/download" className={styles.secondaryButton}>
              Download Desktop Preview<span aria-hidden="true">↓</span>
            </Link>
          ) : (
            <Link href="/docs" className={styles.textLink}>
              Read the documentation<span aria-hidden="true">↗</span>
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
