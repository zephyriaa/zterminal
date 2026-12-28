import { z } from "zod";

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const LINUX_FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.(?:deb|AppImage)$/;

const ALLOWED_NOTES_HOSTS = new Set([
  "github.com",
  "zterminal.dpdns.org",
  "zterminal-web.zephyria-inc.workers.dev",
]);

const linuxReleaseRecordSchema = z.object({
  schema_version: z.literal(1),
  state: z.literal("published"),
  platform: z.literal("linux"),
  architecture: z.literal("amd64"),
  channel: z.enum(["preview", "beta", "stable"]),
  format: z.enum(["deb", "appimage"]),
  version: z.string().regex(SEMVER_PATTERN),
  filename: z.string().regex(LINUX_FILENAME_PATTERN),
  package_url: z.string().url(),
  checksum_url: z.string().url(),
  release_notes_url: z.string().url(),
  sha256: z.string().regex(SHA256_PATTERN),
  size_bytes: z.number().int().positive(),
  published_at: z.string().datetime(),
  signed: z.boolean(),
  tested_systems: z.array(z.string().trim().min(1)).min(1),
  known_issues: z.array(z.string().trim().min(1)).default([]),
});

export type LinuxRelease = z.infer<typeof linuxReleaseRecordSchema>;

export type LinuxReleaseResolution =
  | { available: true; release: LinuxRelease }
  | {
      available: false;
      reason:
        | "LINUX_RELEASE_PUBLISHING_DISABLED"
        | "NO_LINUX_RELEASE_CONFIGURED"
        | "LINUX_RELEASE_CONFIGURATION_INVALID";
    };

export type PublicLinuxRelease =
  | {
      available: true;
      schema_version: 1;
      platform: "linux";
      architecture: "amd64";
      channel: "preview" | "beta" | "stable";
      format: "deb" | "appimage";
      version: string;
      filename: string;
      download_url: string;
      checksum_url: string;
      release_notes_url: string;
      sha256: string;
      size_bytes: number;
      published_at: string;
      signed: boolean;
      tested_systems: string[];
      known_issues: string[];
    }
  | Exclude<LinuxReleaseResolution, { available: true }>;

/**
 * Verified metadata for the current Linux desktop preview candidate.
 * Used for documentation and status transparency only — never rendered as an
 * active download CTA unless `resolveLinuxRelease()` confirms a public URL.
 */
export const LINUX_PREVIEW_CANDIDATE = {
  version: "0.2.1",
  tag: "desktop-v0.2.1",
  filename: "ZTerminal_0.2.1_amd64.deb",
  packageName: "z-terminal",
  format: "deb" as const,
  architecture: "amd64" as const,
  channel: "preview" as const,
  size_bytes: 21858234,
  sha256: "902b52d1cf4351f168d903a4eec23940a2fd2bc7b101d0a03d74d5f27e309712",
  signed: false,
  releaseNotesPath: "/docs/linux/install",
  githubReleaseUrl: "https://github.com/zephyriaa/zterminal/releases/tag/desktop-v0.2.1",
  expectedPackageUrl:
    "https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb",
  expectedChecksumUrl:
    "https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb.sha256",
  dependencies: [
    "libwebkit2gtk-4.1-0",
    "libgtk-3-0",
    "libayatana-appindicator3-1",
    "librsvg2-2",
    "libssl3",
  ],
  recommends: ["python3", "python3-venv"],
  testedSystems: [
    "Cutefish 1.0 (Debian 13 trixie · amd64 · Linux 6.12.122 · WebKitGTK 2.54.5 · Wayland/X11)",
  ],
  knownIssues: [
    "Unsigned preview package: verify the downloaded file against the published SHA-256 checksum before installing.",
    "On virtual displays or headless Wayland/software-rendering setups where WebKitGTK DMABUF shows a blank canvas, launch with ZTERMINAL_SOFTWARE_RENDER=1 zterminal-desktop or switch the chart to its built-in SVG fallback renderer.",
    "Ubuntu 22.04/24.04 and Fedora desktop sessions have not yet been verified directly on this 0.2.1 candidate.",
    "Custom Python strategy execution requires python3 and python3-venv on first run; the bundled sample workspace opens offline without Python setup.",
  ],
} as const;

function allowedArtifactHosts(env: Record<string, string | undefined>): Set<string> {
  return new Set(
    (env.ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
}

function isAllowedHttpsUrl(
  value: string,
  allowedHosts: Set<string>,
  expectedSuffixes: string[],
): boolean {
  try {
    const url = new URL(value);
    const pathname = url.pathname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      allowedHosts.has(url.hostname.toLowerCase()) &&
      expectedSuffixes.some((suffix) => pathname.endsWith(suffix.toLowerCase()))
    );
  } catch {
    return false;
  }
}

function recordHasApprovedTargets(release: LinuxRelease, env: Record<string, string | undefined>): boolean {
  const hosts = allowedArtifactHosts(env);
  if (hosts.size === 0) return false;

  const expectedExt = release.format === "deb" ? [".deb"] : [".appimage"];
  if (!expectedExt.some((ext) => release.filename.toLowerCase().endsWith(ext))) {
    return false;
  }

  return (
    isAllowedHttpsUrl(release.package_url, hosts, expectedExt) &&
    isAllowedHttpsUrl(release.checksum_url, hosts, [".sha256", ".txt"]) &&
    isAllowedNotesUrl(release.release_notes_url)
  );
}

function isAllowedNotesUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      ALLOWED_NOTES_HOSTS.has(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/**
 * Resolves a public Linux desktop release only when publishing is explicitly
 * enabled and a validated release manifest points to approved HTTPS hosts.
 * Keeps the website CTA tied to an actually uploaded artifact.
 */
export function resolveLinuxRelease(
  env: Record<string, string | undefined> = process.env,
): LinuxReleaseResolution {
  if (env.ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED !== "true") {
    return { available: false, reason: "LINUX_RELEASE_PUBLISHING_DISABLED" };
  }

  const rawRecord = env.ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON;
  if (!rawRecord) {
    return { available: false, reason: "NO_LINUX_RELEASE_CONFIGURED" };
  }

  try {
    const parsed = linuxReleaseRecordSchema.safeParse(JSON.parse(rawRecord));
    if (!parsed.success || !recordHasApprovedTargets(parsed.data, env)) {
      return { available: false, reason: "LINUX_RELEASE_CONFIGURATION_INVALID" };
    }

    return { available: true, release: parsed.data };
  } catch {
    return { available: false, reason: "LINUX_RELEASE_CONFIGURATION_INVALID" };
  }
}

/** Returns a safe public projection without exposing raw env configuration. */
export function publicLinuxRelease(
  env: Record<string, string | undefined> = process.env,
): PublicLinuxRelease {
  const resolution = resolveLinuxRelease(env);
  if (!resolution.available) return resolution;

  const { release } = resolution;
  return {
    available: true as const,
    schema_version: release.schema_version,
    platform: release.platform,
    architecture: release.architecture,
    channel: release.channel,
    format: release.format,
    version: release.version,
    filename: release.filename,
    download_url: release.package_url,
    checksum_url: release.checksum_url,
    release_notes_url: release.release_notes_url,
    sha256: release.sha256,
    size_bytes: release.size_bytes,
    published_at: release.published_at,
    signed: release.signed,
    tested_systems: release.tested_systems,
    known_issues: release.known_issues,
  };
}
