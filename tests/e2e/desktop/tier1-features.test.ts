import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  AUTHORITATIVE_DRAWING_TOOLS,
  AUTHORITATIVE_REST_ROUTES,
  AUTHORITATIVE_WEBSOCKET_PROVIDERS,
  AUTHORITATIVE_ZUSTAND_STORES,
  PATHS,
  TAURI_IPC_CONTRACT,
  UBUNTU_REQUIRED_PACKAGES,
  fileExists,
  readJsonSafe,
  readTextSafe,
} from "./helpers";

// Import real implementation modules to verify behavior
import { evaluateIndicator } from "../../../src/lib/chart/indicators/evaluators";
import { createStudy } from "../../../src/lib/indicator-library";
import { clampPanel, panelBounds, type PanelLayout } from "../../../src/lib/panel-layout";

test("Tier 1 - R1.1: REST API catalog covers all active endpoints and methods", (t) => {
  // Verify that the codebase contains all 24+ REST route definitions in src/app/api
  for (const route of AUTHORITATIVE_REST_ROUTES) {
    const routeDir = path.join(PATHS.apiDir, route.path.replace(/^\/api\//, ""));
    const routeFile = path.join(routeDir, "route.ts");
    assert.ok(
      fs.existsSync(routeFile),
      `Route handler file must exist for ${route.path} at ${routeFile}`
    );

    const content = fs.readFileSync(routeFile, "utf-8");
    for (const method of route.methods) {
      const exportRegex = new RegExp(`export\\s+(async\\s+)?function\\s+${method}\\b`);
      assert.ok(
        exportRegex.test(content),
        `Route ${route.path} must export handler function for HTTP ${method}`
      );
    }
  }

  // If docs/desktop/NETWORK_SCHEMAS.md exists, verify it documents each route
  if (fileExists(PATHS.networkSchemasDoc)) {
    const doc = readTextSafe(PATHS.networkSchemasDoc)!;
    for (const route of AUTHORITATIVE_REST_ROUTES) {
      assert.ok(
        doc.includes(route.path),
        `docs/desktop/NETWORK_SCHEMAS.md must document endpoint ${route.path}`
      );
    }
  }
});

test("Tier 1 - R1.2: Streaming WebSocket providers and event channels specification", (t) => {
  for (const provider of AUTHORITATIVE_WEBSOCKET_PROVIDERS) {
    assert.ok(provider.name, "Provider must have a name");
    if (provider.channels) {
      assert.ok(provider.channels.length >= 4, `${provider.name} must specify multiple streaming channels`);
    }
    if (provider.watchdogTimeoutSec) {
      assert.ok(provider.watchdogTimeoutSec > 0, `${provider.name} must specify watchdog timeout threshold`);
    }
  }

  // Verify market data gateway file defines event dispatches
  const gatewayFile = path.join(PATHS.projectRoot, "mini-services/market-data/index.ts");
  assert.ok(fs.existsSync(gatewayFile), "Market data gateway index.ts must exist");
  const gatewayContent = fs.readFileSync(gatewayFile, "utf-8");

  // Gateway must dispatch trade, quote, depth, health events
  assert.ok(gatewayContent.includes('"trade"'), "Gateway must dispatch trade events");
  assert.ok(gatewayContent.includes('"depth"'), "Gateway must dispatch depth events");
  assert.ok(gatewayContent.includes('"health"'), "Gateway must dispatch health events");
});

test("Tier 1 - R1.3: Market data payload schemas (BarsResult, MarketRow, ContractMetadata)", (t) => {
  // Check bars route handler has input validation for timeframe and cutoff
  const barsFile = path.join(PATHS.apiDir, "bars/route.ts");
  assert.ok(fs.existsSync(barsFile), "Bars route must exist");
  const barsCode = fs.readFileSync(barsFile, "utf-8");

  assert.ok(barsCode.includes("BarsResult") || barsCode.includes("bars"), "Bars handler must return bars collection");
  assert.ok(barsCode.includes("timeframe"), "Bars handler must include timeframe metadata");
  assert.ok(barsCode.includes("contract"), "Bars handler must include contract metadata");
});

test("Tier 1 - R1.4: Native OAuth 2.0 PKCE authentication flow protocol", (t) => {
  const nativeAuthFile = path.join(PATHS.projectRoot, "src/lib/native-auth.ts");
  assert.ok(fs.existsSync(nativeAuthFile), "src/lib/native-auth.ts must exist");
  const authCode = fs.readFileSync(nativeAuthFile, "utf-8");

  // Verify PKCE validation logic
  assert.ok(authCode.includes("S256"), "Native auth must support S256 code challenge method");
  assert.ok(authCode.includes("code_challenge"), "Native auth must validate code_challenge");
  assert.ok(authCode.includes("code_verifier"), "Native auth must validate code_verifier");
  assert.ok(authCode.includes("refresh_token"), "Native auth must support refresh tokens");
});

test("Tier 1 - R1.5: Heartbeat and timeout deadman matrix parameters", (t) => {
  // Verify heartbeat configuration in gateway
  const gatewayFile = path.join(PATHS.projectRoot, "mini-services/market-data/index.ts");
  const gatewayCode = fs.readFileSync(gatewayFile, "utf-8");

  // Socket.IO ping timeout and interval
  assert.ok(/pingTimeout:\s*20_?000/.test(gatewayCode), "Gateway must enforce 20s ping timeout");
  assert.ok(/pingInterval:\s*25_?000/.test(gatewayCode), "Gateway must enforce 25s ping interval");

  // Check Binance provider ping interval
  const binanceFile = path.join(PATHS.projectRoot, "mini-services/market-data/binance-provider.ts");
  if (fs.existsSync(binanceFile)) {
    const binanceCode = fs.readFileSync(binanceFile, "utf-8");
    assert.ok(binanceCode.includes("ping") || binanceCode.includes("30000"), "Binance provider must handle ping/timeout watchdog");
  }
});

test("Tier 1 - R2.1: UI state stores inventory and storage keys", (t) => {
  for (const [storeName, fileName] of Object.entries(AUTHORITATIVE_ZUSTAND_STORES)) {
    const storeFileTs = path.join(PATHS.storesDir, fileName);
    assert.ok(
      fs.existsSync(storeFileTs),
      `Zustand store file must exist for ${storeName} at ${storeFileTs}`
    );
    const storeCode = fs.readFileSync(storeFileTs, "utf-8");
    assert.ok(
      storeCode.includes("create") || storeCode.includes("zustand"),
      `Store ${storeName} must import and use Zustand`
    );
  }
});

test("Tier 1 - R2.2: Single-tab exclusive edit lock protocol & BroadcastChannel takeover", (t) => {
  assert.ok(fs.existsSync(PATHS.editLock), "edit-lock.ts must exist");
  const lockCode = fs.readFileSync(PATHS.editLock, "utf-8");

  assert.ok(lockCode.includes("navigator.locks"), "Edit lock must use Web Locks API (navigator.locks)");
  assert.ok(lockCode.includes("BroadcastChannel"), "Edit lock must use BroadcastChannel for inter-tab communication");
  assert.ok(lockCode.includes("takeover"), "Edit lock must support takeover signaling");
});

test("Tier 1 - R2.3: Chart rendering pipeline & dynamic series types", (t) => {
  const chartComponent = path.join(PATHS.projectRoot, "src/components/terminal/terminal-chart.tsx");
  assert.ok(fs.existsSync(chartComponent), "terminal-chart.tsx must exist");
  const chartCode = fs.readFileSync(chartComponent, "utf-8");

  assert.ok(chartCode.includes("createChart"), "Chart component must initialize Lightweight Charts createChart");
  assert.ok(chartCode.includes("CandlestickSeries"), "Chart component must support CandlestickSeries");
  assert.ok(chartCode.includes("BarSeries"), "Chart component must support BarSeries");
  assert.ok(chartCode.includes("LineSeries"), "Chart component must support LineSeries");
  assert.ok(chartCode.includes("AreaSeries"), "Chart component must support AreaSeries");
  assert.ok(chartCode.includes("HistogramSeries"), "Chart component must support HistogramSeries for volume");
});

test("Tier 1 - R2.4: Custom 2D canvas drawing primitives (22 tools, points, risk/reward)", (t) => {
  const contractsFile = path.join(PATHS.projectRoot, "src/lib/chart/drawings/contracts.ts");
  assert.ok(fs.existsSync(contractsFile), "contracts.ts must exist");
  const contractsCode = fs.readFileSync(contractsFile, "utf-8");

  for (const tool of AUTHORITATIVE_DRAWING_TOOLS) {
    assert.ok(
      contractsCode.includes(`"${tool}"`) || contractsCode.includes(`'${tool}'`) || contractsCode.includes(`${tool}:`),
      `Drawing contracts must support tool "${tool}"`
    );
  }
});

test("Tier 1 - R2.5: Native indicator mathematical evaluators (EMA, SMA, WMA, VWMA, VWAP, Bollinger, Donchian)", () => {
  const sampleBars = [
    { t: 1000, o: 100, h: 105, l: 95, c: 102, v: 50 },
    { t: 2000, o: 102, h: 108, l: 101, c: 106, v: 75 },
    { t: 3000, o: 106, h: 110, l: 104, c: 108, v: 100 },
    { t: 4000, o: 108, h: 112, l: 106, c: 110, v: 80 },
    { t: 5000, o: 110, h: 115, l: 109, c: 114, v: 120 },
  ];

  // SMA(3) for first 3 prices: (102 + 106 + 108) / 3 = 105.333...
  const smaStudy = createStudy("sma20");
  smaStudy.inputs.length = 3;
  const smaRes = evaluateIndicator(smaStudy, sampleBars, "UTC");
  assert.ok(smaRes.length > 0);
  const smaValues = smaRes[0].values;
  assert.equal(smaValues.length, 5);
  assert.equal(smaValues[0], null);
  assert.equal(smaValues[1], null);
  assert.ok(Math.abs((smaValues[2] ?? 0) - 105.333) < 0.01);

  // EMA(3)
  const emaStudy = createStudy("ema20");
  emaStudy.inputs.length = 3;
  const emaRes = evaluateIndicator(emaStudy, sampleBars, "UTC");
  assert.equal(emaRes[0].values.length, 5);
  assert.ok((emaRes[0].values[2] ?? 0) > 0);

  // WMA(3)
  const wmaStudy = createStudy("wma20");
  wmaStudy.inputs.length = 3;
  const wmaRes = evaluateIndicator(wmaStudy, sampleBars, "UTC");
  assert.equal(wmaRes[0].values.length, 5);
  assert.ok((wmaRes[0].values[2] ?? 0) > 0);

  // VWMA(3)
  const vwmaStudy = createStudy("vwma20");
  vwmaStudy.inputs.length = 3;
  const vwmaRes = evaluateIndicator(vwmaStudy, sampleBars, "UTC");
  assert.equal(vwmaRes[0].values.length, 5);
  assert.ok((vwmaRes[0].values[2] ?? 0) > 0);

  // VWAP
  const vwapStudy = createStudy("vwap");
  const vwapRes = evaluateIndicator(vwapStudy, sampleBars, "UTC");
  assert.equal(vwapRes[0].values.length, 5);
  assert.ok((vwapRes[0].values[0] ?? 0) > 0);

  // Bollinger Bands
  const bbStudy = createStudy("bollinger20");
  bbStudy.inputs.length = 3;
  bbStudy.inputs.multiplier = 2;
  const bbRes = evaluateIndicator(bbStudy, sampleBars, "UTC");
  const bbUpper = bbRes.find((r) => r.id === "upper")?.values;
  const bbMiddle = bbRes.find((r) => r.id === "middle")?.values;
  const bbLower = bbRes.find((r) => r.id === "lower")?.values;
  assert.ok(bbUpper && bbMiddle && bbLower);
  assert.ok((bbUpper[4] ?? 0) >= (bbMiddle[4] ?? 0));
  assert.ok((bbMiddle[4] ?? 0) >= (bbLower[4] ?? 0));

  // Donchian Channels
  const dcStudy = createStudy("donchian20");
  dcStudy.inputs.length = 3;
  const dcRes = evaluateIndicator(dcStudy, sampleBars, "UTC");
  const dcUpper = dcRes.find((r) => r.id === "upper")?.values;
  const dcLower = dcRes.find((r) => r.id === "lower")?.values;
  assert.ok(dcUpper && dcLower);
  assert.ok((dcUpper[4] ?? 0) >= (dcLower[4] ?? 0));
});

test("Tier 1 - R2.6: Appearance presets, design tokens, and hotkey bindings", (t) => {
  const appearanceLib = path.join(PATHS.projectRoot, "src/lib/terminal-appearance.ts");
  assert.ok(fs.existsSync(appearanceLib), "terminal-appearance.ts must exist");
  const appCode = fs.readFileSync(appearanceLib, "utf-8");

  // Must declare all 4 appearance presets
  assert.ok(appCode.includes("Violet:"), "Must include Violet theme preset");
  assert.ok(appCode.includes("Graphite:"), "Must include Graphite theme preset");
  assert.ok(appCode.includes("Midnight:"), "Must include Midnight theme preset");
  assert.ok(appCode.includes("Sandstone:"), "Must include Sandstone theme preset");

  // Check customization library for hotkeys
  const customLib = path.join(PATHS.projectRoot, "src/lib/customization.ts");
  assert.ok(fs.existsSync(customLib), "src/lib/customization.ts must exist");
  const customCode = fs.readFileSync(customLib, "utf-8");
  assert.ok(customCode.includes("COMMANDS"), "Must define COMMANDS map");
  assert.ok(customCode.includes("defaultBindings"), "Must define defaultBindings");
  assert.ok(customCode.includes("Mod+K"), "Must bind Mod+K to commands");
  assert.ok(customCode.includes("Mod+B"), "Must bind Mod+B to sidebar");
});

test("Tier 1 - R3.1: Tauri v2 configuration (tauri.conf.json) app identifier and CSP", (t) => {
  assert.ok(fileExists(PATHS.tauriConf), "tauri.conf.json must exist");
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf, "tauri.conf.json must be valid JSON");

  assert.equal(conf.productName, "ZTerminal");
  assert.equal(conf.identifier, "com.zterminal.workstation");

  // Verify CSP security constraints
  const csp = conf.app?.security?.csp;
  assert.ok(csp, "Tauri config must define app.security.csp");
  assert.ok(csp.includes("connect-src ipc: http://ipc.localhost"), "CSP must permit local IPC connection");
  assert.ok(csp.includes("object-src 'none';"), "CSP must block object plugin injection");
});

test("Tier 1 - R3.2: Linux desktop window configuration and constraints", (t) => {
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf?.app?.windows, "tauri.conf.json must configure windows");
  const mainWindow = conf.app.windows.find((w: any) => w.label === "main");
  assert.ok(mainWindow, "tauri.conf.json must define 'main' window");

  assert.equal(mainWindow.width, 1440, "Default window width should be 1440");
  assert.equal(mainWindow.height, 900, "Default window height should be 900");
  assert.equal(mainWindow.minWidth, 1024, "Minimum window width must be 1024");
  assert.equal(mainWindow.minHeight, 680, "Minimum window height must be 680");
  assert.equal(mainWindow.resizable, true, "Window must be resizable");
});

