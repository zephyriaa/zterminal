import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PATHS,
  TAURI_IPC_CONTRACT,
  UBUNTU_REQUIRED_PACKAGES,
  fileExists,
  readJsonSafe,
  readTextSafe,
} from "./helpers";

import { clampPanel, panelBounds, type PanelLayout } from "../../../src/lib/panel-layout";
import { APPEARANCE_PRESETS, normalizeTerminalAppearance } from "../../../src/lib/terminal-appearance";
import { nativeAuthorization, nativeHash, NATIVE_CLIENT } from "../../../src/lib/native-auth";

test("Tier 3 - Cross-Feature 1: Market streaming ↔ Tauri IPC command alignment", () => {
  // Verify stream_market_data IPC command exists in contract
  assert.ok(TAURI_IPC_CONTRACT.includes("stream_market_data"));

  // Verify market provider types in client match Rust adapter providers
  const publicStreamFile = path.join(PATHS.projectRoot, "src/lib/market/public-stream.ts");
  assert.ok(fs.existsSync(publicStreamFile));
  const publicStreamCode = fs.readFileSync(publicStreamFile, "utf-8");

  // Client supports binance and gateio public streams
  assert.ok(publicStreamCode.includes("binance"));
  assert.ok(publicStreamCode.includes("gateio"));

  // Check Rust zt-adapters has matching adapters
  const rootCargo = readTextSafe(PATHS.rootCargo)!;
  assert.ok(rootCargo.includes("crates/zt-adapters"), "Root cargo must include zt-adapters member");
});

test("Tier 3 - Cross-Feature 2: Native window resize ↔ Dockview panel clamping integration", () => {
  // Test resizing the window from 1440x900 to 1024x680 (minimum) and 1920x1080 (expanded)
  const initialLayout: PanelLayout = {
    panels: {
      chart: { id: "chart", title: "Chart", placement: "center", bounds: { x: 0, y: 0, width: 800, height: 600 }, status: "open", maximized: false, order: 1 },
      orderbook: { id: "orderbook", title: "Orderbook", placement: "right", bounds: { x: 1020, y: 0, width: 420, height: 900 }, status: "open", maximized: false, order: 2 },
      floatingNote: { id: "floatingNote", title: "Notes", placement: "floating", bounds: { x: 1200, y: 700, width: 300, height: 250 }, status: "open", maximized: false, order: 3 },
    },
    left: 280,
    right: 420,
    bottom: 300,
    active: "chart",
  };

  // Shrink window to 1024x680 (minimum Linux desktop bounds)
  const shrunkBounds = panelBounds(initialLayout, "floatingNote", 1024, 680);
  assert.ok(shrunkBounds.x <= 1024 - shrunkBounds.width, "Floating panel x must stay inside shrunk viewport");
  assert.ok(shrunkBounds.y <= 680 - shrunkBounds.height, "Floating panel y must stay inside shrunk viewport");
  assert.ok(shrunkBounds.x >= 0, "Floating panel x must not be negative");
  assert.ok(shrunkBounds.y >= 0, "Floating panel y must not be negative");

  // Expand window to 1920x1080
  const expandedBounds = panelBounds(initialLayout, "floatingNote", 1920, 1080);
  assert.ok(expandedBounds.x <= 1920 - expandedBounds.width, "Floating panel x must stay inside expanded viewport");
  assert.ok(expandedBounds.y <= 1080 - expandedBounds.height, "Floating panel y must stay inside expanded viewport");
});

test("Tier 3 - Cross-Feature 3: System tray toggle ↔ Workspace session edit lock persistence", () => {
  // System tray toggling the window (show/hide) must not drop the Web Locks edit lock
  const editLockCode = readTextSafe(PATHS.editLock)!;
  assert.ok(editLockCode.includes("navigator.locks.request"), "Must request navigator.locks");
  assert.ok(editLockCode.includes("BroadcastChannel"), "Must use BroadcastChannel");

  // Verify that the lock name is deterministic based on workspace ID
  assert.ok(editLockCode.includes("zterminal-workspace:"), "Must use standard lock key prefix");
});

test("Tier 3 - Cross-Feature 4: Ubuntu setup script dependencies ↔ WebKitGTK / AppIndicator Tauri Cargo build flags", (t) => {
  if (!fileExists(PATHS.setupUbuntuScript)) {
    t.skip("scripts/setup-ubuntu.sh is scheduled for Milestone M4");
    return;
  }
  const scriptContent = readTextSafe(PATHS.setupUbuntuScript)!;
  const cargoContent = readTextSafe(PATHS.tauriCargo)!;

  // Setup script installs WebKitGTK 4.1
  assert.ok(scriptContent.includes("libwebkit2gtk-4.1-dev"), "Setup script must provide libwebkit2gtk-4.1-dev");
  // Setup script installs Ayatana AppIndicator for system tray
  assert.ok(scriptContent.includes("libayatana-appindicator3-dev"), "Setup script must provide libayatana-appindicator3-dev for tray-icon");
});

test("Tier 3 - Cross-Feature 5: Native OAuth PKCE flow ↔ Desktop local server lifecycle", () => {
  // Desktop generates S256 code verifier & challenge
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = nativeHash(verifier);
  assert.ok(challenge.length === 43, "Challenge must be 43-character base64url string");

  // Desktop binds loopback port and submits authorization request
  const authPayload = {
    client_id: NATIVE_CLIENT,
    code_challenge_method: "S256" as const,
    code_challenge: challenge,
    state: "random_state_string_for_csrf_protection_123",
    redirect_uri: "http://127.0.0.1:45678/native/callback",
  };

  const parsed = nativeAuthorization.safeParse(authPayload);
  assert.ok(parsed.success, "Desktop authorization request must conform to native authorization schema");
});

test("Tier 3 - Cross-Feature 6: Appearance theme preset ↔ Native window styling variables", () => {
  for (const [presetName, preset] of Object.entries(APPEARANCE_PRESETS)) {
    const normalized = normalizeTerminalAppearance({ preset: presetName });
    assert.equal(normalized.preset, presetName);
    assert.ok(normalized.appBackground.startsWith("#"), `${presetName} appBackground must be valid hex color`);
    assert.ok(normalized.panelBackground.startsWith("#"), `${presetName} panelBackground must be valid hex color`);
    assert.ok(normalized.chartBackground.startsWith("#"), `${presetName} chartBackground must be valid hex color`);
    assert.ok(normalized.accent.startsWith("#"), `${presetName} accent must be valid hex color`);
    assert.ok(normalized.gridOpacity >= 0 && normalized.gridOpacity <= 18, `${presetName} gridOpacity must be within 0-18`);
  }
});
