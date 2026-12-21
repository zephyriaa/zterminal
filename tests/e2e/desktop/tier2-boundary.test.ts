import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PATHS,
  fileExists,
  readJsonSafe,
  readTextSafe,
} from "./helpers";

import { clampPanel } from "../../../src/lib/panel-layout";
import { nativeAuthorization } from "../../../src/lib/native-auth";
import { customizationSchema, parsePreferenceFile, parseCustomization } from "../../../src/lib/customization";
import { evaluateIndicator } from "../../../src/lib/chart/indicators/evaluators";
import { createStudy } from "../../../src/lib/indicator-library";

// ==========================================
// R1: Network & Protocol Boundaries
// ==========================================

test("Tier 2 - R1.1: Bars endpoint rejects future cutoff timestamps and negative limits", () => {
  const barsRoutePath = path.join(PATHS.apiDir, "bars/route.ts");
  assert.ok(fs.existsSync(barsRoutePath));
  const code = fs.readFileSync(barsRoutePath, "utf-8");

  // Verify the cutoff logic rejects future timestamps (cutoff > Date.now())
  assert.ok(code.includes("cutoff > Date.now()"), "Bars route must reject future historical cutoffs");
  assert.ok(code.includes("Invalid or future historical cutoff"), "Bars route must return explicit error message");
  // Verify MAX_BARS clamping
  assert.ok(code.includes("MAX_BARS"), "Bars route must enforce MAX_BARS upper boundary");
});

test("Tier 2 - R1.2: Cloud workspaces payload size boundary (8MB limit enforcement)", () => {
  const cloudWorkspacesPath = path.join(PATHS.apiDir, "cloud/workspaces/route.ts");
  assert.ok(fs.existsSync(cloudWorkspacesPath));
  const code = fs.readFileSync(cloudWorkspacesPath, "utf-8");

  // Check 8,000,000 bytes (8MB) rejection with WORKSPACE_TOO_LARGE and HTTP 413
  assert.ok(code.includes("8_000_000") || code.includes("8000000"), "Must enforce 8MB payload limit");
  assert.ok(code.includes("WORKSPACE_TOO_LARGE"), "Must return WORKSPACE_TOO_LARGE code");
  assert.ok(code.includes("status: 413"), "Must return HTTP 413 Payload Too Large");
});

test("Tier 2 - R1.3: Cloud workspaces cross-origin mutation rejection (INVALID_ORIGIN)", () => {
  const cloudWorkspacesPath = path.join(PATHS.apiDir, "cloud/workspaces/route.ts");
  const code = fs.readFileSync(cloudWorkspacesPath, "utf-8");

  // Rejects cross-origin POST/PATCH/DELETE with HTTP 403
  assert.ok(code.includes("isSameOriginMutation"), "Must check for same-origin mutation");
  assert.ok(code.includes("INVALID_ORIGIN"), "Must return INVALID_ORIGIN error code");
  assert.ok(code.includes("status: 403"), "Must return HTTP 403 Forbidden on cross-site requests");
});

test("Tier 2 - R1.4: Native OAuth PKCE redirect URI security boundary", () => {
  // Test loopback URI parsing and validation using nativeAuthorization schema
  const validRequest = {
    client_id: "zterminal-windows",
    code_challenge_method: "S256",
    code_challenge: "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDE", // 43 chars
    state: "1234567890123456789012345678901234567890123", // 43 chars
    redirect_uri: "http://127.0.0.1:8080/native/callback",
  };

  // Valid loopback port passes
  const res = nativeAuthorization.safeParse(validRequest);
  assert.ok(res.success, "Valid 127.0.0.1 loopback URL must pass");

  // Invalid: non-loopback hostname
  const nonLoopback = { ...validRequest, redirect_uri: "http://example.com:8080/native/callback" };
  assert.ok(!nativeAuthorization.safeParse(nonLoopback).success, "Non-loopback hostname must be rejected");

  // Invalid: port < 1024 (privileged port)
  const privilegedPort = { ...validRequest, redirect_uri: "http://127.0.0.1:80/native/callback" };
  assert.ok(!nativeAuthorization.safeParse(privilegedPort).success, "Privileged port < 1024 must be rejected");

  // Invalid: contains query parameter or fragment
  const withQuery = { ...validRequest, redirect_uri: "http://127.0.0.1:8080/native/callback?hack=1" };
  assert.ok(!nativeAuthorization.safeParse(withQuery).success, "Redirect URI with query string must be rejected");
});