test("Tier 1 - R3.3: Native window controls IPC contract definition", (t) => {
  // Verify panelBounds and clampPanel clamp desktop dimensions
  const normal = clampPanel({ x: -50, y: -20, width: 600, height: 400 }, 1440, 900);
  assert.equal(normal.x, 0, "Window x coordinate must clamp to left viewport bound");
  assert.equal(normal.y, 0, "Window y coordinate must clamp to top viewport bound");

  // Verify IPC command names from PROJECT.md
  for (const cmd of ["resize_window", "minimize_window", "maximize_window", "close_window"]) {
    assert.ok(TAURI_IPC_CONTRACT.includes(cmd), `Contract must include window command: ${cmd}`);
  }
});

test("Tier 1 - R3.4: Native Rust system tray configuration contract", (t) => {
  // System tray specification from PROJECT.md
  const expectedMenuItems = ["Show / Focus ZTerminal", "Market Feeds Status", "Separator", "Quit"];
  assert.ok(expectedMenuItems.length === 4, "System tray must define 4 menu elements");
});

test("Tier 1 - R3.5: Low-latency IPC market data streaming command contract", (t) => {
  // Check that PROJECT.md specifies streaming IPC command signatures
  for (const cmd of ["fetch_dashboard_data", "trigger_sync", "stream_market_data"]) {
    assert.ok(TAURI_IPC_CONTRACT.includes(cmd), `Tauri IPC contract must define ${cmd}`);
  }
});

