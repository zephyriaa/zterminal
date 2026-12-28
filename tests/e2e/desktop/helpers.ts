import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export const PATHS = {
  projectRoot: PROJECT_ROOT,
  originalRequest: path.join(PROJECT_ROOT, ".agents/teamwork/ORIGINAL_REQUEST.md"),
  projectDoc: path.join(PROJECT_ROOT, ".agents/teamwork/PROJECT.md"),
  networkSchemasDoc: path.join(PROJECT_ROOT, "docs/desktop/NETWORK_SCHEMAS.md"),
  architectureMappingDoc: path.join(PROJECT_ROOT, "docs/desktop/ARCHITECTURE_STATE_MAPPING.md"),
  setupUbuntuScript: path.join(PROJECT_ROOT, "scripts/setup-ubuntu.sh"),
  packageJson: path.join(PROJECT_ROOT, "package.json"),
  tauriConf: path.join(PROJECT_ROOT, "src-tauri/tauri.conf.json"),
  tauriCargo: path.join(PROJECT_ROOT, "src-tauri/Cargo.toml"),
  tauriCommands: path.join(PROJECT_ROOT, "src-tauri/src/commands.rs"),
  tauriLib: path.join(PROJECT_ROOT, "src-tauri/src/lib.rs"),
  tauriCapabilities: path.join(PROJECT_ROOT, "src-tauri/capabilities/main.json"),
  rootCargo: path.join(PROJECT_ROOT, "Cargo.toml"),
  apiDir: path.join(PROJECT_ROOT, "src/app/api"),
  storesDir: path.join(PROJECT_ROOT, "src/stores"),
  drawingsPrimitive: path.join(PROJECT_ROOT, "src/lib/chart/drawings/primitive.ts"),
  indicatorsEvaluator: path.join(PROJECT_ROOT, "src/lib/chart/indicators/evaluators.ts"),
  panelLayout: path.join(PROJECT_ROOT, "src/lib/panel-layout.ts"),
  editLock: path.join(PROJECT_ROOT, "src/lib/workspaces/edit-lock.ts"),
  nativeAuth: path.join(PROJECT_ROOT, "src/lib/native-auth.ts"),
};

export function readTextSafe(filePath: string): string | null {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf-8");
    }
  } catch {
    // Ignore read errors
  }
  return null;
}

