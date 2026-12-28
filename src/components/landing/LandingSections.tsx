import Link from "next/link";
import { EXAMPLES } from "@/lib/local-research/examples";
import { IS_DESKTOP_EXPORT } from "@/lib/desktop/runtime";
import { ProductFigure } from "./ProductFigure";
import { captures } from "./landing-content";
import styles from "./landing.module.css";

export function CapabilitySections() {
  return (
    <section className={`${styles.capabilities} ${styles.container}`} aria-label="Inside ZTerminal">
      <article data-public-reveal="content" className={styles.capability} aria-labelledby="desktop-preview-heading">
        <div className={styles.capabilityCopy}>
          <p className={styles.eyebrow}>02 / Desktop preview 0.2.1</p>
          <h2 id="desktop-preview-heading">What the Linux build<br />lets you do today.</h2>
          <p>
            Run a native Rust and Tauri workstation on your machine. Open the bundled sample
            workspace immediately without sign-in, live feeds, or Python setup, then step through
            every trade on its immutable archived candles.
          </p>
          <div className={styles.sampleMetrics} aria-label="Bundled sample report summary">
            <div><span>Net return</span><strong>+0.33%</strong></div>
            <div><span>Max drawdown</span><strong>0.53%</strong></div>
            <div><span>Trades</span><strong>5</strong></div>
            <div><span>Sample bars</span><strong>128h</strong></div>
          </div>
          <p className={styles.sampleDisclaimer}>
            Sample figures from 128 synthetic hourly BTC/USDT bars — flagged{" "}
            <strong>Insufficient evidence</strong> inside the app. Not live performance.
          </p>
          <dl className={styles.capabilityList}>
            <div><dt>Trade-to-chart verification</dt><dd>Click any report trade to center entry and exit fills on the exact run dataset.</dd></div>
            <div><dt>Automatic local Python engine</dt><dd>Custom backtests provision a loopback virtual environment with vectorbt 0.28.1.</dd></div>
            <div><dt>Renderer safety &amp; fallback</dt><dd>Detects blank WebKitGTK canvases with reset and built-in SVG candle fallback.</dd></div>
          </dl>
          {!IS_DESKTOP_EXPORT && (
            <Link href="/download#linux" className={styles.textLink}>
              Inspect Linux 0.2.1 preview<span aria-hidden="true">↗</span>
            </Link>
          )}
        </div>
        <div className={styles.capabilityVisual}>
          <ProductFigure capture={captures.desktopTrade} eager />
        </div>
      </article>

      <article data-public-reveal="content" className={`${styles.capability} ${styles.researchCapability}`} aria-labelledby="evidence-heading">
        <div className={styles.capabilityCopy}>
          <p className={styles.eyebrow}>03 / Research with provenance</p>
          <h2 id="evidence-heading">Own the question.<br />Keep the evidence.</h2>
          <p>
            Use standard Python to express a strategy. Run it locally, then preserve the source,
            selected data, assumptions, and result together for inspection.
          </p>
          <dl className={styles.capabilityList}>
            <div><dt>Explicit assumptions</dt><dd>Fees, slippage, sizing, and historical range are attached before Run.</dd></div>
            <div><dt>Resampling diagnostics</dt><dd>IID closed-trade bootstrap and stationary daily block bootstrap in Monte Carlo.</dd></div>
            <div><dt>Traceable runs</dt><dd>Input, dataset, and result hashes stored in your local archive.</dd></div>
          </dl>
          <Link href="/docs/python-research" className={styles.textLink}>
            Read the Python research guide<span aria-hidden="true">↗</span>
          </Link>
        </div>
        <div className={styles.codeEvidence}>
          <div className={styles.codeHeader}>
            <span className={styles.codeDot} aria-hidden="true" />
            <span>moving_average.py</span>
            <span>Python / ZTerminal SDK</span>
          </div>
          <pre className={styles.codeSnippet}><code>{EXAMPLES[0].source}</code></pre>
          <div className={styles.codeFooter}>
            <span>Educational strategy example</span>
            <span>Local execution</span>
          </div>
          <div className={styles.evidenceLine}>
            <span aria-hidden="true">↓</span>
            <p>
              Source + data + assumptions<br />
              <strong>A reproducible research record.</strong>
            </p>
          </div>
        </div>
      </article>
    </section>
  );
}

export function EcosystemSection() {
  return (
    <section data-public-reveal="content" className={styles.ecosystem} aria-labelledby="ecosystem-heading">
      <div className={`${styles.container} ${styles.ecosystemLayout}`}>
        <div className={styles.ecosystemCopy}>
          <p className={styles.eyebrow}>04 / Platforms</p>
          <h2 id="ecosystem-heading">
            Browser access today.<br />
            <em>Native compute on your machine.</em>
          </h2>
          <p>
            Start immediately in any modern browser, run the Linux desktop preview locally, or
            pair the Windows Research Helper with your browser session.
          </p>
        </div>
        <div className={styles.platforms}>
          <div className={styles.platform}>
            <div>
              <h3>Web Terminal</h3>
              <p>Open charts, sample research, and saved workspaces in your browser.</p>
              <Link href="/workspaces" className={styles.textLink}>
                Open Web Terminal<span aria-hidden="true">↗</span>
              </Link>
            </div>
            <span className={`${styles.platformStatus} ${styles.statusLive}`}>Live</span>
          </div>

          <div className={styles.platform}>
            <div>
              <h3>Linux Desktop (0.2.1)</h3>
              <p>Native Rust/Tauri preview packaged as .deb (amd64) with bundled Python helper.</p>
              <Link href={IS_DESKTOP_EXPORT ? "/workspaces" : "/download#linux"} className={styles.textLink}>
                {IS_DESKTOP_EXPORT ? "Open workspaces" : "View Linux preview"}
                <span aria-hidden="true">↗</span>
              </Link>
            </div>
            <span className={`${styles.platformStatus} ${styles.statusPreview}`}>
              {IS_DESKTOP_EXPORT ? "Installed" : "Preview"}
            </span>
          </div>

          <div className={styles.platform}>
            <div>
              <h3>Windows</h3>
              <p>Python Research Helper 1.2.0-preview.1 is published; signed desktop installer is in development.</p>
              <Link href="/download#windows" className={styles.textLink}>
                View Windows status<span aria-hidden="true">↗</span>
              </Link>
            </div>
            <span className={`${styles.platformStatus} ${styles.statusMuted}`}>Helper preview</span>
          </div>
        </div>
      </div>
    </section>
  );
}

export function FinalCTA() {
  return (
    <section data-public-reveal="content" className={`${styles.finalSection} ${styles.container}`} aria-labelledby="final-heading">
      <p className={styles.eyebrow}>Start researching</p>
      <h2 id="final-heading">Research, <em>with context.</em></h2>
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
    </section>
  );
}