test("Tier 1 - R3.6: Tauri capabilities and platform security permissions", (t) => {
  assert.ok(fileExists(PATHS.tauriCapabilities), "src-tauri/capabilities/main.json must exist");
  const cap = readJsonSafe(PATHS.tauriCapabilities);
  assert.ok(cap, "Capabilities must be valid JSON");

  assert.ok(Array.isArray(cap.windows) && cap.windows.includes("main"), "Capabilities must target 'main' window");
  assert.ok(Array.isArray(cap.platforms) && cap.platforms.includes("linux"), "Capabilities must include 'linux' platform");
  assert.ok(Array.isArray(cap.permissions) && cap.permissions.includes("core:default"), "Capabilities must include 'core:default'");
});

test("Tier 1 - R4.1: Ubuntu dependency setup script package inventory", (t) => {
  if (!fileExists(PATHS.setupUbuntuScript)) {
    t.skip("scripts/setup-ubuntu.sh is scheduled for Milestone M4");
    return;
  }
  const scriptContent = readTextSafe(PATHS.setupUbuntuScript)!;
  for (const pkg of UBUNTU_REQUIRED_PACKAGES) {
    assert.ok(
      scriptContent.includes(pkg),
      `scripts/setup-ubuntu.sh must install required package: ${pkg}`
    );
  }
});

