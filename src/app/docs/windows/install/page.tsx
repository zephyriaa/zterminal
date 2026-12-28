import type { Metadata } from "next";
import Link from "next/link";
import { publicHelperRelease } from "@/lib/releases/helper-release";
import { publicWindowsRelease } from "@/lib/releases/windows-release";
import styles from "../../docs.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Installing ZTerminal on Windows — Documentation",
  description:
    "Current ZTerminal Windows Python Research Helper availability, signed desktop installer status, and SHA-256 verification guidelines.",
};

function Arrow() {
  return <span className={styles.arrow} aria-hidden="true">↗</span>;
}

export default function WindowsInstallationGuide() {
  const release = publicWindowsRelease();
  const helper = publicHelperRelease();

  return (
    <article className={styles.docArticle}>
      <Link href="/docs" className={styles.backLink}>← Documentation index</Link>

      <p className={styles.eyebrow}>ZTerminal for Windows</p>
      <h1 className={styles.docTitle}>
        Installing ZTerminal <em>on Windows.</em>
      </h1>
      <p className={styles.docLead}>
        Windows ships as two separate artifacts: the portable Python Research Helper for browser
        backtesting, and the signed native Windows desktop workstation (in preparation). Looking for
        Linux? See the <Link href="/docs/linux/install" className={styles.textLink}>Linux installation guide</Link>.
      </p>

      {/* WINDOWS HELPER STATUS */}
      <section className={styles.statusBox}>
        <div className={styles.statusBoxHeader}>
          <span className={styles.statusLabel}>Python Research Helper (x64)</span>
          <span className={styles.statusChannel}>
            {helper.available ? `Version: ${helper.version}` : "Not configured"}
          </span>
        </div>
        {helper.available ? (
          <div>
            <h2 className={styles.statusHeading}>Helper {helper.version} is available for Windows x64.</h2>
            <p className={styles.statusText}>
              Use this portable archive alongside the Web Terminal to run Python/vectorbt backtests
              locally on your Windows machine. SHA-256: <code>{helper.sha256}</code>
            </p>
            <div className={styles.linkRow}>
              <a href="/download/helper" className={styles.primaryButtonSmall}>
                Download Windows Helper ↓
              </a>
              <Link href="/download#windows" className={styles.textLink}>
                View full release status <Arrow />
              </Link>
            </div>
          </div>
        ) : (
          <div>
            <h2 className={styles.statusHeading}>No Windows Helper manifest is configured here.</h2>
            <p className={styles.statusText}>
              Check the download page for live deployment status ({helper.reason.replaceAll("_", " ")}).
            </p>
          </div>
        )}
      </section>

      {/* WINDOWS DESKTOP STATUS */}
      <section className={styles.statusBox}>
        <div className={styles.statusBoxHeader}>
          <span className={styles.statusLabel}>Native Windows desktop installer</span>
          <span className={styles.statusChannel}>
            {release.available ? `Channel: ${release.channel}` : "In development"}
          </span>
        </div>
        {release.available ? (
          <div>
            <h2 className={styles.statusHeading}>ZTerminal {release.version} is available for Windows x64.</h2>
            <p className={styles.statusText}>
              Signed, versioned, and verified. Confirm the publisher and SHA-256 hash before running
              the MSIX installer.
            </p>
            <div className={styles.linkRow}>
              <a href="/download/windows" className={styles.primaryButtonSmall}>
                Download for Windows ↓
              </a>
            </div>
          </div>
        ) : (
          <div>
            <h2 className={styles.statusHeading}>No signed public Windows installer is available yet.</h2>
            <p className={styles.statusText}>
              ZTerminal does not ask users to install an unsigned Windows desktop binary. Publisher
              signing, checksums, and release notes are being completed before public release.
            </p>
            <div className={styles.statusDetail}>
              Status code: <code>{release.reason.replaceAll("_", " ")}</code>
            </div>
          </div>
        )}
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>Verify Windows checksums</h2>
        <p className={styles.sectionPara}>
          After downloading any Windows archive or installer from <code>/download</code>, verify its
          SHA-256 hash in PowerShell or Command Prompt:
        </p>
        <div className={styles.codeContainer}>
          <div className={styles.codeBar}>
            <span>powershell</span>
            <span>SHA-256 check</span>
          </div>
          <pre className={styles.codeSnippet}>
            <code>certutil -hashfile &lt;downloaded-file&gt; SHA256</code>
          </pre>
        </div>
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>Immediate browser workspace</h2>
        <p className={styles.sectionPara}>
          Explore charts, sample research, and saved workspaces immediately in the Web Terminal.
        </p>
        <div className={styles.linkRow}>
          <Link href="/workspaces" className={styles.primaryButtonSmall}>
            Open Web Terminal <Arrow />
          </Link>
          <Link href="/docs/linux/install" className={styles.textLink}>
            Linux installation guide →
          </Link>
        </div>
      </section>
    </article>
  );
}