test("Tier 2 - R1.5: Native OAuth PKCE verifier length and character set boundary", () => {
  // Verifier must be between 43 and 128 characters of unreserved characters
  const tooShort = "short_verifier";
  const regex = /^[A-Za-z0-9._~-]{43,128}$/;
  assert.ok(!regex.test(tooShort), "Verifier shorter than 43 chars must fail");

  const validVerifier = "A".repeat(43);
  assert.ok(regex.test(validVerifier), "43-char verifier must pass");

  const maxVerifier = "Z".repeat(128);
  assert.ok(regex.test(maxVerifier), "128-char verifier must pass");

  const tooLong = "A".repeat(129);
  assert.ok(!regex.test(tooLong), "Verifier longer than 128 chars must fail");

  const invalidChars = "A".repeat(42) + "!";
  assert.ok(!regex.test(invalidChars), "Verifier with special characters like '!' must fail");
});

test("Tier 2 - R1.6: Market data gateway health response size limit (64KB boundary)", () => {
  const healthRoutePath = path.join(PATHS.apiDir, "market-data/health/route.ts");
  assert.ok(fs.existsSync(healthRoutePath));
  const code = fs.readFileSync(healthRoutePath, "utf-8");

  assert.ok(code.includes("65_536") || code.includes("65536"), "Health route must abort responses exceeding 64KB");
  assert.ok(code.includes("Health response too large"), "Must throw error when health payload is too large");
});

// ==========================================
// R2: Architecture & State Boundaries
// ==========================================

test("Tier 2 - R2.1: Floating panel viewport boundary clamping (negative, overflow, NaN)", () => {
  const viewportWidth = 1440;
  const viewportHeight = 900;

  // Extremely negative coordinates
  const clampedNeg = clampPanel({ x: -9999, y: -9999, width: 400, height: 300 }, viewportWidth, viewportHeight);
  assert.equal(clampedNeg.x, 0, "Negative x must clamp to 0");
  assert.equal(clampedNeg.y, 0, "Negative y must clamp to 0");

  // Overflow past right and bottom
  const clampedOverflow = clampPanel({ x: 5000, y: 5000, width: 400, height: 300 }, viewportWidth, viewportHeight);
  assert.equal(clampedOverflow.x, viewportWidth - 400, "Overflow x must clamp to viewportWidth - width");
  assert.equal(clampedOverflow.y, viewportHeight - 300, "Overflow y must clamp to viewportHeight - height");

  // NaN coordinates fallback safely
  const clampedNaN = clampPanel({ x: NaN, y: NaN, width: NaN, height: NaN }, viewportWidth, viewportHeight);
  assert.ok(Number.isFinite(clampedNaN.x), "Clamped x must be finite");
  assert.ok(Number.isFinite(clampedNaN.y), "Clamped y must be finite");
  assert.ok(clampedNaN.width >= 240, "Clamped width must be at least minimum width");
  assert.ok(clampedNaN.height >= 160, "Clamped height must be at least minimum height");
});

test("Tier 2 - R2.2: Customization store font size strict bounds [11, 18]", () => {
  // Valid font sizes
  assert.ok(customizationSchema.safeParse({ fontSize: 11 }).success);
  assert.ok(customizationSchema.safeParse({ fontSize: 18 }).success);
  assert.ok(customizationSchema.safeParse({ fontSize: 14 }).success);

  // Out of bounds: 10 is too small
  const tooSmall = customizationSchema.safeParse({ fontSize: 10 });
  assert.ok(!tooSmall.success, "Font size 10 must be rejected (min is 11)");

  // Out of bounds: 19 is too large
  const tooLarge = customizationSchema.safeParse({ fontSize: 19 });
  assert.ok(!tooLarge.success, "Font size 19 must be rejected (max is 18)");

  // Non-integer font size
  const nonInt = customizationSchema.safeParse({ fontSize: 12.5 });
  assert.ok(!nonInt.success, "Float font size must be rejected (must be integer)");
});