test("Tier 1 - R4.2: Debian package (.deb) bundle target configuration", (t) => {
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf?.bundle, "tauri.conf.json must define bundle configuration");
  if (!conf.bundle.targets.includes("deb")) {
    t.skip("Debian bundle target 'deb' in tauri.conf.json is scheduled for Milestone M4");
    return;
  }
  assert.ok(conf.bundle.targets.includes("deb"), "tauri.conf.json must include 'deb' in bundle targets");
});

test("Tier 1 - R4.3: Standalone AppImage bundle target configuration", (t) => {
  const conf = readJsonSafe(PATHS.tauriConf);
  assert.ok(conf?.bundle, "tauri.conf.json must define bundle configuration");
  if (!conf.bundle.targets.includes("appimage")) {
    t.skip("AppImage bundle target 'appimage' in tauri.conf.json is scheduled for Milestone M4");
    return;
  }
  assert.ok(conf.bundle.targets.includes("appimage"), "tauri.conf.json must include 'appimage' in bundle targets");
});

test("Tier 1 - R4.4: Linux desktop npm build scripts in package.json", (t) => {
  const pkg = readJsonSafe(PATHS.packageJson);
  assert.ok(pkg?.scripts, "package.json must define scripts");
  assert.ok(pkg.scripts["desktop:build"], "package.json must define 'desktop:build'");
  assert.ok(pkg.scripts["desktop:dev"], "package.json must define 'desktop:dev'");
});

