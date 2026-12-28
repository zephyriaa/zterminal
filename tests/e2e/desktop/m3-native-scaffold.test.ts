import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PATHS,
  TAURI_IPC_CONTRACT,
  fileExists,
  readJsonSafe,
  readTextSafe,
} from "./helpers";

test("Worker M3 - System Tray: tray.rs implementation, menu structure, and event handling", () => {
  const trayFile = path.join(PATHS.projectRoot, "src-tauri/src/tray.rs");
  assert.ok(fs.existsSync(trayFile), "src-tauri/src/tray.rs must exist");

  const trayCode = fs.readFileSync(trayFile, "utf-8");

  // Verify function export
  assert.ok(trayCode.includes("pub fn create_tray"), "tray.rs must export create_tray function");

  // Verify menu items
  assert.ok(trayCode.includes('"Show / Focus ZTerminal"'), "Menu must contain 'Show / Focus ZTerminal'");
  assert.ok(trayCode.includes("MENU_MARKET_STATUS"), "Menu must define MENU_MARKET_STATUS");
  assert.ok(trayCode.includes("format_market_status"), "Menu must format live status via format_market_status");
  assert.ok(trayCode.includes("Market Feeds:"), "Menu status label must start with 'Market Feeds:'");
  assert.ok(trayCode.includes("PredefinedMenuItem::separator"), "Menu must contain a separator");
  assert.ok(trayCode.includes('"Quit"'), "Menu must contain 'Quit'");

  // Verify tray event handlers
  assert.ok(trayCode.includes("TrayIconEvent::Click"), "Tray must handle TrayIconEvent::Click for toggle");
  assert.ok(trayCode.includes("window.hide()"), "Tray click handler must toggle hide");
  assert.ok(trayCode.includes("window.show()"), "Tray click handler must toggle show");
  assert.ok(trayCode.includes("app.exit(0)"), "Tray menu must handle quit");
});

test("Worker M3 - System Tray: Cargo.toml enables tray-icon feature", () => {
  assert.ok(fileExists(PATHS.tauriCargo), "src-tauri/Cargo.toml must exist");
  const cargoContent = readTextSafe(PATHS.tauriCargo)!;

  assert.ok(
    cargoContent.includes('"tray-icon"') || cargoContent.includes("'tray-icon'"),
    "src-tauri/Cargo.toml must enable 'tray-icon' feature on tauri dependency"
  );
});

test("Worker M3 - IPC Commands: commands.rs implements full contract", () => {
  assert.ok(fileExists(PATHS.tauriCommands), "src-tauri/src/commands.rs must exist");
  const code = readTextSafe(PATHS.tauriCommands)!;

  // Window control commands
  assert.ok(code.includes("pub fn resize_window"), "commands.rs must export resize_window");
  assert.ok(code.includes("pub fn minimize_window"), "commands.rs must export minimize_window");
  assert.ok(code.includes("pub fn maximize_window"), "commands.rs must export maximize_window");
  assert.ok(code.includes("pub fn close_window"), "commands.rs must export close_window");

  // Dashboard and sync commands
  assert.ok(
    /pub\s+(?:async\s+)?fn\s+fetch_dashboard_data\b/.test(code),
    "commands.rs must export fetch_dashboard_data"
  );
  assert.ok(code.includes("pub fn trigger_sync"), "commands.rs must export trigger_sync");

  // Streaming market data command
  assert.ok(code.includes("pub fn stream_market_data"), "commands.rs must export stream_market_data");

  // Backward compatibility: existing workspace commands
  for (const legacyCmd of [
    "list_workspaces",
    "restore_workspace",
    "open_workspace",
    "create_workspace",
    "save_workspace",
    "import_history",
    "load_scene",
  ]) {
    assert.ok(
      new RegExp(`pub\\s+(?:async\\s+)?fn\\s+${legacyCmd}\\b`).test(code),
      `commands.rs must retain backward-compatible command ${legacyCmd}`
    );
  }
  assert.ok(
    code.includes("run_store_blocking") && code.includes("spawn_blocking"),
    "commands.rs must offload SQLite store work via spawn_blocking"
  );

  // Security: local window origin check preserved
  assert.ok(code.includes("fn local_window"), "commands.rs must retain local_window security check");
});