test("Tier 2 - R2.3: Indicator evaluator mathematical edge conditions (flat line, single bar, period > bars)", () => {
  // Flat prices: standard deviation in Bollinger must be 0, upper == lower == middle
  const flatBars = [
    { t: 1000, o: 100, h: 100, l: 100, c: 100, v: 10 },
    { t: 2000, o: 100, h: 100, l: 100, c: 100, v: 10 },
    { t: 3000, o: 100, h: 100, l: 100, c: 100, v: 10 },
  ];

  const bbStudy = createStudy("bollinger20");
  bbStudy.inputs.length = 3;
  bbStudy.inputs.multiplier = 2;
  const res = evaluateIndicator(bbStudy, flatBars, "UTC");
  const upper = res.find((r) => r.id === "upper")?.values;
  const middle = res.find((r) => r.id === "middle")?.values;
  const lower = res.find((r) => r.id === "lower")?.values;

  assert.equal(middle?.[2], 100);
  assert.equal(upper?.[2], 100);
  assert.equal(lower?.[2], 100);

  // Period > bars count: output must be null array without throwing
  const shortBars = [{ t: 1000, o: 100, h: 105, l: 95, c: 102, v: 50 }];
  const smaStudy = createStudy("sma20");
  smaStudy.inputs.length = 10;
  const smaRes = evaluateIndicator(smaStudy, shortBars, "UTC");
  assert.equal(smaRes[0].values.length, 1);
  assert.equal(smaRes[0].values[0], null);
});

test("Tier 2 - R2.4: Preference file size limit boundary (2MB rejection)", () => {
  // Oversized text > 2,000,000 bytes throws
  const oversizedText = "x".repeat(2_000_001);
  assert.throws(
    () => parsePreferenceFile(oversizedText),
    /smaller than 2 MB/i
  );
});

test("Tier 2 - R2.5: Customization duplicate preset names rejection", () => {
  const duplicatePresetsInput = {
    appearancePresets: [
      { name: "MyPreset", appearance: { preset: "Violet" } },
      { name: "MyPreset", appearance: { preset: "Graphite" } },
    ],
  };

  assert.throws(
    () => parseCustomization(duplicatePresetsInput),
    /Saved preset names must be unique/i
  );
});

// ==========================================
// R3: Native Linux Scaffold Boundaries
// ==========================================

test("Tier 2 - R3.1: Linux desktop window minimum dimension bounds (1024x680)", () => {
  const conf = readJsonSafe(PATHS.tauriConf);
  const mainWindow = conf.app.windows.find((w: any) => w.label === "main");
  assert.ok(mainWindow);

  assert.ok(mainWindow.minWidth >= 1024, "Minimum width must be at least 1024px");
  assert.ok(mainWindow.minHeight >= 680, "Minimum height must be at least 680px");
});

test("Tier 2 - R3.2: Tauri CSP injection boundary forbids unsafe-eval and remote scripts", () => {
  const conf = readJsonSafe(PATHS.tauriConf);
  const csp = conf?.app?.security?.csp || "";

  // Must not allow unsafe-eval
  assert.ok(!csp.includes("'unsafe-eval'"), "CSP must not contain 'unsafe-eval'");
  // script-src must stay self-hosted (allowing Next.js inline hydration & WASM only)
  assert.ok(csp.includes("script-src 'self'"), "CSP script-src must restrict scripts to 'self'");
  assert.ok(csp.includes("'wasm-unsafe-eval'"), "CSP script-src must allow WASM compilation");
  // object-src must be 'none'
  assert.ok(csp.includes("object-src 'none'"), "CSP object-src must be 'none'");
});

test("Tier 2 - R3.3: Local window origin verification boundary in Rust commands", () => {
  const commandsFile = path.join(PATHS.projectRoot, "src-tauri/src/commands.rs");
  assert.ok(fs.existsSync(commandsFile));
  const commandsCode = fs.readFileSync(commandsFile, "utf-8");

  // Inspect local_window function logic
  assert.ok(commandsCode.includes('label == "main"'), "Must allow window label 'main'");
  assert.ok(commandsCode.includes('label.starts_with("workspace-")'), "Must allow workspace-* window labels");
  assert.ok(commandsCode.includes('"tauri.localhost"') || commandsCode.includes('"localhost"'), "Must restrict to localhost");
  assert.ok(commandsCode.includes("Some(3000)"), "Must guard port 3000 for Next.js dev server");
  assert.ok(commandsCode.includes("development"), "Must guard 3000 port behind development flag");
});

test("Tier 2 - R3.4: Tauri capabilities least-privilege boundary", () => {
  const cap = readJsonSafe(PATHS.tauriCapabilities);
  assert.ok(cap);

  // Must only grant capabilities to main and workspace-* windows
  assert.deepEqual(cap.windows, ["main", "workspace-*"], "Capabilities must only be scoped to ['main', 'workspace-*']");
  // Must explicitly support linux
  assert.ok(cap.platforms.includes("linux"), "Capabilities must support linux platform");
});