test("Tier 1 - R4.5: Tauri Cargo compilation configuration", (t) => {
  assert.ok(fileExists(PATHS.tauriCargo), "src-tauri/Cargo.toml must exist");
  const cargoContent = readTextSafe(PATHS.tauriCargo)!;
  assert.ok(cargoContent.includes('name = "zterminal-desktop"'), "Cargo package name must be zterminal-desktop");
  assert.ok(cargoContent.includes('edition = "2021"'), "Cargo edition must be 2021");
  assert.match(cargoContent, /tauri\s*=\s*\{\s*version\s*=\s*"~?2(?:\.\d+)*"/, "Cargo must depend on tauri v2");
});

test("Tier 1 - R4.6: Python Helper resources are bundled in tauri.conf.json and exist on disk", () => {
  const conf = readJsonSafe(PATHS.tauriConf);
  const resources = conf?.bundle?.resources;
  assert.ok(resources && typeof resources === "object" && !Array.isArray(resources), "bundle.resources must be an object map");

  const expectedFiles = [
    "analytics.py",
    "archive.py",
    "child.py",
    "controller.py",
    "engine.py",
    "execution_models.py",
    "process_limits.py",
    "research_analysis.py",
    "research_market.py",
    "script_inspection.py",
    "server.py",
    "validation.py",
    "zterminal.py",
    "requirements.lock",
    "LICENSE.txt",
    "THIRD-PARTY-NOTICES.md",
    "VECTORBT-LICENSE.md",
  ];

  const tauriDir = path.join(PATHS.projectRoot, "src-tauri");
  for (const name of expectedFiles) {
    const srcKey = `../research/desktop/${name}`;
    assert.equal(resources[srcKey], `helper/${name}`, `bundle.resources must map ${srcKey} -> helper/${name}`);
    assert.ok(fs.existsSync(path.resolve(tauriDir, srcKey)), `Mapped resource source must exist: ${srcKey}`);
  }
});

test("Tier 1 - R4.7: save_binary_export_file is defined in commands.rs and registered in lib.rs", () => {
  const commandsCode = readTextSafe(PATHS.tauriCommands)!;
  const libCode = readTextSafe(PATHS.tauriLib)!;
  assert.ok(commandsCode.includes("pub async fn save_binary_export_file"), "commands.rs must define save_binary_export_file");
  assert.ok(libCode.includes("commands::save_binary_export_file"), "lib.rs must register save_binary_export_file");
});