test("Worker M3 - IPC Data Models: Serde schema compatibility with TypeScript store", () => {
  const code = readTextSafe(PATHS.tauriCommands)!;

  // Verify models exist
  assert.ok(code.includes("pub enum SyncStatus"), "commands.rs must define SyncStatus enum");
  assert.ok(code.includes("pub struct WorkspaceEntity"), "commands.rs must define WorkspaceEntity struct");
  assert.ok(code.includes("pub struct StudyEntity"), "commands.rs must define StudyEntity struct");
  assert.ok(code.includes("pub struct DashboardData"), "commands.rs must define DashboardData struct");
  assert.ok(code.includes("pub struct SyncRegistry"), "commands.rs must define SyncRegistry struct");

  // Verify camelCase rename
  assert.ok(
    code.includes('#[serde(rename_all = "camelCase")]'),
    "commands.rs structs must specify camelCase rename for TypeScript alignment"
  );
});

test("Worker M3 - Runtime Wiring: lib.rs registers tray and all IPC commands", () => {
  assert.ok(fileExists(PATHS.tauriLib), "src-tauri/src/lib.rs must exist");
  const libCode = readTextSafe(PATHS.tauriLib)!;

  // Modules
  assert.ok(libCode.includes("mod tray;"), "lib.rs must include mod tray");
  assert.ok(libCode.includes("mod commands;"), "lib.rs must include mod commands");

  // Tray initialization
  assert.ok(libCode.includes("tray::create_tray"), "lib.rs must call tray::create_tray in setup");

  // Command handlers
  for (const cmd of [
    ...TAURI_IPC_CONTRACT,
    "list_workspaces",
    "restore_workspace",
    "open_workspace",
    "create_workspace",
    "save_workspace",
    "import_history",
    "load_scene",
  ]) {
    assert.ok(
      libCode.includes(`commands::${cmd}`),
      `lib.rs invoke_handler must register commands::${cmd}`
    );
  }
});

test("Worker M3 - Capabilities: main.json configures window controls permissions", () => {
  assert.ok(fileExists(PATHS.tauriCapabilities), "src-tauri/capabilities/main.json must exist");
  const cap = readJsonSafe(PATHS.tauriCapabilities);
  assert.ok(cap, "Capabilities must be valid JSON");

  assert.deepEqual(cap.windows, ["main", "workspace-*"], "Capabilities must be scoped strictly to ['main', 'workspace-*']");
  assert.ok(cap.platforms.includes("linux"), "Capabilities must include 'linux' platform");

  const expectedPermissions = [
    "core:default",
    "core:window:allow-minimize",
    "core:window:allow-maximize",
    "core:window:allow-close",
    "core:window:allow-set-size",
    "core:window:allow-set-focus",
  ];

  for (const perm of expectedPermissions) {
    assert.ok(
      cap.permissions.includes(perm),
      `capabilities/main.json must include permission '${perm}'`
    );
  }
});

test("Worker M3 - Asset Assets: Tray and application icons exist in src-tauri/icons/", () => {
  const trayIconPath = path.join(PATHS.projectRoot, "src-tauri/icons/tray.png");
  assert.ok(fs.existsSync(trayIconPath), "src-tauri/icons/tray.png must exist");

  const stat = fs.statSync(trayIconPath);
  assert.ok(stat.size > 0, "Tray icon file must have non-zero size");

  const icon32Path = path.join(PATHS.projectRoot, "src-tauri/icons/32x32.png");
  assert.ok(fs.existsSync(icon32Path), "src-tauri/icons/32x32.png must exist");
});

