import Link from "next/link";
import { IS_DESKTOP_EXPORT } from "@/lib/desktop/runtime";
import { ProductFigure } from "./ProductFigure";
import { captures } from "./landing-content";
import { HeroAtmosphere } from "./HeroAtmosphere";
import styles from "./landing.module.css";

export function LandingHero() {
  return (
    <section className={styles.hero} aria-labelledby="hero-heading" data-hero-scene="">
      <HeroAtmosphere />
      <div className={styles.heroAtmosphere} aria-hidden="true">
        <div className={styles.lightVault} />
        <div className={styles.lightBeam} />
        <div className={styles.lightHorizon} />
        <div className={styles.sceneGrain} />
      </div>

      <div className={styles.heroCopy}>
        <p className={`${styles.eyebrow} ${styles.heroEnterDecor}`}>
          <span className={styles.signal} aria-hidden="true" />
          A market research workstation
        </p>
        <h1 id="hero-heading" className={`${styles.heroTitle} ${styles.heroEnterLead}`}>
          <span>See Further.</span>
          <em>Guess Less.</em>
        </h1>
        <p className={`${styles.heroLead} ${styles.heroEnterSupport}`}>
          Charts, order flow context, and local Python backtesting in one workspace.
          Move from a market observation to verified trade evidence without breaking context.
        </p>
        <div className={`${styles.actions} ${styles.heroEnterActions}`}>
          <Link href="/workspaces" className={styles.primaryButton}>
            Open Web Terminal
            <span aria-hidden="true">↗</span>
          </Link>
          {!IS_DESKTOP_EXPORT && (
            <Link href="/download" className={styles.secondaryButton}>
              Download Desktop Preview
              <span aria-hidden="true">↓</span>
            </Link>
          )}
        </div>
        <p className={`${styles.heroNote} ${styles.heroEnterDecor}`}>
          Browser terminal live<span aria-hidden="true">·</span>Local Python execution<span aria-hidden="true">·</span>Archived trade provenance
        </p>
      </div>

      <div className={`${styles.heroStage} ${styles.container} ${styles.heroEnterStage}`}>
        <div className={styles.stageLight} aria-hidden="true" />
        <div className={styles.heroBezel}>
          <div className={styles.windowChrome} aria-hidden="true">
            <div className={styles.windowDots}>
              <span />
              <span />
              <span />
            </div>
            <div className={styles.windowMeta}>
              <span>BTC/USDT · 1H ARCHIVED</span>
              <span>PYTHON STRATEGY</span>
              <span>LOCAL WORKSPACE</span>
            </div>
          </div>
          <ProductFigure capture={captures.workspace} hero bare />
        </div>
        <div className={styles.productCaption}>
          <span>{captures.workspace.label}</span>
          <span>{captures.workspace.context}</span>
        </div>
      </div>

      <div className={`${styles.proposition} ${styles.container}`}>
        <p className={styles.eyebrow}>One environment. One continuous process.</p>
        <p>
          Most trading research splits charting, code, and reports across disconnected tools.{" "}
          <span>ZTerminal keeps the market canvas, Python rule, and archived fills in one local workspace.</span>
        </p>
        <div className={styles.tenets}>
          <span>Market &amp; order-flow context</span>
          <span>Standard Python &amp; vectorbt</span>
          <span>SHA-256 run provenance</span>
        </div>
      </div>
    </section>
  );
}
