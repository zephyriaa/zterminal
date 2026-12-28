import type { Metadata } from "next";
import Link from "next/link";
import { IS_DESKTOP_EXPORT } from "@/lib/desktop/runtime";

import styles from "./docs.module.css";

export const metadata: Metadata = {
  title: "Documentation — ZTerminal",
  description:
    "Official ZTerminal guides: Linux desktop installation, Windows Helper & status, Python Research API, backtesting manual, and ZScript migration.",
};

const GUIDES = [
  ...(IS_DESKTOP_EXPORT
    ? []
    : [
        {
          title: "Linux installation",
          tag: "Desktop preview 0.2.1",
          description:
            "Install ZTerminal_0.2.1_amd64.deb, verify SHA-256, launch the app, and see what to expect when the local Python engine first starts.",
          href: "/docs/linux/install",
        },
        {
          title: "Windows installation",
          tag: "Helper & desktop status",
          description:
            "Windows Python Research Helper download status, native desktop signing progress, and SHA-256 verification.",
          href: "/docs/windows/install",
        },
      ]),
  {
    title: "Backtesting & AI Strategy Guide",
    tag: "AI strategy authoring",
    description:
      "Write vectorized Python strategies, configure backtest assumptions, and eliminate look-ahead bias.",
    href: "/docs/backtesting",
  },
  {
    title: "Python Research API",
    tag: "Strategy development",
    description:
      "Write Python strategies, run local research, and inspect reproducible backtest evidence.",
    href: "/docs/python-research",
  },
  {
    title: "ZScript migration",
    tag: "Archival record",
    description:
      "Understand the move from legacy ZScript to standard Python, and how archived run records are preserved.",
    href: "/docs/zscript",
  },
];

export default function DocumentationPage() {
  return (
    <article className={styles.intro} data-public-intro="">
      <p className={styles.eyebrow}>Documentation</p>
      <h1 className={styles.docTitle}>
        A reference for <em>your research.</em>
      </h1>
      <p className={styles.docLead}>
        Guides covering ZTerminal installation on Linux and Windows, local Python execution,
        backtesting assumptions, and reproducible archives.
      </p>

      <div className={styles.guideList}>
        {GUIDES.map((g) => (
          <Link className={styles.guideCard} href={g.href} key={g.href}>
            <div className={styles.guideHeader}>
              <span className={styles.guideTag}>{g.tag}</span>
              <span className={styles.guideArrow} aria-hidden="true">↗</span>
            </div>
            <h2 className={styles.guideTitle}>{g.title}</h2>
            <p className={styles.guideDesc}>{g.description}</p>
          </Link>
        ))}
      </div>
    </article>
  );
}
