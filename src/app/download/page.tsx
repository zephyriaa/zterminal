import type { Metadata } from "next";
import { PublicFooter } from "@/components/public/public-footer";
import { PublicHeader } from "@/components/public/public-header";
import "@/components/public/public-theme.css";
import { LINUX_PREVIEW_CANDIDATE, publicLinuxRelease } from "@/lib/releases/linux-release";
import { publicHelperRelease } from "@/lib/releases/helper-release";
import { publicWindowsRelease } from "@/lib/releases/windows-release";
import { BackgroundField } from "@/components/public/public-primitives";
import { DownloadClient } from "./download-client";
import styles from "./download.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Download ZTerminal — Linux Desktop Preview, Windows Helper & Web Terminal",
  description:
    "Download the ZTerminal 0.2.1 Linux desktop preview (.deb, amd64), Windows Python Research Helper (1.2.0-preview.1), or launch the Web Terminal immediately.",
};

export default function DownloadPage() {
  const linux = publicLinuxRelease();
  const windows = publicWindowsRelease();
  const helper = publicHelperRelease();

  const helperProps = helper.available
    ? {
        available: true as const,
        version: helper.version,
        format: helper.format,
        architecture: helper.architecture,
        sha256: helper.sha256,
        bytes: helper.bytes,
      }
    : {
        available: false as const,
        reason: helper.reason,
      };

  return (
    <div className={`${styles.page} publicScope`}>
      <BackgroundField />
      <PublicHeader />
      <main className={styles.content}>
        <DownloadClient
          linux={linux}
          candidate={{
            version: LINUX_PREVIEW_CANDIDATE.version,
            filename: LINUX_PREVIEW_CANDIDATE.filename,
            packageName: LINUX_PREVIEW_CANDIDATE.packageName,
            format: LINUX_PREVIEW_CANDIDATE.format,
            architecture: LINUX_PREVIEW_CANDIDATE.architecture,
            size_bytes: LINUX_PREVIEW_CANDIDATE.size_bytes,
            sha256: LINUX_PREVIEW_CANDIDATE.sha256,
            signed: LINUX_PREVIEW_CANDIDATE.signed,
            githubReleaseUrl: LINUX_PREVIEW_CANDIDATE.githubReleaseUrl,
            testedSystems: [...LINUX_PREVIEW_CANDIDATE.testedSystems],
            knownIssues: [...LINUX_PREVIEW_CANDIDATE.knownIssues],
            dependencies: [...LINUX_PREVIEW_CANDIDATE.dependencies],
            recommends: [...LINUX_PREVIEW_CANDIDATE.recommends],
          }}
          windows={windows}
          helper={helperProps}
        />
      </main>
      <PublicFooter />
    </div>
  );
}