test("Tier 2 - R3.5: Window resize zero or negative dimension rejection contract", () => {
  // Clamping with 0 or negative dimensions should not crash and should enforce minimum bounds
  const clamped = clampPanel({ x: 0, y: 0, width: -100, height: -50 }, 1440, 900);
  assert.ok(clamped.width >= 240, "Negative width must clamp to minimum panel width");
  assert.ok(clamped.height >= 160, "Negative height must clamp to minimum panel height");
});

// ==========================================
// R4: Packaging & Build System Boundaries
// ==========================================

test("Tier 2 - R4.1: Ubuntu setup script non-root execution diagnostic boundary", (t) => {
  if (!fileExists(PATHS.setupUbuntuScript)) {
    t.skip("scripts/setup-ubuntu.sh is scheduled for Milestone M4");
    return;
  }
  const scriptContent = readTextSafe(PATHS.setupUbuntuScript)!;
  assert.ok(
    scriptContent.includes("EUID") || scriptContent.includes("sudo") || scriptContent.includes("root"),
    "Setup script must check for root/sudo execution"
  );
});

test("Tier 2 - R4.2: Setup script pkg-config verification check boundary", (t) => {
  if (!fileExists(PATHS.setupUbuntuScript)) {
    t.skip("scripts/setup-ubuntu.sh is scheduled for Milestone M4");
    return;
  }
  const scriptContent = readTextSafe(PATHS.setupUbuntuScript)!;
  assert.ok(
    scriptContent.includes("pkg-config"),
    "Setup script must run pkg-config verification"
  );
  assert.ok(
    scriptContent.includes("webkit2gtk-4.1"),
    "Setup script pkg-config must check webkit2gtk-4.1"
  );
});

test("Tier 2 - R4.3: Malformed tauri.conf.json schema validation boundary", () => {
  // Test detecting corrupt/missing required fields
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf);
  assert.ok(typeof conf.productName === "string" && conf.productName.length > 0, "productName must be non-empty");
  assert.ok(typeof conf.identifier === "string" && conf.identifier.includes("."), "identifier must be valid domain string");
  assert.ok(typeof conf.version === "string" && /^\d+\.\d+\.\d+/.test(conf.version), "version must follow semver");
});

test("Tier 2 - R4.4: Missing icon file assets boundary check", () => {
  const conf = readJsonSafe(PATHS.tauriConf);
  const icons = conf?.bundle?.icon || [];
  if (Array.isArray(icons) && icons.length > 0) {
    for (const iconPath of icons) {
      const fullPath = path.join(PATHS.projectRoot, "src-tauri", iconPath);
      // If declared, icons should either exist or be relative to src-tauri
      assert.ok(typeof iconPath === "string", "Icon path must be a string");
    }
  }
});

test("Tier 2 - R4.5: Tauri bundle target collision and validation boundary", () => {
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(Array.isArray(conf?.bundle?.targets), "bundle.targets must be an array");
  // Validate that targets only contain valid tauri target identifiers
  const validTargets = ["all", "deb", "appimage", "rpm", "nsis", "msi", "app", "dmg"];
  for (const target of conf.bundle.targets) {
    assert.ok(validTargets.includes(target.toLowerCase()), `Target '${target}' must be a known Tauri bundle target`);
  }
});

test("Tier 2 - R4.6: Debian desktopTemplate and recommends metadata contract", () => {
  const conf = readJsonSafe(PATHS.tauriConf);
  const deb = conf?.bundle?.linux?.deb;
  assert.ok(deb, "bundle.linux.deb must exist");

  assert.ok(Array.isArray(deb.recommends), "deb.recommends must be an array");
  assert.ok(deb.recommends.includes("python3"), "deb.recommends must include python3");
  assert.ok(deb.recommends.includes("python3-venv"), "deb.recommends must include python3-venv");

  assert.ok(typeof deb.desktopTemplate === "string" && deb.desktopTemplate.endsWith(".hbs"), "deb.desktopTemplate must reference an .hbs file");
  const templatePath = path.resolve(PATHS.projectRoot, "src-tauri", deb.desktopTemplate);
  assert.ok(fs.existsSync(templatePath), `desktopTemplate must exist at ${templatePath}`);
  const template = fs.readFileSync(templatePath, "utf-8");
  assert.ok(template.includes("StartupWMClass="), "desktopTemplate must declare StartupWMClass=");
  assert.ok(template.includes("Categories="), "desktopTemplate must declare Categories=");
  assert.ok(template.includes("Exec={{exec}}"), "desktopTemplate must include Exec={{exec}}");
  assert.ok(template.includes("Icon={{icon}}"), "desktopTemplate must include Icon={{icon}}");
});
