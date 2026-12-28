import assert from "node:assert/strict";
import test from "node:test";

import { GET as getLinuxApi } from "../src/app/api/releases/linux/route";
import { GET as downloadLinux } from "../src/app/download/linux/route";
import {
  LINUX_PREVIEW_CANDIDATE,
  publicLinuxRelease,
  resolveLinuxRelease,
} from "../src/lib/releases/linux-release";

const keys = [
  "ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED",
  "ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON",
  "ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS",
] as const;

type EnvValues = Record<(typeof keys)[number], string | undefined>;

function withLinuxEnv(values: EnvValues, run: () => void | Promise<void>) {
  const prior = Object.fromEntries(keys.map((key) => [key, process.env[key]])) as EnvValues;
  const restore = () => {
    for (const key of keys) {
      if (prior[key] === undefined) delete process.env[key];
      else process.env[key] = prior[key];
    }
  };
  for (const key of keys) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  const result = run();
  if (result && typeof (result as Promise<void>).finally === "function") {
    return (result as Promise<void>).finally(restore);
  }
  restore();
}

function validManifest(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    schema_version: 1,
    state: "published",
    platform: "linux",
    architecture: "amd64",
    channel: "preview",
    format: "deb",
    version: LINUX_PREVIEW_CANDIDATE.version,
    filename: LINUX_PREVIEW_CANDIDATE.filename,
    package_url: LINUX_PREVIEW_CANDIDATE.expectedPackageUrl,
    checksum_url: LINUX_PREVIEW_CANDIDATE.expectedChecksumUrl,
    release_notes_url: LINUX_PREVIEW_CANDIDATE.githubReleaseUrl,
    sha256: LINUX_PREVIEW_CANDIDATE.sha256,
    size_bytes: LINUX_PREVIEW_CANDIDATE.size_bytes,
    published_at: "2026-12-28T19:00:00.000Z",
    signed: false,
    tested_systems: [...LINUX_PREVIEW_CANDIDATE.testedSystems],
    known_issues: [...LINUX_PREVIEW_CANDIDATE.knownIssues],
    ...overrides,
  });
}

test("Linux release publishing is disabled by default", () => {
  withLinuxEnv(
    {
      ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED: undefined,
      ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON: validManifest(),
      ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS: "github.com",
    },
    () => {
      assert.deepEqual(resolveLinuxRelease(), {
        available: false,
        reason: "LINUX_RELEASE_PUBLISHING_DISABLED",
      });
    },
  );
});

test("Linux release rejects missing manifest, untrusted host, or mismatched suffix", () => {
  assert.deepEqual(
    resolveLinuxRelease({
      ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED: "true",
      ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS: "github.com",
    }),
    { available: false, reason: "NO_LINUX_RELEASE_CONFIGURED" },
  );

  for (const overrides of [
    { package_url: "https://untrusted.example/ZTerminal_0.2.1_amd64.deb" },
    { package_url: "https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/bad.zip" },
    { checksum_url: "http://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb.sha256" },
    { release_notes_url: "https://evil.example/notes" },
    { filename: "ZTerminal_0.2.1_amd64.AppImage" },
    { sha256: "not-a-hash" },
  ]) {
    const res = resolveLinuxRelease({
      ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED: "true",
      ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON: validManifest(overrides),
      ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS: "github.com",
    });
    assert.deepEqual(res, {
      available: false,
      reason: "LINUX_RELEASE_CONFIGURATION_INVALID",
    });
  }
});

test("valid Linux preview release projects safe metadata and drives API/download routes", async () => {
  await withLinuxEnv(
    {
      ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED: undefined,
      ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON: undefined,
      ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS: undefined,
    },
    async () => {
      assert.equal(getLinuxApi().status, 503);
      assert.equal(downloadLinux().status, 503);
    },
  );

  await withLinuxEnv(
    {
      ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED: "true",
      ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON: validManifest(),
      ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS: "github.com",
    },
    async () => {
      const release = publicLinuxRelease();
      assert.equal(release.available, true);
      if (!release.available) return;
      assert.equal(release.version, "0.2.1");
      assert.equal(release.filename, "ZTerminal_0.2.1_amd64.deb");
      assert.equal(release.signed, false);
      assert.equal(release.download_url, LINUX_PREVIEW_CANDIDATE.expectedPackageUrl);
      assert.equal(release.checksum_url, LINUX_PREVIEW_CANDIDATE.expectedChecksumUrl);
      assert.equal(release.release_notes_url, LINUX_PREVIEW_CANDIDATE.githubReleaseUrl);

      const apiRes = getLinuxApi();
      assert.equal(apiRes.status, 200);
      assert.equal(apiRes.headers.get("X-Content-Type-Options"), "nosniff");
      const body = await apiRes.json();
      assert.equal(body.available, true);
      assert.equal(body.sha256, LINUX_PREVIEW_CANDIDATE.sha256);

      const dlRes = downloadLinux();
      assert.equal(dlRes.status, 302);
      assert.equal(dlRes.headers.get("location"), LINUX_PREVIEW_CANDIDATE.expectedPackageUrl);
      assert.equal(dlRes.headers.get("Cache-Control"), "no-store");
    },
  );
});
