"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { PublicLinuxRelease } from "@/lib/releases/linux-release";
import { StatusBadge, TechnicalEyebrow } from "@/components/public/public-primitives";
import styles from "./download.module.css";

type PlatformTab = "linux" | "windows" | "web";

type CandidateMeta = {
  version: string;
  filename: string;
  packageName: string;
  format: "deb";
  architecture: "amd64";
  size_bytes: number;
  sha256: string;
  signed: boolean;
  githubReleaseUrl: string;
  testedSystems: string[];
  knownIssues: string[];
  dependencies: string[];
  recommends: string[];
};

type WindowsReleaseProps =
  | {
      available: true;
      version: string;
      channel: string;
      size_bytes: number;
      sha256: string;
      publisher: string;
      published_at: string;
      release_notes_url: string;
    }
  | {
      available: false;
      reason: string;
    };

type HelperReleaseProps =
  | {
      available: true;
      version: string;
      format: string;
      architecture: string;
      sha256: string;
      bytes: number;
    }
  | {
      available: false;
      reason: string;
    };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes;
  let unit = "B";
  for (const candidate of units) {
    value /= 1024;
    unit = candidate;
    if (value < 1024) break;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${unit}`;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      className={styles.copyButton}
      onClick={handleCopy}
      aria-label={label}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function DownloadClient({
  linux,
  candidate,
  windows,
  helper,
}: {
  linux: PublicLinuxRelease;
  candidate: CandidateMeta;
  windows: WindowsReleaseProps;
  helper: HelperReleaseProps;
}) {
  const [detected, setDetected] = useState<PlatformTab>("linux");

  useEffect(() => {
    const hash = window.location.hash.replace("#", "");
    if (hash === "linux" || hash === "windows" || hash === "web") {
      setDetected(hash);
      return;
    }
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes("win")) setDetected("windows");
    else if (ua.includes("linux")) setDetected("linux");
  }, []);

  const linuxVersion = linux.available ? linux.version : candidate.version;
  const linuxFilename = linux.available ? linux.filename : candidate.filename;
  const linuxSha256 = linux.available ? linux.sha256 : candidate.sha256;
  const linuxSize = linux.available ? linux.size_bytes : candidate.size_bytes;
  const linuxFormat = linux.available ? linux.format : candidate.format;
  const linuxArch = linux.available ? linux.architecture : candidate.architecture;
  const linuxSigned = linux.available ? linux.signed : candidate.signed;
  const testedSystems = linux.available ? linux.tested_systems : candidate.testedSystems;
  const knownIssues = linux.available ? linux.known_issues : candidate.knownIssues;

  const verifyCmd = `sha256sum ${linuxFilename}`;
  const installCmd = `sudo apt install ./${linuxFilename}`;

  return (
    <>
      <section data-public-intro="" className={styles.hero} aria-labelledby="download-title">
        <TechnicalEyebrow>Downloads &amp; Release Status</TechnicalEyebrow>
        <h1 id="download-title" className={styles.title}>
          Your workspace. <span>On your machine.</span>
        </h1>
        <p className={styles.lead}>
          Run ZTerminal locally with the Linux desktop preview, pair the Windows Python Research
          Helper with your browser, or open the Web Terminal with no install.
        </p>

        <div className={styles.heroActions}>
          {linux.available ? (
            <a href="/download/linux" className={styles.primaryAction}>
              Download for Linux
              <span aria-hidden="true">↓</span>
            </a>
          ) : (
            <Link href="/workspaces" className={styles.primaryAction}>
              Open Web Terminal
              <span aria-hidden="true">↗</span>
            </Link>
          )}
          <Link href={linux.available ? "/workspaces" : "/docs/linux/install"} className={styles.secondaryAction}>
            {linux.available ? "Open Web Terminal" : "Linux install guide"}
            <span aria-hidden="true">{linux.available ? "↗" : "→"}</span>
          </Link>
        </div>

        <nav className={styles.platformTabs} aria-label="Jump to platform">
          <a
            href="#linux"
            className={`${styles.platformTab} ${detected === "linux" ? styles.platformTabActive : ""}`}
            onClick={() => setDetected("linux")}
          >
            Linux <span className={styles.tabMeta}>.deb · amd64</span>
          </a>
          <a
            href="#windows"
            className={`${styles.platformTab} ${detected === "windows" ? styles.platformTabActive : ""}`}
            onClick={() => setDetected("windows")}
          >
            Windows <span className={styles.tabMeta}>{helper.available ? "Helper live" : "In dev"}</span>
          </a>
          <a
            href="#web"
            className={`${styles.platformTab} ${detected === "web" ? styles.platformTabActive : ""}`}
            onClick={() => setDetected("web")}
          >
            Web Terminal <span className={styles.tabMeta}>Live</span>
          </a>
        </nav>
      </section>

      {/* LINUX DESKTOP PREVIEW */}
      <section
        id="linux"
        data-public-reveal="content"
        className={`${styles.releaseCard} ${detected === "linux" ? styles.releaseCardHighlighted : ""}`}
        aria-labelledby="linux-heading"
      >
        <div className={styles.cardHeader}>
          <div className={styles.cardHeaderCopy}>
            <div className={styles.badgeRow}>
              <StatusBadge variant="amber">
                {linux.available ? "Desktop preview" : "Preview candidate · Pending upload"}
              </StatusBadge>
              <span className={styles.metaChip}>
                .{linuxFormat} · {linuxArch}
              </span>
              <span className={styles.metaChip}>v{linuxVersion}</span>
              <span className={styles.metaChip}>{formatBytes(linuxSize)}</span>
            </div>
            <h2 id="linux-heading" className={styles.cardTitle}>
              ZTerminal for Linux {linuxVersion}
            </h2>
            <p className={styles.cardLead}>
              {linux.available
                ? "Native Rust and Tauri v2 desktop workstation with offline sample workspace, trade-to-chart archived inspection, and loopback Python backtesting."
                : "Verified local candidate prepared for GitHub Releases. The direct download button unlocks automatically once the public artifact URL is published and verified."}
            </p>
          </div>

          <div className={styles.cardActions}>
            {linux.available ? (
              <>
                <a href="/download/linux" className={styles.primaryAction}>
                  Download for Linux
                  <span aria-hidden="true">↓</span>
                </a>
                <div className={styles.inlineLinks}>
                  <a href={linux.checksum_url} target="_blank" rel="noreferrer" className={styles.textLink}>
                    SHA-256 checksum ↗
                  </a>
                  <a href={linux.release_notes_url} target="_blank" rel="noreferrer" className={styles.textLink}>
                    Release notes ↗
                  </a>
                  <Link href="/docs/linux/install" className={styles.textLink}>
                    Install guide →
                  </Link>
                </div>
              </>
            ) : (
              <>
                <span className={styles.unavailablePill}>
                  Public asset pending upload
                </span>
                <div className={styles.inlineLinks}>
                  <Link href="/docs/linux/install" className={styles.textLink}>
                    Read Linux install guide →
                  </Link>
                  <Link href="/workspaces" className={styles.textLink}>
                    Open Web Terminal ↗
                  </Link>
                </div>
              </>
            )}
          </div>
        </div>

        <div className={styles.specGrid}>
          <div className={styles.specItem}>
            <span className={styles.specLabel}>Package</span>
            <strong className={styles.specValue}>{linuxFilename}</strong>
          </div>
          <div className={styles.specItem}>
            <span className={styles.specLabel}>Debian Name</span>
            <strong className={styles.specValue}>{candidate.packageName} ({linuxArch})</strong>
          </div>
          <div className={styles.specItem}>
            <span className={styles.specLabel}>Signing Status</span>
            <strong className={styles.specValue}>
              {linuxSigned ? "Signed package" : "Unsigned preview · SHA-256 verified"}
            </strong>
          </div>
          <div className={styles.specItem}>
            <span className={styles.specLabel}>Tested Compatibility</span>
            <strong className={styles.specValue}>{testedSystems[0]}</strong>
          </div>
          <div className={styles.specItem}>
            <span className={styles.specLabel}>Required Libraries</span>
            <strong className={styles.specValue}>{candidate.dependencies.join(", ")}</strong>
          </div>
          <div className={styles.specItem}>
            <span className={styles.specLabel}>Recommended</span>
            <strong className={styles.specValue}>{candidate.recommends.join(", ")} (custom Python runs)</strong>
          </div>
        </div>

        <div id="verification" className={styles.verificationPanel}>
          <div className={styles.checksumRow}>
            <div>
              <span className={styles.specLabel}>SHA-256 Checksum ({linuxFilename})</span>
              <code className={styles.checksumCode}>{linuxSha256}</code>
            </div>
            <CopyButton value={linuxSha256} label="Copy Linux SHA-256 checksum" />
          </div>

          <div className={styles.commandGrid}>
            <div className={styles.commandBox}>
              <div className={styles.commandHeader}>
                <span>Verify checksum</span>
                <CopyButton value={verifyCmd} label="Copy sha256sum command" />
              </div>
              <code>{verifyCmd}</code>
            </div>
            <div className={styles.commandBox}>
              <div className={styles.commandHeader}>
                <span>Install / Upgrade package</span>
                <CopyButton value={installCmd} label="Copy apt install command" />
              </div>
              <code>{installCmd}</code>
            </div>
          </div>
          <p className={styles.notesTitle} style={{ marginTop: "12px", fontWeight: 400 }}>
            <strong>Upgrade &amp; rollback:</strong> Re-run <code>sudo apt install ./{linuxFilename}</code> to upgrade in place; run <code>sudo apt remove zterminal-desktop</code> to remove the binary while preserving local workspaces in <code>~/.local/share/com.zterminal.workstation/</code>.{" "}
            Licensed under{" "}
            <a href="https://github.com/zephyriaa/zterminal/blob/main/LICENSE" target="_blank" rel="noreferrer" className={styles.textLink}>
              ZTerminal Source-Available License 1.1 ↗
            </a>{" "}
            (free for personal trading &amp; private evaluation; commercial/redistribution/hosting restricted).
          </p>

          {knownIssues.length > 0 && (
            <div className={styles.notesBlock}>
              <p className={styles.notesTitle}>Known limitations in {linuxVersion}</p>
              <ul className={styles.notesList}>
                {knownIssues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      {/* WINDOWS */}
      <section
        id="windows"
        data-public-reveal="content"
        className={`${styles.releaseCard} ${detected === "windows" ? styles.releaseCardHighlighted : ""}`}
        aria-labelledby="windows-heading"
      >
        <div className={styles.cardHeader}>
          <div className={styles.cardHeaderCopy}>
            <div className={styles.badgeRow}>
              <StatusBadge variant={windows.available ? "emerald" : "lilac"}>
                {windows.available ? "Signed desktop release" : "Desktop in development"}
              </StatusBadge>
              {helper.available && (
                <StatusBadge variant="emerald">Helper {helper.version} available</StatusBadge>
              )}
            </div>
            <h2 id="windows-heading" className={styles.cardTitle}>
              Windows
            </h2>
            <p className={styles.cardLead}>
              ZTerminal separates the local Python Research Helper from the native Windows desktop
              installer so each artifact reports its exact verification status.
            </p>
          </div>
          <Link href="/docs/windows/install" className={styles.secondaryAction}>
            Windows guide
            <span aria-hidden="true">→</span>
          </Link>
        </div>

        <div className={styles.subGrid}>
          <article className={styles.subCard}>
            <div className={styles.subCardTop}>
              <span className={styles.specLabel}>Python Research Helper</span>
              <span className={helper.available ? styles.stateGreen : styles.stateMuted}>
                {helper.available ? "Available" : "Unavailable"}
              </span>
            </div>
            {helper.available ? (
              <>
                <h3 className={styles.subCardTitle}>Helper {helper.version}</h3>
                <p className={styles.subCardBody}>
                  Portable {helper.architecture} package ({helper.format}, {formatBytes(helper.bytes)})
                  for running local Python/vectorbt backtests paired with your browser workspace.
                </p>
                <code className={styles.miniHash}>SHA-256: {helper.sha256}</code>
                <div className={styles.subCardActions}>
                  <a href="/download/helper" className={styles.primaryAction}>
                    Download Windows Helper
                    <span aria-hidden="true">↓</span>
                  </a>
                </div>
              </>
            ) : (
              <>
                <h3 className={styles.subCardTitle}>Not configured</h3>
                <p className={styles.subCardBody}>
                  No verified Windows Helper package is configured on this deployment
                  ({helper.reason.replaceAll("_", " ")}).
                </p>
              </>
            )}
          </article>

          <article className={styles.subCard}>
            <div className={styles.subCardTop}>
              <span className={styles.specLabel}>Native Windows Workstation</span>
              <span className={windows.available ? styles.stateGreen : styles.stateAmber}>
                {windows.available ? "Signed" : "In preparation"}
              </span>
            </div>
            {windows.available ? (
              <>
                <h3 className={styles.subCardTitle}>ZTerminal {windows.version}</h3>
                <p className={styles.subCardBody}>
                  Windows x64 · {windows.channel} channel · MSIX ({formatBytes(windows.size_bytes)}) ·
                  Publisher: {windows.publisher}.
                </p>
                <code className={styles.miniHash}>SHA-256: {windows.sha256}</code>
                <div className={styles.subCardActions}>
                  <a href="/download/windows" className={styles.primaryAction}>
                    Download for Windows
                    <span aria-hidden="true">↓</span>
                  </a>
                  <a href={windows.release_notes_url} className={styles.textLink}>
                    Release notes ↗
                  </a>
                </div>
              </>
            ) : (
              <>
                <h3 className={styles.subCardTitle}>Signed installer pending</h3>
                <p className={styles.subCardBody}>
                  No signed public Windows desktop installer has been published yet. Code signing,
                  checksums, and release notes are required before enabling downloads.
                </p>
                <span className={styles.statusCodeNote}>
                  {windows.reason.replaceAll("_", " ")}
                </span>
              </>
            )}
          </article>
        </div>
      </section>

      {/* WEB TERMINAL */}
      <section
        id="web"
        data-public-reveal="content"
        className={`${styles.releaseCard} ${detected === "web" ? styles.releaseCardHighlighted : ""}`}
        aria-labelledby="web-heading"
      >
        <div className={styles.cardHeader}>
          <div className={styles.cardHeaderCopy}>
            <div className={styles.badgeRow}>
              <StatusBadge variant="emerald">Live in browser</StatusBadge>
            </div>
            <h2 id="web-heading" className={styles.cardTitle}>
              Web Terminal
            </h2>
            <p className={styles.cardLead}>
              Launch directly in any modern browser to inspect charts, explore the sample research
              report, and save workspaces with no installation required.
            </p>
          </div>
          <Link href="/workspaces" className={styles.primaryAction}>
            Open Web Terminal
            <span aria-hidden="true">↗</span>
          </Link>
        </div>
      </section>

      {/* FREE ACCESS & DATA MATRIX */}
      <section
        id="matrix"
        data-public-reveal="content"
        className={styles.releaseCard}
        aria-labelledby="matrix-heading"
      >
        <div className={styles.cardHeader}>
          <div className={styles.cardHeaderCopy}>
            <TechnicalEyebrow>Access &amp; Entitlements</TechnicalEyebrow>
            <h2 id="matrix-heading" className={styles.cardTitle}>
              Free Access &amp; Data Matrix
            </h2>
            <p className={styles.cardLead}>
              Core charting, local replay, studies, workspaces, and Python research require no
              ZTerminal subscription ($0 platform core). Exchange, broker, and market-data vendor
              fees or entitlements remain separate.
            </p>
          </div>
        </div>
        <div style={{ overflowX: "auto", marginTop: "16px" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px", textAlign: "left" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--public-line)", color: "var(--public-muted)" }}>
                <th style={{ padding: "10px 12px" }}>Surface</th>
                <th style={{ padding: "10px 12px" }}>Offline workflows</th>
                <th style={{ padding: "10px 12px" }}>Feed requirements</th>
                <th style={{ padding: "10px 12px" }}>External entitlements</th>
                <th style={{ padding: "10px 12px" }}>Tested OS / status</th>
              </tr>
            </thead>
            <tbody>
              <tr style={{ borderBottom: "1px solid var(--public-line)" }}>
                <td style={{ padding: "10px 12px", fontWeight: 600 }}>Browser Web Terminal</td>
                <td style={{ padding: "10px 12px" }}>128h synthetic sample, archived report, IndexedDB workspaces</td>
                <td style={{ padding: "10px 12px" }}>Public crypto REST/WS (opt-in live mode)</td>
                <td style={{ padding: "10px 12px" }}>None for public crypto; vendor terms apply</td>
                <td style={{ padding: "10px 12px" }}>Live · Chromium / modern browsers</td>
              </tr>
              <tr style={{ borderBottom: "1px solid var(--public-line)" }}>
                <td style={{ padding: "10px 12px", fontWeight: 600 }}>Linux Desktop (.deb)</td>
                <td style={{ padding: "10px 12px" }}>Full sample, SQLite workspaces, local paper &amp; Python engine</td>
                <td style={{ padding: "10px 12px" }}>Public crypto feeds; optional local recordings</td>
                <td style={{ padding: "10px 12px" }}>User-authorized for equities/CME/MBO</td>
                <td style={{ padding: "10px 12px" }}>Preview · Debian 13, Ubuntu 24.04 (amd64)</td>
              </tr>
              <tr>
                <td style={{ padding: "10px 12px", fontWeight: 600 }}>Paired Helper (127.0.0.1)</td>
                <td style={{ padding: "10px 12px" }}>Local Python/vectorbt backtests, validation, Monte Carlo</td>
                <td style={{ padding: "10px 12px" }}>Captured candle datasets or local CSV/imports</td>
                <td style={{ padding: "10px 12px" }}>Zero server compute; local user hardware</td>
                <td style={{ padding: "10px 12px" }}>Preview · Python 3.12+ isolated .venv</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
