import Link from "next/link";
import Image from "next/image";
import { IS_DESKTOP_EXPORT } from "@/lib/desktop/runtime";
import styles from "./public-shared.module.css";

export function PublicFooter() {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <div className={styles.footerBrandRow}>
          <div className={styles.brand}>
            <span className={styles.brandMarkFrame}>
              <Image
                src="/brand/app-icon.svg"
                alt="ZTerminal brand mark"
                width={56}
                height={56}
                unoptimized
                className={styles.brandMarkImage}
              />
            </span>
            <span className={styles.brandName}>ZTerminal</span>
          </div>
          <div className={styles.footerStatusIndicator}>
            <span className={styles.footerStatusDot} aria-hidden="true" />
            <span>Web terminal live · Linux desktop preview 0.2.1</span>
          </div>
        </div>

        <div className={styles.footerColumns}>
          <div className={styles.footerCol}>
            <p className={styles.footerColHeading}>Product</p>
            <ul className={styles.footerColList}>
              <li>
                <Link href="/">Overview</Link>
              </li>
              <li>
                <Link href="/research">Research loop</Link>
              </li>
              <li>
                <Link href="/research/example">Example report</Link>
              </li>
              {!IS_DESKTOP_EXPORT && (
                <li>
                  <Link href="/download">Download desktop</Link>
                </li>
              )}
              <li>
                <Link href="/workspaces">Open Web Terminal</Link>
              </li>
            </ul>
          </div>

          <div className={styles.footerCol}>
            <p className={styles.footerColHeading}>Documentation</p>
            <ul className={styles.footerColList}>
              <li>
                <Link href="/docs">Docs overview</Link>
              </li>
              {!IS_DESKTOP_EXPORT && (
                <li>
                  <Link href="/docs/linux/install">Linux installation</Link>
                </li>
              )}
              {!IS_DESKTOP_EXPORT && (
                <li>
                  <Link href="/docs/windows/install">Windows installation</Link>
                </li>
              )}
              <li>
                <Link href="/docs/python-research">Python Research API</Link>
              </li>
              <li>
                <Link href="/docs/backtesting">Backtesting &amp; AI guide</Link>
              </li>
              <li>
                <Link href="/docs/zscript">ZScript migration</Link>
              </li>
            </ul>
          </div>

          <div className={styles.footerCol}>
            <p className={styles.footerColHeading}>Methodology</p>
            <ul className={styles.footerColList}>
              <li>
                <Link href="/research#loop">6-stage research loop</Link>
              </li>
              <li>
                <Link href="/research#code-heading">Vectorized simulation</Link>
              </li>
              <li>
                <Link href="/research#boundary-heading">Local compute boundary</Link>
              </li>
              {!IS_DESKTOP_EXPORT && (
                <li>
                  <Link href="/download#verification">SHA-256 verification</Link>
                </li>
              )}
            </ul>
          </div>

          <div className={styles.footerCol}>
            <p className={styles.footerColHeading}>Platforms</p>
            <ul className={styles.footerColList}>
              <li>
                <a
                  href="https://github.com/zephyriaa/zterminal"
                  target="_blank"
                  rel="noreferrer"
                >
                  GitHub repository ↗
                </a>
              </li>
              <li>
                <span className={styles.footerStaticItem}>Linux: .deb amd64 (0.2.1 preview)</span>
              </li>
              <li>
                <span className={styles.footerStaticItem}>Windows Helper: 1.2.0-preview.1</span>
              </li>
              <li>
                <span className={styles.footerStaticItem}>Runtime: Rust / Tauri v2 / Python 3.12+</span>
              </li>
            </ul>
          </div>
        </div>

        <div className={styles.footerBottom}>
          <div className={styles.footerSignoff}>
            <p className={styles.footerQuote}>See Further. Guess Less.</p>
            <span className={styles.footerCopyright}>
              © {new Date().getFullYear()} ZTerminal. Open research platform.
            </span>
          </div>
          <p className={styles.disclaimer}>
            Decision-support software. Market data streams can be delayed or incomplete. Backtest
            simulations are hypothetical models subject to parameter sensitivity and execution friction,
            not guarantees of future financial outcomes.
          </p>
        </div>
      </div>
    </footer>
  );
}
