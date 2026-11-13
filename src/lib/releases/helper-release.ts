import { z } from "zod";
import { supportsCurrentResearch } from "../local-research/compatibility";

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const helperReleaseSchema = z.object({
  version: z.string().regex(SEMVER_PATTERN),
  download_url: z.string().url(),
  format: z.enum(["portable-zip", "installer"]).default("installer"),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
  bytes: z.number().int().positive(),
  platform: z.literal("windows").default("windows"),
  architecture: z.literal("x64").default("x64"),
  protocol: z.number().int().positive().optional(),
  researchSchemas: z.array(z.number().int().positive()).optional(),
  features: z.array(z.string()).optional(),
});

export type HelperRelease = z.infer<typeof helperReleaseSchema>;
export type HelperReleaseResolution =
  | { available: true; release: HelperRelease }
  | { available: false; reason: "HELPER_RELEASE_NOT_CONFIGURED" | "HELPER_RELEASE_CONFIGURATION_INVALID" | "HELPER_RELEASE_INCOMPATIBLE" };

/**
 * The local-research helper is a separate artifact from the desktop workstation.
 * It intentionally has its own release record so a desktop package can never be
 * presented as a Helper installer by accident.
 */
export function resolveHelperRelease(env: NodeJS.ProcessEnv = process.env): HelperReleaseResolution {
  const raw = env.ZTERMINAL_HELPER_RELEASE_MANIFEST_JSON;
  const allowedHosts = new Set(
    (env.ZTERMINAL_HELPER_RELEASE_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!raw || allowedHosts.size === 0) return { available: false, reason: "HELPER_RELEASE_NOT_CONFIGURED" };

  try {
    const parsed = helperReleaseSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return { available: false, reason: "HELPER_RELEASE_CONFIGURATION_INVALID" };
    const url = new URL(parsed.data.download_url);
    const path = url.pathname.toLowerCase();
    const extensions = parsed.data.format === "portable-zip" ? [".zip"] : [".exe", ".msix"];
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || !allowedHosts.has(url.hostname.toLowerCase()) || !extensions.some((suffix) => path.endsWith(suffix))) {
      return { available: false, reason: "HELPER_RELEASE_CONFIGURATION_INVALID" };
    }
    return { available: true, release: parsed.data };
  } catch {
    return { available: false, reason: "HELPER_RELEASE_CONFIGURATION_INVALID" };
  }
}

/** Legacy records remain resolvable, but must not be offered as current research runtimes. */
export function resolveResearchHelperRelease(env: NodeJS.ProcessEnv = process.env): HelperReleaseResolution {
  const resolution = resolveHelperRelease(env);
  if (resolution.available && !supportsCurrentResearch(resolution.release)) return { available: false, reason: "HELPER_RELEASE_INCOMPATIBLE" };
  return resolution;
}

/** Public, credential-free release metadata for the in-terminal download action. */
export const LINUX_HELPER_RELEASE = {
  available: true as const,
  version: "1.2.0-preview.1",
  download_url: "/downloads/zterminal-helper-1.2.0-preview.1-linux-x64.tar.gz",
  format: "tar-gz" as const,
  sha256: "eeffe3916394430f77d148d7716f5d04fa615ee359ef9df5aea3d856e255ebbc",
  bytes: 65592,
  platform: "linux" as const,
  architecture: "x64" as const,
};

export function publicHelperRelease() {
  const resolution = resolveResearchHelperRelease();
  if (!resolution.available) return { ...resolution, linux: LINUX_HELPER_RELEASE };
  return { available: true as const, ...resolution.release, linux: LINUX_HELPER_RELEASE };
}