test("Frameless compact 28px desktop titlebar configuration and component contract", () => {
  const conf = readJsonSafe(path.join(PATHS.projectRoot, "src-tauri/tauri.conf.json"));
  const mainWin = conf.app.windows.find((w: { label: string }) => w.label === "main");
  assert.equal(mainWin?.decorations, false, "main window must disable chunky native OS decorations");
  assert.equal(mainWin?.title, "ZTerminal - Linux", "main window title must be ZTerminal - Linux");

  const desktopTemplate = fs.readFileSync(path.join(PATHS.projectRoot, "src-tauri/linux/zterminal.desktop.hbs"), "utf-8");
  assert.ok(desktopTemplate.includes("Name=ZTerminal - Linux"), "desktop entry must declare Name=ZTerminal - Linux");

  const cap = readJsonSafe(PATHS.tauriCapabilities);
  assert.ok(cap.permissions.includes("core:window:allow-start-dragging"), "must allow native window dragging");
  assert.ok(cap.permissions.includes("core:window:allow-start-resize-dragging"), "must allow native window resize dragging");

  const commandsRs = fs.readFileSync(path.join(PATHS.projectRoot, "src-tauri/src/commands.rs"), "utf-8");
  const decorationsMatches = commandsRs.match(/\.decorations\(false\)/g) ?? [];
  assert.ok(decorationsMatches.length >= 2, "open_workspace_window and focus_main_window must set .decorations(false)");

  const titlebarPath = path.join(PATHS.projectRoot, "src/components/desktop/desktop-titlebar.tsx");
  assert.ok(fs.existsSync(titlebarPath), "src/components/desktop/desktop-titlebar.tsx must exist");
  const titlebar = fs.readFileSync(titlebarPath, "utf-8");
  assert.ok(titlebar.includes("ZTerminal - Linux"), "desktop-titlebar.tsx must display ZTerminal - Linux");
  for (const snippet of [
    "minimizeDesktopWindow",
    "toggleMaximizeDesktopWindow",
    "closeDesktopWindow",
    "startDesktopWindowDragging",
    "startDesktopWindowResize",
  ]) {
    assert.ok(titlebar.includes(snippet), `desktop-titlebar.tsx must wire ${snippet}`);
  }
});

test("M3 - unified TradingView-style integrated desktop header", () => {
  const titlebar = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/desktop/desktop-titlebar.tsx"),
    "utf-8",
  );
  for (const symbol of [
    "export function DesktopWindowControls",
    "export function useDesktopIntegratedHeader",
    "export function handleDesktopHeaderMouseDown",
    "desktopIntegratedHeader",
    "RESIZE_HANDLES",
  ]) {
    assert.ok(titlebar.includes(symbol), `desktop-titlebar.tsx must include ${symbol}`);
  }
  assert.ok(
    titlebar.includes("!integrated"),
    "desktop-titlebar.tsx must hide standalone bar when an integrated header is mounted",
  );

  const shell = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/terminal/floating-workstation-shell.tsx"),
    "utf-8",
  );
  assert.ok(shell.includes("useDesktopIntegratedHeader"), "floating-workstation-shell.tsx must use useDesktopIntegratedHeader");
  assert.ok(shell.includes("handleDesktopHeaderMouseDown"), "floating-workstation-shell.tsx must wire handleDesktopHeaderMouseDown");
  assert.ok(shell.includes("data-tauri-drag-region"), "floating-workstation-shell.tsx must expose data-tauri-drag-region");
  const inertIdx = shell.indexOf("inert={readOnly}");
  const controlsIdx = shell.indexOf("<DesktopWindowControls");
  const headerCloseIdx = shell.indexOf("</header>");
  assert.ok(controlsIdx > 0 && controlsIdx < headerCloseIdx, "DesktopWindowControls must render inside <header>");
  const lastInertIdx = shell.lastIndexOf("inert={readOnly}", headerCloseIdx);
  assert.ok(
    lastInertIdx >= 0 && controlsIdx > lastInertIdx,
    "DesktopWindowControls must render after (outside) the inert={readOnly} right-actions container",
  );
  const rightActionsCloseIdx = shell.indexOf("</div>", lastInertIdx);
  assert.ok(
    inertIdx >= 0 && controlsIdx > rightActionsCloseIdx,
    "DesktopWindowControls must sit outside the inert={readOnly} <div>",
  );

  const dashboard = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/workspaces/dashboard.tsx"),
    "utf-8",
  );
  assert.ok(dashboard.includes("useDesktopIntegratedHeader"), "dashboard.tsx must use useDesktopIntegratedHeader");
  assert.ok(dashboard.includes("handleDesktopHeaderMouseDown"), "dashboard.tsx must wire handleDesktopHeaderMouseDown");
  assert.ok(
    dashboard.includes("<DesktopWindowControls") && dashboard.indexOf("<DesktopWindowControls") < dashboard.indexOf("</header>"),
    "dashboard.tsx must render DesktopWindowControls inside <header>",
  );

  const globals = fs.readFileSync(path.join(PATHS.projectRoot, "src/app/globals.css"), "utf-8");
  assert.ok(
    globals.includes('html[data-desktop-chrome="true"][data-desktop-integrated-header="true"]'),
    "globals.css must define integrated desktop header rules",
  );
  assert.ok(
    globals.includes("--zt-desktop-bar: 0px"),
    "globals.css must collapse --zt-desktop-bar to 0px when integrated",
  );
  assert.ok(
    globals.includes("height: 38px !important;"),
    "globals.css must size integrated .zt-reference-header to 38px",
  );
});