export function readJsonSafe<T = any>(filePath: string): T | null {
  const content = readTextSafe(filePath);
  if (!content) return null;
  try {
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export function fileExists(filePath: string): boolean {
  return fs.existsSync(filePath);
}

export interface ExpectedRoute {
  path: string;
  methods: string[];
  description: string;
  authRequired?: boolean;
}

export const AUTHORITATIVE_REST_ROUTES: ExpectedRoute[] = [
  { path: "/api/bars", methods: ["GET"], description: "Historical OHLCV candle query" },
  { path: "/api/contracts", methods: ["GET"], description: "Dynamic contract catalog" },
  { path: "/api/market-data/health", methods: ["GET"], description: "Upstream gateway health & readiness" },
  { path: "/api/markets", methods: ["GET"], description: "24hr ticker snapshot" },
  { path: "/api/providers", methods: ["GET"], description: "Static capability disclosure" },
  { path: "/api/auth/config", methods: ["GET"], description: "Public identity configuration status" },
  { path: "/api/auth/[...nextauth]", methods: ["GET", "POST"], description: "NextAuth session handlers" },
  { path: "/api/native/auth", methods: ["GET"], description: "Desktop native auth probe" },
  { path: "/api/native/auth/authorize", methods: ["GET", "POST"], description: "OAuth 2.0 PKCE consent" },
  { path: "/api/native/auth/token", methods: ["POST"], description: "PKCE token exchange" },
  { path: "/api/native/auth/session", methods: ["GET"], description: "Bearer token session validation" },
  { path: "/api/native/auth/devices", methods: ["GET", "POST"], description: "Device management view" },
  { path: "/api/native/auth/revoke", methods: ["POST"], description: "Desktop device session revocation" },
  { path: "/api/connectors/rithmic", methods: ["POST"], description: "Rithmic connection credentials probe" },
  { path: "/api/economic-calendar", methods: ["GET"], description: "Aggregated macroeconomic events" },
  { path: "/api/cloud/workspaces", methods: ["GET", "POST", "DELETE"], description: "Cloud workspace CRUD with revision lock" },
  { path: "/api/user/profile", methods: ["GET", "PATCH"], description: "User identity and avatar" },
  { path: "/api/releases/helper", methods: ["GET"], description: "Windows helper release metadata" },
  { path: "/api/releases/linux", methods: ["GET"], description: "Linux desktop preview release metadata" },
  { path: "/api/releases/windows", methods: ["GET"], description: "Windows desktop release metadata" },
  { path: "/api/research/[...path]", methods: ["POST"], description: "Python research proxy" },
  { path: "/api/research-data", methods: ["GET"], description: "Historical dataset downloader" },
  { path: "/api/research-instrument", methods: ["GET"], description: "Exchange trading specifications" },
  { path: "/api/backtest", methods: ["POST"], description: "Legacy backtester tombstone (410 Gone)" },
  { path: "/api/strategy", methods: ["POST"], description: "Legacy compiler tombstone (410 Gone)" },
];

export const AUTHORITATIVE_WEBSOCKET_PROVIDERS = [
  { name: "Socket.IO Gateway", path: "/socket.io", port: 3003, channels: ["trade", "quote", "depth", "derivatives", "liquidation", "health"] },
  { name: "Binance Futures", endpoint: "wss://fstream.binance.com", pingIntervalSec: 5, watchdogTimeoutSec: 30 },
  { name: "Gate.io Futures", endpoint: "wss://fx-ws.gateio.ws/v4/ws/usdt", pingIntervalSec: 5, watchdogTimeoutSec: 30, customHeader: "X-Gate-Size-Decimal: 1" },
  { name: "Bybit Linear", endpoint: "wss://stream.bybit.com/v5/public/linear", pingIntervalSec: 20, watchdogTimeoutSec: 45 },
  { name: "OKX Public", endpoint: "wss://ws.okx.com/ws/v5/public", pingIntervalSec: 20, watchdogTimeoutSec: 30 },
  { name: "Coinbase Adv", endpoint: "wss://advanced-trade-ws.coinbase.com", watchdogTimeoutSec: 20 },
];

export const AUTHORITATIVE_ZUSTAND_STORES: Record<string, string> = {
  useWorkspace: "workspace.ts",
  useChartDocuments: "chart-documents.ts",
  useCustomization: "customization.ts",
  useTerminalAppearance: "terminal-appearance.ts",
  useStudies: "studies.ts",
  useMultiChart: "multi-chart.ts",
  useResearch: "research.ts",
  useStrategy: "strategy.ts",
  useInstitutionalProtocol: "institutional-protocol.ts",
  usePanels: "panels.ts",
  useLayout: "layout.ts",
  useDesktopSyncStore: "desktop-sync.ts",
};

export const AUTHORITATIVE_DRAWING_TOOLS = [
  "trend-line",
  "ray",
  "extended-line",
  "horizontal-line",
  "horizontal-ray",
  "vertical-line",
  "rectangle",
  "arrow",
  "text",
  "price-label",
  "ruler",
  "price-range",
  "date-range",
  "fibonacci-retracement",
  "fibonacci-extension",
  "cross-line",
  "parallel-channel",
  "ellipse",
  "polyline",
  "callout",
  "long-position",
  "short-position",
];

export const UBUNTU_REQUIRED_PACKAGES = [
  "libwebkit2gtk-4.1-dev",
  "build-essential",
  "curl",
  "libssl-dev",
  "pkg-config",
  "libayatana-appindicator3-dev",
  "librsvg2-dev",
];

export const TAURI_IPC_CONTRACT = [
  "resize_window",
  "fetch_dashboard_data",
  "trigger_sync",
  "stream_market_data",
  "minimize_window",
  "maximize_window",
  "close_window",
];
