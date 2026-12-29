import type { Metadata } from "next";
import Link from "next/link";
import { LINUX_PREVIEW_CANDIDATE, publicLinuxRelease } from "@/lib/releases/linux-release";
import styles from "../../docs.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Installing ZTerminal on Linux — Documentation",
  description:
    "Install ZTerminal 0.2.4 (.deb, amd64) on Debian-based Linux, verify the SHA-256 checksum, launch the workstation, and understand first-run Python setup.",
};

export default function LinuxInstallationGuide() {
  const release = publicLinuxRelease();
  const version = release.available ? release.version : LINUX_PREVIEW_CANDIDATE.version;
  const filename = release.available ? release.filename : LINUX_PREVIEW_CANDIDATE.filename;
  const sha256 = release.available ? release.sha256 : LINUX_PREVIEW_CANDIDATE.sha256;
  const testedSystems = release.available
    ? release.tested_systems
    : LINUX_PREVIEW_CANDIDATE.testedSystems;
  const knownIssues = release.available
    ? release.known_issues
    : LINUX_PREVIEW_CANDIDATE.knownIssues;

  return (
    <article className={styles.docArticle}>
      <Link href="/docs" className={styles.backLink}>← Documentation index</Link>

      <p className={styles.eyebrow}>ZTerminal for Linux</p>
      <h1 className={styles.docTitle}>
        Installing ZTerminal <em>on Linux.</em>
      </h1>
      <p className={styles.docLead}>
        Official installation, SHA-256 verification, and first-run setup guide for the ZTerminal{" "}
        {version} Linux desktop preview (<code>.deb</code>, <code>amd64</code>).
      </p>

      <section className={styles.statusBox}>
        <div className={styles.statusBoxHeader}>
          <span className={styles.statusLabel}>Current release status</span>
          <span className={styles.statusChannel}>
            {release.available ? `Channel: ${release.channel}` : "Preview candidate · Pending upload"}
          </span>
        </div>
        {release.available ? (
          <div>
            <h2 className={styles.statusHeading}>
              ZTerminal {version} is available as an unsigned preview (.deb · amd64).
            </h2>
            <p className={styles.statusText}>
              Download <code>{filename}</code> from the official download page, verify its SHA-256
              checksum before installing, and review the known limitations below.
            </p>
            <div className={styles.linkRow}>
              <a href="/download/linux" className={styles.primaryButtonSmall}>
                Download for Linux ↓
              </a>
              <a
                href={release.checksum_url}
                target="_blank"
                rel="noreferrer"
                className={styles.textLink}
              >
                SHA-256 checksum ↗
              </a>
              <a
                href={release.release_notes_url}
                target="_blank"
                rel="noreferrer"
                className={styles.textLink}
              >
                Release notes ↗
              </a>
            </div>
          </div>
        ) : (
          <div>
            <h2 className={styles.statusHeading}>
              Preview candidate {version} is pending public upload.
            </h2>
            <p className={styles.statusText}>
              The local <code>{filename}</code> artifact has been built and verified on Debian 13
              (trixie). Direct download links on <code>/download</code> unlock automatically once
              the artifact is published to GitHub Releases.
            </p>
            <div className={styles.statusDetail}>
              Status: <code>{release.reason.replaceAll("_", " ")}</code>
            </div>
          </div>
        )}
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>1. Verify SHA-256 checksum</h2>
        <p className={styles.sectionPara}>
          Because this preview is unsigned, always compare the downloaded package against the
          published checksum before installing:
        </p>
        <div className={styles.codeContainer}>
          <div className={styles.codeBar}>
            <span>bash</span>
            <span>SHA-256 check</span>
          </div>
          <pre className={styles.codeSnippet}>
            <code>{`sha256sum ${filename}\n# Expected:\n# ${sha256}  ${filename}`}</code>
          </pre>
        </div>
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>2. Install and launch</h2>
        <p className={styles.sectionPara}>
          Install using <code>apt</code> so required GTK and WebKitGTK 4.1 dependencies resolve
          automatically:
        </p>
        <div className={styles.codeContainer}>
          <div className={styles.codeBar}>
            <span>bash</span>
            <span>Debian / apt — install, upgrade &amp; rollback</span>
          </div>
          <pre className={styles.codeSnippet}>
            <code>{`# Install or upgrade in place\nsudo apt install ./${filename}\nzterminal-desktop\n\n# Uninstall / roll back package (keeps ~/.local/share/com.zterminal.workstation/)\nsudo apt remove zterminal-desktop`}</code>
          </pre>
        </div>
        <p className={styles.sectionPara}>
          You can also launch <strong>ZTerminal - Linux</strong> from your desktop application menu.
          Package name: <code>{LINUX_PREVIEW_CANDIDATE.packageName}</code>. Required libraries:{" "}
          {LINUX_PREVIEW_CANDIDATE.dependencies.join(", ")}.
        </p>
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>3. First run &amp; local Python engine</h2>
        <ul className={styles.bulletList}>
          <li>
            <strong>Offline sample workspace works immediately:</strong> Click{" "}
            <em>Open sample workspace</em> from the launcher to inspect archived candles, the
            executive research report, and trade-to-chart fill markers with no sign-in, live feed,
            or Python installation.
          </li>
          <li>
            <strong>Custom Python strategies provision locally:</strong> When you open the Research
            Workbench to run custom Python/vectorbt backtests, ZTerminal creates an isolated
            virtual environment using <code>uv</code> or <code>python3 -m venv</code> (Python 3.12+
            recommended) from <code>/usr/lib/ZTerminal/helper/requirements.lock</code> and pairs
            over loopback <code>127.0.0.1</code>.
          </li>
          <li>
            <strong>Local data directory:</strong> Workspaces, SQLite state, and helper logs live
            under <code>~/.local/share/com.zterminal.workstation/</code>. Optional event-research
            dependencies (<code>requirements-event.in</code>) belong in a separate{" "}
            <code>~/.local/share/zterminal-helper/.venv-event</code> so base candle{" "}
            <code>.venv</code> (<code>pandas==2.2.3</code>) remains isolated.
          </li>
        </ul>
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>4. Tested systems &amp; display troubleshooting</h2>
        <ul className={styles.bulletList}>
          {testedSystems.map((sys) => (
            <li key={sys}>{sys}</li>
          ))}
        </ul>
        <div className={styles.callout}>
          <strong>Blank chart on virtual or headless displays:</strong> On virtual displays or
          software-rendered WebKitGTK sessions where DMABUF presentation stays blank, launch with{" "}
          <code>ZTERMINAL_SOFTWARE_RENDER=1 zterminal-desktop</code> or click{" "}
          <em>Use SVG fallback renderer</em> in the chart recovery card.
        </div>
        <ul className={styles.bulletList}>
          {knownIssues
            .filter((issue) => !issue.includes("ZTERMINAL_SOFTWARE_RENDER"))
            .map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
        </ul>
      </section>

      <section data-public-reveal="content" className={styles.docSection}>
        <h2 className={styles.sectionTitle}>Prefer the browser?</h2>
        <p className={styles.sectionPara}>
          You can explore charts and research reports immediately in the Web Terminal without
          installing the Linux package.
        </p>
        <div className={styles.linkRow}>
          <Link href="/workspaces" className={styles.primaryButtonSmall}>
            Open Web Terminal ↗
          </Link>
          <Link href="/download" className={styles.textLink}>
            Back to downloads →
          </Link>
        </div>
      </section>
    </article>
  );
}
