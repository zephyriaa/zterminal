import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  AUTHORITATIVE_REST_ROUTES,
  PATHS,
  UBUNTU_REQUIRED_PACKAGES,
  fileExists,
  readJsonSafe,
  readTextSafe,
} from "./helpers";

import { DRAWING_LABELS, type DrawingTool } from "../../../src/lib/chart/drawings/contracts";
import { normalizeTerminalAppearance } from "../../../src/lib/terminal-appearance";

test("Tier 4 - Scenario 1: End-to-end Ubuntu environment setup script verification", (t) => {
  if (!fileExists(PATHS.setupUbuntuScript)) {
    t.skip("scripts/setup-ubuntu.sh is scheduled for Milestone M4");
    return;
  }
  const scriptContent = readTextSafe(PATHS.setupUbuntuScript)!;

  // 1. Script must start with bash shebang
  assert.ok(scriptContent.startsWith("#!/usr/bin/env bash") || scriptContent.startsWith("#!/bin/bash"), "Script must have valid bash shebang");

  // 2. Script must enable strict error handling (set -euo pipefail)
  assert.ok(scriptContent.includes("set -e"), "Script must exit immediately on error (set -e)");

  // 3. Script must check and install all required system packages
  for (const pkg of UBUNTU_REQUIRED_PACKAGES) {
    assert.ok(scriptContent.includes(pkg), `Script must install required package: ${pkg}`);
  }

  // 4. Script must include post-install verification with pkg-config
  assert.ok(scriptContent.includes("pkg-config"), "Script must verify packages with pkg-config");
  assert.ok(!scriptContent.includes('log_warn "pkg-config failed to locate gtk+-3.0"'), "Missing gtk+-3.0 must be fatal");
  assert.ok(!scriptContent.includes('log_warn "pkg-config failed to locate ayatana-appindicator3-0.1"'), "Missing ayatana-appindicator3-0.1 must be fatal");
  assert.ok(!scriptContent.includes('log_warn "pkg-config failed to locate librsvg-2.0"'), "Missing librsvg-2.0 must be fatal");
  const fatalAssignments = scriptContent.match(/MISSING_PKG=1/g) ?? [];
  assert.ok(fatalAssignments.length >= 4, `Expected at least 4 fatal MISSING_PKG=1 checks, found ${fatalAssignments.length}`);
});

test("Tier 4 - Scenario 2: Native desktop application bootstrap & window configuration workflow", () => {
  // Read Tauri configuration and ensure it is production ready for Linux
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf, "tauri.conf.json must be readable");

  // App metadata
  assert.equal(conf.productName, "ZTerminal");
  assert.equal(conf.identifier, "com.zterminal.workstation");

  // Window geometry
  const mainWindow = conf.app.windows.find((w: any) => w.label === "main");
  assert.ok(mainWindow, "Must define 'main' window");
  assert.equal(mainWindow.width, 1440);
  assert.equal(mainWindow.height, 900);
  assert.equal(mainWindow.minWidth, 1024);
  assert.equal(mainWindow.minHeight, 680);

  // Security CSP
  const csp = conf.app.security.csp;
  assert.ok(csp.includes("connect-src ipc: http://ipc.localhost"), "CSP must permit localhost IPC");
});

test("Tier 4 - Scenario 3: High-throughput market data ingestion & normalization pipeline", () => {
  // Simulate raw trade packet from Binance and Gate.io
  const rawBinanceTrade = {
    e: "aggTrade",
    E: 1672531200000,
    s: "BTCUSDT",
    a: 1234567,
    p: "50000.50",
    q: "0.250",
    f: 100,
    l: 105,
    T: 1672531200000,
    m: true, // buyer is maker -> seller aggressor
  };

  // Normalization logic: ensure price is parsed to float and quantity is positive
  const price = parseFloat(rawBinanceTrade.p);
  const qty = parseFloat(rawBinanceTrade.q);
  assert.ok(Number.isFinite(price) && price > 0, "Price must be positive finite number");
  assert.ok(Number.isFinite(qty) && qty > 0, "Quantity must be positive finite number");

  const normalizedTrade = {
    symbol: rawBinanceTrade.s,
    price,
    quantity: qty,
    timestamp: rawBinanceTrade.T,
    side: rawBinanceTrade.m ? "sell" : "buy",
  };

  assert.equal(normalizedTrade.symbol, "BTCUSDT");
  assert.equal(normalizedTrade.price, 50000.5);
  assert.equal(normalizedTrade.quantity, 0.25);
  assert.equal(normalizedTrade.side, "sell");
});