test("M3 - cohesive obsidian-violet visual polish across chart toolbar, chrome, motion, and dashboard", () => {
  const toolbar = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/terminal/chart-toolbar.tsx"),
    "utf-8",
  );
  for (const snippet of ["replay?: boolean", "onReplay?: () => void", "onRefresh?: () => void", "Rewind", "RefreshCw"]) {
    assert.ok(toolbar.includes(snippet), `chart-toolbar.tsx must include ${snippet}`);
  }
  assert.ok(!toolbar.includes("#161b22"), "chart-toolbar.tsx must not contain legacy #161b22 hover color");

  const chartWorkspace = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/terminal/reference-chart-workspace.tsx"),
    "utf-8",
  );
  assert.ok(chartWorkspace.includes("replay={replay}"), "reference-chart-workspace.tsx must wire replay={replay}");
  assert.ok(chartWorkspace.includes("onReplay="), "reference-chart-workspace.tsx must wire onReplay=");
  assert.ok(chartWorkspace.includes("onRefresh="), "reference-chart-workspace.tsx must wire onRefresh=");
  assert.ok(
    !chartWorkspace.includes('className="zt-chart-actions"'),
    "reference-chart-workspace.tsx must not render standalone zt-chart-actions row",
  );

  const terminalChart = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/terminal/terminal-chart.tsx"),
    "utf-8",
  );
  const provIdx = terminalChart.indexOf('aria-label="History provenance"');
  assert.ok(provIdx >= 0, "terminal-chart.tsx must keep aria-label=\"History provenance\"");
  const provSnippet = terminalChart.slice(Math.max(0, provIdx - 400), provIdx + 40);
  assert.ok(provSnippet.includes("truncate"), "history provenance badge must truncate by default");

  const motion = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/terminal/terminal-motion.css"),
    "utf-8",
  );
  assert.ok(
    motion.includes("cubic-bezier(0.23, 1, 0.32, 1)"),
    "terminal-motion.css must use strong ease-out curve",
  );
  assert.ok(motion.includes("scale(0.98)"), "terminal-motion.css must use scale(0.98) press/surface polish");

  const globals = fs.readFileSync(path.join(PATHS.projectRoot, "src/app/globals.css"), "utf-8");
  assert.ok(globals.includes("::-webkit-scrollbar"), "globals.css must define custom dark slim scrollbars");
  assert.ok(
    !globals.includes("body[data-terminal=\"true\"] :is(.zt-reference-terminal button,"),
    "globals.css must scope font-size override away from compact toolbar/header/drawing buttons",
  );
  const reportMetricMatches = globals.match(/\.zt-report-metrics\s*\{/g) ?? [];
  assert.equal(reportMetricMatches.length, 1, "globals.css must contain exactly one .zt-report-metrics block");

  const dashboardCss = fs.readFileSync(
    path.join(PATHS.projectRoot, "src/components/workspaces/dashboard.module.css"),
    "utf-8",
  );
  assert.ok(
    dashboardCss.includes("radial-gradient") && dashboardCss.includes("rgba(181, 162, 232"),
    "dashboard.module.css must use obsidian radial ambient glow and violet card hover elevation",
  );
});
