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
        <div className={styles.lightHorizon} />
      </div>
      <div className={styles.heroCopy}>
        <p className={styles.eyebrow}>Web &amp; Linux Preview · 0.2.1</p>
        <h1 id="hero-heading" className={styles.heroTitle}>
          <span>See Further.</span>
          <em>Guess Less.</em>
        </h1>
        <p className={styles.heroLead}>
          Charts, order flow context, and local Python backtesting in one workstation.
          Start in your browser or inspect the 0.2.1 Linux desktop preview.
        </p>
        <div className={styles.actions}>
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
        <p className={styles.heroNote}>
          Browser workspace live<span aria-hidden="true">·</span>Linux .deb amd64 preview<span aria-hidden="true">·</span>Local Python 3.12+ engine
        </p>
      </div>
      <div className={`${styles.heroStage} ${styles.container}`}>
        <ProductFigure capture={captures.desktopSample} hero />
      </div>
      <div className={`${styles.proposition} ${styles.container}`}>
        <p className={styles.eyebrow}>One environment. Local evidence.</p>
        <p>
          Most trading research splits charting, code, and reports across separate tools.{" "}
          <span>ZTerminal keeps the dataset, strategy, and archived fills together.</span>
        </p>
        <div className={styles.tenets}>
          <span>Offline sample workspace</span>
          <span>Standard Python &amp; vectorbt</span>
          <span>SHA-256 run provenance</span>
        </div>
      </div>
    </section>
  );
}