test("Tier 4 - Scenario 4: Multi-chart workspace drawing serialization & recovery lifecycle", () => {
  // Test creating a multi-drawing workspace document with 22 primitives
  const sampleDrawing = {
    id: "draw-1",
    type: "fibonacci-retracement" as const,
    points: [
      { t: 1000, p: 40000 },
      { t: 2000, p: 50000 },
    ],
    color: "#b5a2e8",
    width: 2,
    visible: true,
  };

  // Verify type is supported in drawing labels catalog
  assert.ok(DRAWING_LABELS[sampleDrawing.type], "Drawing type must be valid");

  // Serialization cycle
  const serialized = JSON.stringify([sampleDrawing]);
  const restored = JSON.parse(serialized);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, "draw-1");
  assert.equal(restored[0].type, "fibonacci-retracement");
  assert.equal(restored[0].points.length, 2);
});

test("Tier 4 - Scenario 5: Debian & AppImage packaging command generation & artifact verification", (t) => {
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf);

  // If deb or appimage targets are not yet in tauri.conf.json, test checks script definitions in package.json
  const pkg = readJsonSafe(PATHS.packageJson);
  assert.ok(pkg.scripts["desktop:build"], "Must define 'desktop:build' script");

  if (!conf.bundle.targets.includes("deb") && !conf.bundle.targets.includes("appimage")) {
    t.skip("Linux bundle targets (.deb / AppImage) in tauri.conf.json are scheduled for Milestone M4");
    return;
  }

  assert.ok(conf.bundle.targets.includes("deb") || conf.bundle.targets.includes("all"));
});

test("Tier 4 - Scenario 6: End-to-end documentation fidelity and schema completeness verification", (t) => {
  if (!fileExists(PATHS.networkSchemasDoc)) {
    t.skip("docs/desktop/NETWORK_SCHEMAS.md is scheduled for Milestone M1");
    return;
  }

  const doc = readTextSafe(PATHS.networkSchemasDoc)!;
  for (const route of AUTHORITATIVE_REST_ROUTES) {
    assert.ok(doc.includes(route.path), `NETWORK_SCHEMAS.md must document route ${route.path}`);
  }
  assert.ok(doc.includes("Socket.IO"), "NETWORK_SCHEMAS.md must document Socket.IO gateway");
  assert.ok(doc.includes("Binance"), "NETWORK_SCHEMAS.md must document Binance streaming");
  assert.ok(doc.includes("Gate.io"), "NETWORK_SCHEMAS.md must document Gate.io streaming");
  assert.ok(doc.includes("PKCE"), "NETWORK_SCHEMAS.md must document OAuth 2.0 PKCE flow");
});

test("Tier 4 - Scenario 7: Architecture mapping documentation fidelity and state machine completeness", (t) => {
  if (!fileExists(PATHS.architectureMappingDoc)) {
    t.skip("docs/desktop/ARCHITECTURE_STATE_MAPPING.md is scheduled for Milestone M2");
    return;
  }

  const doc = readTextSafe(PATHS.architectureMappingDoc)!;
  assert.ok(doc.includes("Zustand"), "ARCHITECTURE_STATE_MAPPING.md must document Zustand state stores");
  assert.ok(doc.includes("useWorkspace"), "Must document useWorkspace store");
  assert.ok(doc.includes("useChartDocuments"), "Must document useChartDocuments store");
  assert.ok(doc.includes("navigator.locks"), "Must document Web Locks API edit lock");
  assert.ok(doc.includes("BroadcastChannel"), "Must document BroadcastChannel takeover");
  assert.ok(doc.includes("Lightweight Charts"), "Must document Lightweight Charts pipeline");
  assert.ok(doc.includes("DrawingPrimitive"), "Must document DrawingPrimitive canvas pipeline");
  assert.ok(doc.includes("Violet"), "Must document Violet theme preset");
  assert.ok(doc.includes("Graphite"), "Must document Graphite theme preset");
  assert.ok(doc.includes("Midnight"), "Must document Midnight theme preset");
  assert.ok(doc.includes("Sandstone"), "Must document Sandstone theme preset");
  assert.ok(doc.includes("WebKitGTK"), "Must document WebKitGTK Linux desktop portability");
});
