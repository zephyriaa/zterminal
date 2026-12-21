# ZTerminal Architecture & State Mapping: Desktop Migration Guide

**Document Version**: 1.0.0  
**Target Platform**: Linux Desktop (Ubuntu 22.04 / 24.04 LTS via Tauri v2, Rust & WebKitGTK 4.1)  
**Upstream Web Architecture**: Next.js 16.4.2, React 19.0.0, Dockview 8.3.1, Lightweight Charts 5.2.1, Zustand 5.0.6  
**Classification**: Production Architecture & Engineering Specification

---

## 1. Executive Summary & Desktop Port Scope

This document provides the authoritative architectural deconstruction and state machine mapping of the ZTerminal quantitative trading workstation. ZTerminal is designed as a hybrid financial analytics runtime combining real-time market data streaming, multi-pane chart visualization, quantitative research backtesting, institutional rule governance, and highly customizable glassmorphic desktop styling.

For the native Linux desktop migration targeting Ubuntu (.deb / AppImage) via Tauri v2, this specification maps:
1. The **frontend architecture**, component hierarchy, and Dockview docking layout lifecycle.
2. The complete **inventory of all 12 Zustand state stores**, detail their data structures, mutation actions, versioned migration policies, and cross-tab/cross-window hydration flows.
3. The **single-tab exclusive edit lock protocol** operating across `navigator.locks` and `BroadcastChannel`.
4. The **Lightweight Charts Canvas 2D rendering pipeline**, dynamic series swapping, and custom HTML5 canvas primitives (including all 22 drawing tools, BigTrades cluster bubbles, and Volume Profile histograms).
5. The **indicator computation engine**, documenting both mathematical rolling evaluators in TypeScript and WebAssembly/Python daemon execution.
6. The comprehensive **persistence inventory** spanning localStorage, IndexedDB, Web Locks, and BroadcastChannels.
7. The **design tokens, dimensions, glassmorphic shaders, motion curves, and 4 appearance presets**.
8. Critical **Linux desktop portability considerations** under WebKitGTK 4.1, Cairo/Mesa/EGL rendering, Wayland/DMABuf driver workarounds, and cross-webview IPC synchronization.

---

## 2. Frontend Architecture & Component Hierarchy

### 2.1 Next.js 16 & React 19 Client Architecture

ZTerminal utilizes Next.js 16 (`16.4.2`) running on React 19 (`^19.0.0`) in a client-heavy Single Page Application (SPA) configuration. In the web deployment, Next.js server components are leveraged for landing and authentication routes, while the trading workstation routes (`/workspaces`, `/workspaces/[id]`, `/research`) execute strictly client-side (`"use client"`) to achieve zero-latency interactive trading performance.

In the Tauri desktop runtime:
- The static export output (`out/workstation`) is served locally via Tauri's custom asset protocol (`tauri://localhost` or `http://tauri.localhost` / `http://127.0.0.1:1420` in development).
- Server-side Next.js route handlers (`src/app/api/*`) are bridged or replaced by high-throughput native Rust Tauri commands (`src-tauri/src/commands.rs`) and native Tokio WebSocket clients.

### 2.2 Dockview Docking Subsystem (`dockview-react`)

The core workstation layout relies on `dockview-react` (`^8.3.1`) and `dockview-core` (`^8.3.1`), providing a docking grid layout system modeled after professional IDEs (VS Code) and financial terminals:
- **Container Structure**: `WorkspaceDock` (`src/components/terminal/docking/workspace-dock.tsx`) mounts `<DockviewReact components={components} onReady={onReady} />`.
- **CSS Theme**: Wrapped in `.dockview-theme-dark` with CSS variable overrides for dark terminal transparency (`--dv-background-color: transparent`, `--dv-group-view-background-color: var(--zt-panel-bg)`, `--dv-tabs-and-actions-container-height: 34px`).
- **Dynamic Tab Mounting**: Each dock panel is wrapped in a dynamic visibility container (`opened && <Panel />`) where panels lazy-load on their initial visibility trigger to eliminate hidden DOM memory overhead.
- **Dock Serialization & Validation**: Layout state is serialized via `api.toJSON()` into `SerializedDockview` JSON structures, validated against `validateSavedLayout()`, and persisted to storage under key `zt_workspace_layout_v2`.

### 2.3 Panel Definitions & Registration Matrix

Panel definitions are centralized in `src/lib/workspace-dock-layout.ts`:

```typescript
export const PANEL_DEFINITIONS = {
  chart: { component: "chart", title: "Primary Chart" },
  orderbook: { component: "orderbook", title: "Order Book / Context" },
  gex: { component: "gex", title: "Deribit GEX Surface" },
  research: { component: "research", title: "Research Report" },
  strategy: { component: "strategy", title: "Python Strategy" },
  indicators: { component: "indicators", title: "Indicators" },
  calendar: { component: "calendar", title: "Economic Calendar" },
  settings: { component: "settings", title: "Terminal Preferences" },
  "chart-settings": { component: "chart-settings", title: "Chart Settings" },
} as const;
```

#### Panel Component Mapping

| Panel ID | Display Title | React Implementation File | Functional Responsibility |
|---|---|---|---|
| `chart` | Primary Chart | `src/components/terminal/reference-chart-workspace.tsx` | Hosts Lightweight Charts canvas, drawing toolbar, timeframe selector, replay controls, and trade execution markers. |
| `orderbook` | Order Book / Context | `src/components/terminal/docking/orderbook-panel.tsx` | Level-2 order book depth ladder, live aggregated bid/ask volume, spread calculation, and microstructure imbalance. |
| `gex` | Deribit GEX Surface | `src/components/terminal/docking/gex-surface-panel.tsx` | Gamma exposure (GEX) profile, delta surface distribution, options expiry breakdown across strikes. |
| `research` | Research Report | `src/components/terminal/research-report.tsx` | Strategy backtesting analytics report: equity curves, monthly heatmaps, drawdowns, Monte Carlo simulations, execution diagnostics. |
| `strategy` | Python Strategy | `src/components/terminal/research-workbench.tsx` | Embedded Monaco code editor for quantitative Python strategies and custom `@indicator` scripts with local compile validation. |
| `indicators` | Indicators | `src/components/terminal/docking/chart-tools.tsx` (`DockIndicators`) | Study browser to search, add, duplicate, favorite, and configure active technical studies. |
| `calendar` | Economic Calendar | `src/components/terminal/economic-calendar/economic-calendar-table.tsx` | Macroeconomic announcement schedule with volatility impact rankings, country flags, consensus vs. actual metrics. |
| `settings` | Terminal Preferences | `src/components/terminal/terminal-preferences.tsx` | Global terminal configuration: font size, hotkey rebinding, appearance preset selection, density, and configuration import/export. |
| `chart-settings` | Chart Settings | `src/components/terminal/docking/chart-tools.tsx` (`DockChartSettings`) | Fine-grained chart styling: candle wick/border colors, price scales, grid lines, watermarks, and volume pane height. |

### 2.4 Workspace Shell & Layout Lifecycle

The workspace layout is constructed using declarative starters (`WorkspaceStarter = "chart" | "research" | "orderflow"`):
1. **Default Multi-Panel Layout**:
   - `api.addPanel("chart", ...)` (Primary Chart, width 70%).
   - `api.addPanel("orderbook", ...)` placed to the right of `chart` (height 50%).
   - `api.addPanel("research", ...)` placed below `orderbook`.
   - `api.addPanel("strategy", ...)` placed within `research` (tabbed together, `inactive: true`).
2. **Chart-First Starter**:
   - Primary `chart` panel expanded to occupy 100% of the viewport.
3. **Research Starter**:
   - Split layout: `chart` on left (45% width), `strategy` code editor on right (55% width).
4. **Orderflow Starter**:
   - `chart` (70% width) and `orderbook` (30% width) side-by-side.

#### Layout Persistence Lifecycle
1. `initializeWorkspace(api, storage, starter)`: Reads saved layout from storage. If corrupted, calls `discardWorkspaceLayout()` and resets to `buildDefaultLayout()`.
2. `persistWorkspace(api, storage, delay = 250)`: Listens to `api.onDidLayoutChange()`, debounces writes by 250ms, and flushes synchronously on window `pagehide`.
3. Responsive collapse: On screens <= 900px, maximizes the active group; on viewport expansion, restores the docked layout grid via `api.exitMaximizedGroup()`.

### 2.5 Component Tree Topology

```text
WorkspaceClient (src/components/workspaces/workspace-client.tsx)
 │
 ├── [Web Locks / BroadcastChannel Concurrency Guard]
 ├── WorkspaceSessionContext.Provider (runtime.dock)
 │    │
 │    └── FloatingWorkstationShell (src/components/terminal/floating-workstation-shell.tsx)
 │         │
 │         ├── Top Navigation Header
 │         │    ├── InstrumentPicker (symbol search, exchange switcher, provider icons)
 │         │    ├── WorkspaceMenu (dropdown: duplicate, cloud save, sync status)
 │         │    ├── AddPanelDropdown (PANEL_DEFINITIONS menu)
 │         │    ├── EconomicCalendarTrigger, PythonStrategyTrigger, SettingsTrigger
 │         │    └── WorkspaceAccount (cloud authentication state, avatar)
 │         │
 │         ├── Body Area
 │         │    ├── ResearchSidebar (collapsible 48px left rail with tool shortcuts)
 │         │    └── WorkspaceDock (src/components/terminal/docking/workspace-dock.tsx)
 │         │         │
 │         │         └── DockviewReact (.dockview-theme-dark)
 │         │              ├── Panel: "chart" -> ReferenceChartWorkspace -> TerminalChart
 │         │              ├── Panel: "orderbook" -> OrderbookPanel
 │         │              ├── Panel: "gex" -> GexSurfacePanel
 │         │              ├── Panel: "research" -> ResearchReport
 │         │              ├── Panel: "strategy" -> ResearchWorkbench (Monaco)
 │         │              ├── Panel: "indicators" -> DockIndicators
 │         │              ├── Panel: "calendar" -> EconomicCalendarTable
 │         │              ├── Panel: "settings" -> TerminalPreferences
 │         │              └── Panel: "chart-settings" -> DockChartSettings
 │         │
 │         └── Global Terminal Bridges & Overlays
 │              ├── TerminalAppearanceBridge (injects CSS variables into :root)
 │              ├── CloudSyncBridge (coordinates background cloud delta saves)
 │              ├── CommandPalette (Mod+K searchable command modal)
 │              └── TerminalShortcuts (global hotkey listener)
```

---

## 3. UI State Machines & State Stores (Zustand Inventory)

ZTerminal maintains 12 coordinated Zustand (`zustand: ^5.0.6`) stores. Each store is isolated, typed, and enforces explicit mutation interfaces.

### 3.1 Architectural Overview & Partialize Pattern

To balance instant memory access with bounded persistent storage:
- Stores employ the `persist` middleware with custom `partialize` selectors.
- Transient runtime state (such as WebSocket connectivity status, active modal dialogs, and undo/redo stacks) is pruned from serialization.
- Legacy migration handlers (`migrate`) sanitize schema upgrades and provide backward compatibility with previous client revisions.

---

### 3.2 Store 1: `useWorkspace` (Workspace Lifecycle & Feeds)
- **Source**: `src/stores/workspace.ts`
- **Storage Target**: `localStorage` (via `legacyWorkspaceStorage`)
- **Key**: `zterminal-workspace`
- **Schema Version**: `6`

#### State Attributes
- `activeWorkspaceId: string`: Current workspace identifier (default: `"local-default"`).
- `activeView: ViewId`: Active view tab (`"chart" | "strategy" | "backtester" | "research" | "markets" | "calendar" | ...`).
- `symbol: string`: Active trading pair (default: `"BTCUSDT"`).
- `timeframe: string`: Bar resolution (`"1m"`, `"5m"`, `"15m"`, `"30m"`, `"1h"`, `"4h"`, `"1d"`).
- `timezone: ChartTimezone`: Timezone alignment (`"America/New_York" | "UTC" | "Europe/London" | "Asia/Tokyo" | "Asia/Dubai" | "local"`).
- `marketProvider: MarketProvider`: Selected exchange data venue (`"gateio" | "binance" | "bybit" | "okx" | "coinbase" | "mock"`).
- `aggregated: boolean`: When true, consolidates order flow across all 4 supported perpetual venues.
- `sidebarCollapsed: boolean`: Navigation sidebar state.
- `commandOpen: boolean`: Command palette visibility.
- `connection: { state, provider, environment, dataStatus }`: Live feed connectivity state machine (`"connected" | "connecting" | "reconnecting" | "stale" | "disconnected" | "degraded" | "unavailable"`).
- `workspaces: SavedWorkspace[]`: List of locally cached workspaces with snapshot metadata.
- `cloudWorkspaces: SavedWorkspace[]`: List of cloud-synced workspaces.
- `cloudAuthenticated: boolean`: Cloud sync session status.
- `lastBacktestId: string | null`: Last executed research backtest reference.

#### Key Actions & State Transitions
- `setMarketProvider(provider)`: Updates active exchange venue; immediately transitions connection state to `"connecting"` and dispatches provider re-subscription.
- `saveWorkspace(name)`: In workspace routes, dispatches `zterminal:duplicate-workspace`; in standalone routes, snapshots current chart documents, generates UUID, and commits to local array and cloud sync API (`POST /api/cloud/workspaces`).
- `loadWorkspace(id)`: In workspace routes, navigates to `/workspaces/[id]`; otherwise, restores chart documents into `useChartDocuments` and updates symbol, timeframe, and timezone.
- `migratePersistedWorkspace(value)`: Sanitizes input, validates timeframe against whitelist, normalizes legacy view identifiers (`"orderflow"` / `"gex"` mapped to `"chart"`), and ensures fallback to default symbol `"BTCUSDT"`.

---

### 3.3 Store 2: `useChartDocuments` (Chart Documents & Drawings)
- **Source**: `src/stores/chart-documents.ts`
- **Storage Target**: `localStorage` (via `legacyWorkspaceStorage`)
- **Key**: `zterminal.chart-documents`
- **Schema Version**: `5`

#### State Attributes
- `documents: Record<string, ChartDocument>`: Dictionary of chart documents indexed by composite key `${workspaceId}:${chartId}:${instrument}`.
- `workspaceOwners: Record<string, string>`: Maps workspace IDs to authenticated owner IDs for isolation.
- `drawingHistory: Record<string, { past: DrawingObject[][]; future: DrawingObject[][] }>`: Per-chart undo/redo history stacks, bounded to 100 snapshots.

#### Key Actions & State Transitions
- `createDrawing(id, type, anchors, style)`: Validates anchor counts, generates UUID, sanitizes coordinates, appends drawing, updates `zOrder`, and pushes previous state to `past` stack.
- `updateDrawing(id, drawingId, patch)`: Mutates drawing properties while respecting lock state (`drawing.locked`); records history state.
- `deleteDrawing(id, drawingId)`: Removes unlocked drawing; pushes history state.
- `duplicateDrawing(id, drawingId)`: Clones drawing and executes `pasteDrawing`.
- `pasteDrawing(id, source)`: Offsets time anchors based on active timeframe (`1m` -> +60s, `5m` -> +300s, `1h` -> +3600s, `1d` -> +86400s), resets locked status, increments `zOrder`, and appends.
- `undoDrawings(id)` / `redoDrawings(id)`: Pops from `past`/`future` stacks and applies document state.
- `setVolumePane(id, patch)`: Adjusts volume pane visibility and clamps pane height ratio between `0.12` and `0.45`.
- `purgeCloudDocuments(ownerId)`: Clears cached documents not belonging to the currently authenticated user.

---

### 3.4 Store 3: `useCustomization` (Preferences & Presets)
- **Source**: `src/stores/customization.ts`
- **Storage Target**: `localStorage`
- **Key**: `zterminal.customization.v1`
- **Schema Version**: `1`

#### State Attributes
- `preferences: Customization`:
  - `fontSize: number`: Base font size clamped between 11px and 18px (default: 12px).
  - `reduceMotion: boolean`: Accessibility motion suppression flag.
  - `bindings: Record<string, string>`: Keybinding mappings for command palette, sidebar, preferences, and panels.
  - `appearancePresets: { name, appearance }[]`: User-defined appearance presets (max 30).
  - `chartStyles: { name, settings }[]`: User-defined chart style templates (max 30).
  - `chartDefaults: Partial<ChartSettingsV2> | null`: System default chart style overrides.
  - `indicatorTemplates: { name, indicators }[]`: Indicator template presets (max 30).
  - `layoutTemplates: { name, layout, multiLayout }[]`: Dockview layout presets (max 30).
- `section: PreferenceSection`: Active preferences tab (`"Appearance" | "Charts" | "Layout" | "Keyboard" | "Import / Export"`).
- `hydrated: boolean`: Client rehydration readiness.
- `storageError: boolean`: Storage write error status.

#### Key Actions & State Transitions
- `update(patch)`: Validates mutations through Zod schema `customizationSchema`, checks keybinding conflict rules (disallowing browser-reserved combinations like `Mod+W`, `Mod+N`, `Mod+R`), and persists.

---

### 3.5 Store 4: `useTerminalAppearance` (Theme Presets & Materials)
- **Source**: `src/stores/terminal-appearance.ts` & `src/lib/terminal-appearance.ts`
- **Storage Target**: `localStorage`
- **Key**: `zterminal:appearance:v2` (Legacy fallback: `zterminal:appearance`)
- **Schema Version**: `2`

#### State Attributes
- `appearance: TerminalAppearance`:
  - `preset: string`: Theme preset name (`"Violet" | "Graphite" | "Midnight" | "Sandstone" | "Custom"`).
  - `material: "violet" | "blue"`: CSS shader glass material type.
  - `appBackground: string`: Hex color code for root terminal background.
  - `panelBackground: string`: Hex color code for dockview panels.
  - `chartBackground: string`: Hex color code for chart canvas background.
  - `accent: string`: Hex color code for brand highlight and focus rings.
  - `upColor: string`: Hex color code for bullish market candles/indicators.
  - `downColor: string`: Hex color code for bearish market candles/indicators.
  - `gridOpacity: number`: Chart grid intensity (0 to 18).
  - `density: "compact" | "comfortable"`: UI spacing density.

#### Key Actions & State Transitions
- `update(next)`: Normalizes hex color values (`/^#[0-9a-f]{6}$/i`), clamps grid opacity (0-18), defaults preset to `"Custom"` if colors diverge from standard presets, and triggers CSS variable updates via `TerminalAppearanceBridge`.
- `hydrateTerminalAppearance()`: Asynchronous hydration migrating legacy `zterminal:appearance` keys to `zterminal:appearance:v2`.

---

### 3.6 Store 5: `useStudies` (Configured Indicator Studies)
- **Source**: `src/stores/studies.ts`
- **Storage Target**: `localStorage` (via `legacyWorkspaceStorage`)
- **Key**: `zterminal.studies`
- **Schema Version**: `2`

#### State Attributes
- `instances: IndicatorInstance[]`: Array of active indicators, capped at 50 instances. Defaults to `vwap`, `ema20`, and `volume`.
- `favorites: string[]`: Array of favorited study definition IDs.
- `recent: string[]`: Array of recently activated indicator IDs, capped at 10 items.

#### Key Actions & State Transitions
- `add(id)`: Appends study instance. If adding `"volume"` or `"profile"` and instance already exists, re-enables existing instance instead of creating duplicates.
- `addExternal(study)`: Ingests externally compiled Python indicators (`artifactId`), validating parameter schemas and output series.
- `update(study)`: Validates study parameters via `validateStudy()` and updates instance in place.
- `duplicate(id)`: Clones existing study with UUID and appended name `"copy"`.
- `reset(id)`: Reverts indicator parameters and color styles to library defaults.

---

### 3.7 Store 6: `useMultiChart` (Multi-Pane Grid Coordination)
- **Source**: `src/stores/multi-chart.ts`
- **Storage Target**: `localStorage` (via `legacyWorkspaceStorage`)
- **Key**: `zterminal.multi-chart.v1`
- **Schema Version**: `1`

#### State Attributes
- `layout: MultiChartLayout`: Grid layout mode (`"1"` single, `"2h"` split horizontal, `"2v"` split vertical, `"3"` triple pane, `"4"` quad grid).
- `activePaneIndex: number`: Currently focused chart pane index (0 to 3).
- `syncCrosshairs: boolean`: When true, synchronizes crosshair cursor coordinates across all visible chart panes.
- `syncSymbol: boolean`: When true, propagating a symbol change in one pane updates all panes simultaneously.
- `panes: ChartPaneConfig[]`: Array of 4 pane configurations (`{ id, symbol, timeframe, chartType }`).

#### Key Actions & State Transitions
- `setLayout(layout)`: Updates layout grid; adjusts `activePaneIndex` if current active pane exceeds new grid capacity.
- `setPaneSymbol(index, symbol)`: If `syncSymbol` is active, updates all panes; otherwise updates only targeted pane.
- `toggleSyncCrosshairs()` / `toggleSyncSymbol()`: Toggles boolean flags.

---

### 3.8 Store 7: `useResearch` (Quantitative Drafts & Execution)
- **Source**: `src/stores/research.ts`
- **Storage Target**: `IndexedDB` (`zterminal-research-drafts`, store `"drafts"`) via `draftStorage`
- **Key**: `research-drafts-v1`
- **Schema Version**: `1`

#### State Attributes
- `drafts: Record<string, ScriptRecord>`: Python strategy and indicator source code drafts with revision numbers and update timestamps.
- `activeId: string`: ID of currently selected script draft.
- `config: ResearchConfig`: Backtesting configuration (initial capital, fees, slippage, warmup bars, exchange profile).
- `params: Record<string, number | string | boolean>`: Dynamic strategy parameters.
- `job: ResearchJob | null`: Active backtest or analysis job (`stage: "preparing" | "loading_data" | "running" | "complete" | "failed" | "cancelled"`).
- `diagnostic: Diagnostic | null`: Python compiler/runtime syntax errors with line numbers.
- `result: ResearchResult | null`: Backtest performance result (trades, metrics, equity curve).
- `indicatorResults: Record<string, IndicatorEvaluationResult>`: Evaluated Python indicator series data.
- `archived: { id, name, created }[]`: Historical backtest runs.
- `connection: Connection`: Helper daemon connection status (`"connected" | "checking" | "unavailable" | ...`).

#### Key Actions & State Transitions
- `run()`: Validates dataset, inspects script parameters, requests historical bar data, and dispatches job to Helper daemon or WebAssembly worker.
- `cancel()`: Aborts in-flight execution, cancels remote job via `helper.cancel(job.id)`, and marks state as `"cancelled"`.
- `rerunIndicator(artifactId, params)`: Updates parameters for Python indicator and triggers calculation pass.

---

### 3.9 Store 8: `useStrategy` (Python Strategy Developer)
- **Source**: `src/stores/strategy.ts`
- **Storage Target**: `localStorage`
- **Key**: `zterminal-python-research`
- **Schema Version**: `1`

#### State Attributes
- `source: string`: Active Python strategy source code. Defaults to `DEFAULT_STRATEGY` (`@strategy(name="EMA cross")`).
- `lastCompile: ResearchValidation`: Compilation and AST validation status (`"VALID" | "INVALID" | "UNSUPPORTED"`).
- `params: Record<string, number | string | boolean>`: Input arguments for `@strategy`.
- `lastResult: ArchivedResearchResult | null`: Historical display metrics (net profit, win rate, profit factor, Sharpe, drawdown).
- `config`: Strategy backtest execution parameters (`symbol`, `timeframe`, `days`, `initialCapital`, `commissionPerContract`, `slippageTicks`, `spreadTicks`, `positionSize`).

#### Key Actions & State Transitions
- `setSource(source)`: Updates editor code and invalidates `lastCompile` if modified.
- `setParam(key, value)` / `setParams(params)`: Updates strategy parameters.
- `setConfig(config)`: Patches trading simulation assumptions.

---

### 3.10 Store 9: `useInstitutionalProtocol` (Research Governance)
- **Source**: `src/stores/institutional-protocol.ts`
- **Storage Target**: `localStorage`
- **Key**: `zterminal-institutional-protocol-v1`
- **Schema Version**: `1`

#### State Attributes
- `projects: ProtocolProject[]`: Institutional cited rule specification projects.
- `activeProjectId: string | null`: Selected project ID.

#### Protocol Governance Stages
The store transitions projects across 6 strict governance states:
1. `NEEDS_SOURCE`: Missing verified academic paper or institutional citation.
2. `NEEDS_RULE_CLARIFICATION`: Entry/exit/sizing rules contain ambiguities or scope violations.
3. `READY_FOR_DATA_REVIEW`: Rules verified; awaiting market data quality assessment.
4. `READY_FOR_GENERATION`: Data approved; ready to generate verifiable Python strategy code.
5. `BASELINE_REVIEWED`: Unaltered strategy baseline executed and locked.
6. `INCREMENTAL_RESEARCH`: Controlled single-variable parameter optimization permitted.

#### Key Actions & State Transitions
- `createProject(input)`: Generates project, computes cryptographic hash of rule specifications (`stableHash`), and transitions stage.
- `stageVariableChange(projectId, change)`: Validates that exactly one variable is modified (`validateSingleVariableChange`); rejects changes if baseline run is missing.
- `completeIncrementalRun(projectId, run)`: Commits incremental run record and logs decision audit ledger.

---

### 3.11 Store 10: `usePanels` (Managed Windowing & Bounds)
- **Source**: `src/stores/panels.ts`
- **Storage Target**: `localStorage`
- **Key**: `zterminal.panels`
- **Schema Version**: `1`

#### State Attributes
- `panels: Record<string, PanelRecord>`: Window bounds, placements (`"center" | "left" | "right" | "bottom" | "floating"`), statuses (`"open" | "minimized" | "closed"`), maximized state, and z-index ordering.
- `viewport: { width: number, height: number }`: Viewport bounds (default: 1280x720).
- `left: number`, `right: number`, `bottom: number`: Dock panel dimensions (defaults: 280px, 420px, 300px).

#### Key Actions & State Transitions
- `register(id, title, bounds)`: Registers floating panel with default placement.
- `focus(id)`: Increments order to bring panel to the front of the floating z-stack.
- `place(id, placement)`: Relocates panel to docking slot or floating state.
- `resizeDock(placement, size)`: Enforces minimum sizes (left >= 240px, right >= 280px, bottom >= 180px).

---

### 3.12 Store 11: `useLayout` (Dock Tab Sizing & System Logs)
- **Source**: `src/stores/layout.ts`
- **Storage Target**: `localStorage`
- **Key**: `zterminal-layout-v1`
- **Schema Version**: `1`

#### State Attributes
- `leftPanelOpen: boolean`, `bottomPanelOpen: boolean`, `rightPanelOpen: boolean`: Panel visibility toggles.
- `leftTab: LeftTabId`: Active left tab (`"watchlist" | "indicators" | "files"`).
- `bottomTab: BottomTabId`: Active bottom tab (`"editor" | "backtest" | "logs"`).
- `rightTab: RightTabId`: Active right tab (`"context" | "risk" | "settings"`).
- `leftSize: number`, `rightSize: number`, `bottomSize: number`: Relative sizing percentages (defaults: 20%, 22%, 36%).
- `appearance: TerminalAppearance`: Appearance settings for legacy shell.
- `logs: { id, timestamp, level, message }[]`: Circular diagnostic log buffer (capped at 100 entries).

#### Key Actions & State Transitions
- `addLog(level, message)`: Appends system message to rolling log buffer.
- `resetLayout()`: Restores factory tab selections and panel proportions.

---

### 3.13 Store 12: `useDesktopSyncStore` (Tauri Native IPC Bridge)
- **Source**: `src/stores/desktop-sync.ts`
- **Storage Target**: In-Memory (Backed by Tauri Native Rust IPC)
- **Key**: N/A
- **Schema Version**: N/A

#### State Attributes
- `workspaces: WorkspaceEntity[]`: Native SQLite-backed workspace entities fetched from desktop core.
- `studies: StudyEntity[]`: Native study entities.
- `isLoading: boolean`: IPC transport activity indicator.
- `error: string | null`: IPC invocation error message.

#### Key Actions & State Transitions
- `fetchDashboardData()`: Invokes native Tauri IPC command:
  ```typescript
  const data: DashboardData = await invoke('fetch_dashboard_data');
  set({ workspaces: data.workspaces, studies: data.studies, isLoading: false });
  ```
- `triggerSync(id)`: Invokes native Tauri command `invoke('trigger_sync', { id })` and re-fetches dashboard state.

---

## 4. Single-Tab Exclusive Edit Lock & Concurrency Protocol

### 4.1 The Concurrency Hazard & Race Conditions

Financial terminals caching state in browser-local storage face severe data corruption risks when a user opens the same workspace in multiple tabs or detached windows. If Tab A and Tab B modify drawings, indicators, or layout grids simultaneously, the last writer to `localStorage` or `IndexedDB` overwrites the other, causing lost work, ghost drawings, and desynchronized charts.

### 4.2 Web Locks API Integration (`navigator.locks`)

ZTerminal eliminates write collisions using the W3C Web Locks API (`src/lib/workspaces/edit-lock.ts`):
1. **Exclusive Lock Name**: `zterminal-workspace:${id}`.
2. **Non-Blocking Acquisition**:
   ```typescript
   navigator.locks.request(`zterminal-workspace:${id}`, { ifAvailable: true }, async lock => {
     if (!lock || closed) { resolve(false); return; }
     editing = true; changed(true); resolve(true);
     await new Promise<void>(done => { release = done; });
   });
   ```
3. When `{ ifAvailable: true }` is specified:
   - If the lock is free, the requesting tab immediately acquires ownership and sets `editing = true`.
   - If another tab currently holds the lock, the call immediately yields `lock === null`, and the secondary tab enters read-only mode.

### 4.3 BroadcastChannel Cooperative Takeover Protocol

To allow a user to transfer editing privileges without closing earlier tabs, ZTerminal establishes a cooperative takeover protocol over `BroadcastChannel("zterminal-workspace-editor:${id}")`:

```text
[Tab 2: Read-Only]                       [Tab 1: Active Editor]
        │                                         │
        │─── postMessage({ type: "takeover" }) ──>│
        │                                         │ (1) Awaits flushAll() & flushDraftWrites()
        │                                         │ (2) editing = false; changed(false)
        │                                         │ (3) Invokes release() on Web Lock
        │<── postMessage({ type: "released" }) ───│
        │                                         │
(4) Web Lock released                             │
(5) Tab 2 acquires Web Lock                       │
(6) Window reloads fresh snapshot                 │
```

If Tab 1 fails to respond within 5000ms, Tab 2 rejects the takeover with `"The editing tab did not respond. Close that tab, then try again."`

### 4.4 Flush Pipeline & State Reconciliation

Before any lock is released (during cooperative takeover or tab closure via `pagehide`/`beforeunload`):
1. `runtime.flushAll()` commits pending Dockview layout JSON and chart document changes.
2. `flushDraftWrites()` ensures all Python scripts in `IndexedDB` transaction buffers are committed.
3. On acquiring ownership, Tab 2 re-reads the workspace record from IndexedDB:
   ```typescript
   saved = await getWorkspace(id);
   ```
   This guarantees that edits flushed by Tab 1 in step (1) are fully loaded into Tab 2's session.

### 4.5 Read-Only Enforcement & UI State Signaling

When a tab operates without edit lock ownership:
- Container renders `<div className="ws-canvas" aria-readonly="true">`.
- Global keyboard shortcuts (`Ctrl+S`, `Ctrl+B`, `Enter`) are intercepted and suppressed (`event.preventDefault()`, `event.stopImmediatePropagation()`).
- Workspace banner displays: `Read-only · this workspace is editable in one tab at a time. [Take over editing]`.
- Drawing toolbar and chart layout mutation controls are disabled (`inert="true"` / `disabled`).

---

## 5. Chart Rendering Pipeline & HTML5 Canvas 2D Primitives

### 5.1 TradingView Lightweight Charts (v5.2.1) Canvas Pipeline

ZTerminal uses TradingView's `lightweight-charts` (`v5.2.1`), a high-performance Canvas 2D charting engine. Unlike DOM/SVG charting libraries, Lightweight Charts executes rendering passes directly on an HTML5 `<canvas>` element via immediate-mode Canvas 2D contexts, achieving 60 FPS under continuous market updates.

#### Color Formatting Invariant
Lightweight Charts does **not** support CSS Color Level 4 specifications (such as `oklch(...)` or `color-mix(...)`). The chart rendering pipeline strictly translates theme tokens into standard 6-digit hex (`#RRGGBB`) or `rgba(r, g, b, a)` strings before passing them to series options.

### 5.2 Dynamic Series Hot-Swapping

In `src/components/terminal/terminal-chart.tsx`, the primary price series is dynamically instantiated and swapped based on `chartType`:
- **`candles` (`CandlestickSeries`)**: Renders Japanese candlesticks with configurable `upColor`, `downColor`, `borderUpColor`, `borderDownColor`, `wickUpColor`, and `wickDownColor`.
- **`bars` (`BarSeries`)**: Renders classic OHLC price bars.
- **`line` (`LineSeries`)**: Renders solid 2px continuous line using `--mdata` (cyan) accent.
- **`area` (`AreaSeries`)**: Renders smooth price curve with top gradient fill (`rgba(63, 169, 201, 0.4)`) tapering to transparent bottom (`rgba(63, 169, 201, 0.0)`).

### 5.3 Volume Histogram & Split-Pane Layout

Volume is rendered as a secondary series on pane index 1:
- Instantiated using `HistogramSeries` with `priceFormat: { type: "volume" }`.
- Pane layout is managed via `applyVolumePaneLayout(chart, volumePaneHeight)`, which adjusts the vertical stretch ratio of the volume sub-pane within bounds `0.12` to `0.45` (default: `0.18`).

### 5.4 HTML5 Canvas 2D Custom Series Primitives (`ISeriesPrimitive`)

To render drawings, order flow clusters, and volume profiles without polluting the DOM with thousands of elements, ZTerminal implements Lightweight Charts' `ISeriesPrimitive<Time>` interface. Primitives attach directly to the series and execute their paint cycles in the chart's media coordinate space.

---

### 5.5 The 22 Geometric & Trading Drawing Primitives

The drawing engine (`DrawingPrimitive` in `src/lib/chart/drawings/primitive.ts`) implements `IPrimitivePaneRenderer` to draw 22 distinct geometric and trading tools on HTML5 Canvas 2D:

| # | Drawing Tool Type (`DrawingType`) | Anchors Required | Geometric Rendering & Canvas 2D Logic |
|---|---|---|---|
| 1 | `trend-line` | 2 | Segment line connecting $(x_1, y_1)$ to $(x_2, y_2)$ with stroke styling (`solid`, `dashed`, `dotted`). |
| 2 | `ray` | 2 | Originates at $(x_1, y_1)$, passes through $(x_2, y_2)$, and extends infinitely to the canvas boundary. |
| 3 | `extended-line` | 2 | Passes through both anchors and extends infinitely in both directions across the entire canvas width. |
| 4 | `horizontal-line` | 1 | Draws full-width horizontal stroke across canvas at $y_1$ with right-aligned price label pill. |
| 5 | `horizontal-ray` | 2 | Starts at $(x_1, y_1)$ and extends horizontally to the right boundary at constant price $y_1$. |
| 6 | `vertical-line` | 1 | Draws full-height vertical stroke across canvas at $x_1$ with bottom timestamp label pill. |
| 7 | `rectangle` | 2 | Computes $[\min(x), \min(y), \Delta x, \Delta y]$, applies translucent background fill, and renders bounding border. |
| 8 | `arrow` | 2 | Segment line ending in a directional arrowhead polygon rotated to the vector's angle $\theta = \operatorname{atan2}(\Delta y, \Delta x)$. |
| 9 | `text` | 1 | Canvas text rendering at $(x_1, y_1)$ with monospace typography, background fill, and padding. |
| 10 | `price-label` | 1 | Dynamic badge pill displaying exact formatted price with arrow pointer aimed at $(x_1, y_1)$. |
| 11 | `ruler` | 2 | Measures $\Delta\text{Price}$, percentage change, bar count ($\Delta\text{Bars}$), and elapsed time between anchors. |
| 12 | `price-range` | 2 | Shaded horizontal zone measuring vertical price difference and percentage return. |
| 13 | `date-range` | 2 | Shaded vertical temporal corridor measuring elapsed bars and duration. |
| 14 | `long-position` | 2 | Trade planning tool: Entry price line at $y_1$, profit target green zone ($y_2$), stop loss red zone ($y_{\text{stop}}$), and live Risk/Reward ratio badge. |
| 15 | `short-position` | 2 | Inverted trade planning tool: Entry line ($y_1$), lower profit target green zone ($y_2$), upper stop loss red zone ($y_{\text{stop}}$), and Risk/Reward ratio. |
| 16 | `fibonacci-retracement` | 2 | Standard Fibonacci horizontal levels ($0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0$) with color-coded ratio lines and price tags. |
| 17 | `cross-line` | 1 | Intersection of simultaneous full-width horizontal and full-height vertical lines centered at $(x_1, y_1)$. |
| 18 | `parallel-channel` | 3 | Anchors 1 & 2 define primary trend line; anchor 3 defines parallel channel offset with median centerline and tinted fill. |
| 19 | `fibonacci-extension` | 3 | Three-point trend-based Fibonacci extension ($0.618, 1.0, 1.618, 2.618$) projected from the retracement trough. |
| 20 | `ellipse` | 2 | Bounding-box elliptical curve rendered via `ctx.ellipse(cx, cy, rx, ry, 0, 0, 2\pi)`. |
| 21 | `polyline` | $\ge 2$ | Continuous multi-point polyline. Points placed on click; committed via `Enter` or double click. |
| 22 | `callout` | 1 | Rounded message bubble with directional speech pointer tail anchored to $(x_1, y_1)$. |

---

### 5.6 BigTradesPrimitive: Cluster Aggregation & Canvas Blending
- **Source**: `src/lib/chart/overlays/big-trades-primitive.ts`
- **Purpose**: Identifies institutional aggressor trade execution clusters in real time.
- **Rendering Pipeline**:
  - Aggregates high-volume trade executions within timeframe bar windows.
  - Computes bubble radius:
    $$r = \text{clamp}\left(4, \, 28, \, \sqrt{\frac{\text{Volume}}{\text{Threshold}}} \times 6\right)$$
  - Renders circular cluster on canvas using `context.arc(cluster.x, cluster.y, cluster.radius, 0, Math.PI * 2)`.
  - Color coding: Emerald (`#10b981`) for aggressor buyer dominance; Crimson (`#f43f5e`) for aggressor seller dominance.
  - Applies `context.globalAlpha = 0.88` with 1px stroke outline.

---

### 5.7 VolumeProfilePrimitive: Real-Time Value Area & POC Calculation
- **Source**: `src/lib/chart/overlays/volume-profile-primitive.ts`
- **Purpose**: Displays horizontal volume distribution across price levels for the visible range.
- **Rendering Pipeline**:
  - Aggregates traded volume into price buckets spaced by `tickSize`.
  - Determines **Point of Control (POC)**: Price level with the highest traded volume.
  - Computes **Value Area (VA)**: 70% of total volume expanding outward from the POC level to identify Value Area High (VAH) and Value Area Low (VAL).
  - Renders horizontal histogram bars aligned to the right chart edge (`width - barWidth`), capped at 22% of canvas width.
  - Draws horizontal price line tags: POC rendered in amber (`#e0a526`), VAH/VAL rendered in cyan (`#3fa9c9`).

---

### 5.8 Branded Watermark & PNG Screenshot Export Engine

ZTerminal features a built-in canvas watermark compositor and screenshot export engine (`terminal-chart.tsx:421-566`):
1. **Trigger**: Window dispatches `zterminal:capture-chart` event with `{ mode: "download" | "copy", filename, symbol, timeframe }`.
2. **Screenshot Acquisition**: Invokes `chart.takeScreenshot()`, which extracts the merged raster surface from all active Canvas 2D contexts.
3. **Compositing `applyZTerminalWatermark`**:
   - **Bottom-Left Pill**: Renders dark rounded pill (`rgba(8, 12, 22, 0.88)`) with purple hairline border (`rgba(142, 114, 232, 0.45)`). Draws brand `"ZTERMINAL"` in lavender (`#a78bfa`), separator dot, and instrument details (`"BTCUSDT · 5M · BINANCE"`).
   - **Bottom-Right Pill**: Renders UTC timestamp (`"YYYY-MM-DD HH:MM UTC"`) and domain label (`"zterminal.app"`).
4. **Export Actions**:
   - `download`: Converts canvas to Data URL (`image/png`), generates virtual `<a>` element, triggers file download, and tears down DOM node.
   - `copy`: Converts canvas to PNG blob via `canvas.toBlob()` and copies to system clipboard using `navigator.clipboard.write([new ClipboardItem({"image/png": blob})])`.

---

## 6. Indicator Computation Logic

### 6.1 Native Rolling Evaluators (Mathematical Specifications)

Native indicators are evaluated in TypeScript (`src/lib/chart/indicators/evaluators.ts`) over sliding historical candle arrays:

#### 1. Exponential Moving Average (EMA)
Smoothing multiplier:
$$k = \frac{2}{\text{period} + 1}$$
Recursive evaluation:
$$\text{EMA}_t = \text{Close}_t \times k + \text{EMA}_{t-1} \times (1 - k)$$
Initial value $\text{EMA}_0 = \text{Close}_0$. Single-pass evaluation $O(N)$.

#### 2. Simple Moving Average (SMA)
Sliding window sum:
$$\text{SMA}_t = \frac{1}{\text{period}} \sum_{i=0}^{\text{period}-1} \text{Close}_{t-i}$$
Maintains rolling accumulator: adds incoming price, subtracts expired price at index $t - \text{period}$. Evaluation $O(N)$.

#### 3. Weighted Moving Average (WMA)
Linear weighted moving average:
$$\text{WMA}_t = \frac{\sum_{i=0}^{\text{period}-1} \text{Close}_{t - \text{period} + 1 + i} \times (i + 1)}{\frac{\text{period} \times (\text{period} + 1)}{2}}$$

#### 4. Volume-Weighted Moving Average (VWMA)
Rolling volume weighting:
$$\text{VWMA}_t = \frac{\sum_{i=0}^{\text{period}-1} \text{Close}_{t-i} \times \text{Volume}_{t-i}}{\sum_{i=0}^{\text{period}-1} \text{Volume}_{t-i}}$$

#### 5. Session Volume-Weighted Average Price (VWAP)
Cumulative session VWAP resetting at calendar date boundaries according to active `ChartTimezone`:
$$\text{TypicalPrice}_t = \frac{\text{High}_t + \text{Low}_t + \text{Close}_t}{3}$$
$$\text{VWAP}_t = \frac{\sum_{\tau=\text{session\_start}}^t \text{TypicalPrice}_\tau \times \text{Volume}_\tau}{\sum_{\tau=\text{session\_start}}^t \text{Volume}_\tau}$$
Day boundary detection formatted via `Intl.DateTimeFormat("en-CA", { timeZone })`.

#### 6. Bollinger Bands
- **Middle Band**: $\text{SMA}(\text{Close}, \text{period})$
- **Population Standard Deviation**:
  $$\sigma_t = \sqrt{\frac{1}{\text{period}} \sum_{i=0}^{\text{period}-1} (\text{Close}_{t-i} - \text{Middle}_t)^2}$$
- **Upper Band**: $\text{Middle}_t + \text{multiplier} \times \sigma_t$
- **Lower Band**: $\text{Middle}_t - \text{multiplier} \times \sigma_t$

#### 7. Donchian Channels
Rolling price extrema over lookback window:
- **Upper Band**: $\max_{i=0}^{\text{period}-1}(\text{High}_{t-i})$
- **Lower Band**: $\min_{i=0}^{\text{period}-1}(\text{Low}_{t-i})$

---

### 6.2 Python Strategy & Custom Indicator Execution Pipeline

Beyond native evaluators, ZTerminal supports arbitrary quantitative indicators and strategies authored in Python:
1. **WebAssembly Client Execution**:
   - `packages/zterminal-research-wasm`: Rust quantitative research engine compiled to WebAssembly via `wasm-bindgen`.
   - Executed inside dedicated Web Worker (`src/workers/research.worker.ts`) calling `replay_wasm(bars, intents, initialCapital, policy)`.
   - Prevents heavy backtesting simulations from starving the UI rendering thread.
2. **Native Helper Daemon Execution**:
   - Dedicated local daemon running on `http://127.0.0.1:4788`.
   - Accepts scripts annotated with `@indicator` or `@strategy`.
   - Validates parameters via `helper.inspect(source, params)`.
   - Returns typed `IndicatorEvaluationResult` data series mapped to bar timestamps.
   - Dynamic study output is registered into `useStudies` via `createPythonStudy(...)` and rendered directly as a canvas series.

---

## 7. Persistence Model & Storage Inventory

### 7.1 Complete localStorage Key Matrix

| Storage Key | Version | Owning Module | Serialization Format & Contents |
|---|---|---|---|
| `zt_workspace_layout_v2` | v2 | `workspace-dock-layout.ts` | Serialized Dockview grid structure (`SerializedDockview`) containing dock panel hierarchy, tab order, and split ratios. |
| `zterminal-workspace` | v6 | `workspace.ts` | Active workspace ID, symbol, timeframe, timezone, market provider, aggregated flag, sidebar state, cached workspace list. |
| `zterminal.chart-documents` | v5 | `chart-documents.ts` | Dictionary of all chart documents, visual settings, panes, overlays, drawing objects, and workspace owner associations. |
| `zterminal.customization.v1` | v1 | `customization.ts` | User preferences: font size (11-18), reduceMotion, keybindings, custom appearance presets, chart default styles, layout presets. |
| `zterminal:appearance:v2` | v2 | `terminal-appearance.ts` | Active terminal appearance preset, material shader (`"violet"` or `"blue"`), exact hex background colors, accent color, and grid opacity. |
| `zterminal:appearance` | Legacy | `terminal-appearance.ts` | Unversioned appearance configuration kept for backward compatibility and migration. |
| `zterminal.studies` | v2 | `studies.ts` | Array of configured indicator instances (max 50), favorited study IDs, and recently used indicators list. |
| `zterminal.multi-chart.v1` | v1 | `multi-chart.ts` | Multi-chart grid mode (`"1"`, `"2h"`, `"2v"`, `"3"`, `"4"`), active pane index, crosshair sync flag, and per-pane configurations. |
| `zterminal.panels` | v1 | `panels.ts` | Floating window records: 2D bounds $[x, y, w, h]$, placement modes, open/closed/minimized statuses, z-stack ordering. |
| `zterminal-layout-v1` | v1 | `layout.ts` | Legacy workspace layout sizing percentages (left, right, bottom) and active tab IDs. |
| `zterminal-python-research` | v1 | `strategy.ts` | Python strategy developer source code, compile diagnostics, parameter dictionary, and simulation assumptions. |
| `zterminal-institutional-protocol-v1` | v1 | `institutional-protocol.ts` | Institutional cited research projects, rule specification revisions, cryptographic hashes, data assessments, and audit logs. |

---

### 7.2 IndexedDB Architecture & Object Stores

ZTerminal provisions two distinct IndexedDB databases to handle high-volume binary and document persistence without exceeding browser `localStorage` size quotas:

#### Database 1: `zterminal-workspaces` (Version 1)
- **Object Store `records`** (KeyPath: `snapshot.id`):
  - Stores complete `WorkspaceRecord` documents containing snapshots, chart documents, layout states, and import history.
- **Object Store `summaries`** (KeyPath: `id`):
  - Lightweight catalog metadata (`WorkspaceSummary`): name, owner ID, last opened timestamp, revision count. Used for instant dashboard catalog rendering.
- **Object Store `meta`** (Out-of-line keys):
  - Keys: `"legacy-backup"`, `"legacy-migrated"`. Retains raw byte backups prior to schema migration.

#### Database 2: `zterminal-research-drafts` (Version 1)
- **Object Store `drafts`** (Out-of-line key):
  - Key: `"research-drafts-v1"`.
  - Persists Python strategy and indicator drafts.
  - Implements transactional optimistic concurrency control via `mergeDraftEnvelopes()`. If concurrent tabs edit different scripts, the writes merge; if the same script is concurrently mutated, a conflict is raised.

---

### 7.3 Concurrency & Transactional Synchronization

| Concurrency Primitive | Identifier / Key | Scope & Function |
|---|---|---|
| `Web Locks API` | `zterminal-workspace:${id}` | Guarantees single-tab exclusive write privileges for workspace editing. |
| `BroadcastChannel` | `zterminal-workspace-editor:${id}` | Cooperative negotiation channel for editing takeover across browser tabs. |
| `BroadcastChannel` | `zterminal-workspaces` | Broadcasts catalog changes (`{ type: "changed", id }`) to synchronize workspace dashboard lists across tabs. |

---

## 8. Design Tokens, Layout Dimensions & Dark-Mode Themes

### 8.1 Layout Metrics & Corner Radii

Layout dimensions are governed by `DESIGN.md`, `dashboard.module.css`, and `terminal-glass.css`:
- **Dashboard Max Width**: `1280px` centered container.
- **Horizontal Gutters**: `32px` (desktop), `16px` (mobile viewport <= 760px).
- **Header Height**: `72px` (desktop), `64px` (mobile).
- **Dockview Tab Strip Height**: `34px` (`--dv-tabs-and-actions-container-height: 34px`).
- **Research Sidebar Rail**: `48px` width.
- **Search Input Field**: `340px` fixed width on desktop.
- **Workspace Cards**: Grid `minmax(280px, 1fr)`, gap `18px`, min height `196px`, padding `20px`.
- **Corner Radii Hierarchy**:
  - `compact`: `3px` (tab inner badges, tag chips)
  - `micro`: `4px` (context menu items, small buttons)
  - `sm`: `6px` (`--radius: 0.375rem`, standard control buttons)
  - `starter`: `7px` (workspace starter cards, instrument triggers)
  - `container`: `8px` (cards, floating dialog shells)

---

### 8.2 Dark-First Color Architecture & OKLCH Ramps

The terminal identity is built upon an intentional, dark-first color ramp defined in OKLCH:
- `--background`: `oklch(0.155 0.004 95)` (`#111017`) — Near-black warm base.
- `--panel`: `oklch(0.185 0.005 95)` (`#14111d`) — Graphite dock panel surface.
- `--surface`: `oklch(0.215 0.005 95)` (`#1c1726`) — Charcoal interactive surface.
- `--elevated`: `oklch(0.245 0.006 95)` (`#231c30`) — Elevated menu and modal surface.
- `--hover`: `oklch(0.285 0.006 95)` (`#30263e`) — Control hover surface.
- `--border`: `oklch(0.3 0.006 95 / 60%)` (`#35313f`) — Subtle hairline borders.
- `--foreground`: `oklch(0.91 0.004 95)` (`#ddd7e6`) — Warm off-white readable text.

---

### 8.3 The Four Production Appearance Presets

Configured in `src/lib/terminal-appearance.ts`:

| Preset Attribute | 1. Violet (Default) | 2. Graphite | 3. Midnight | 4. Sandstone |
|---|---|---|---|---|
| **Material Shader** | `"violet"` | `"blue"` | `"blue"` | `"blue"` |
| **`appBackground`** | `#090a10` | `#07090d` | `#050816` | `#171512` |
| **`panelBackground`** | `#14111d` | `#10141b` | `#0b1224` | `#24201a` |
| **`chartBackground`** | `#0b0a10` | `#080b10` | `#060a18` | `#15130f` |
| **`accent`** | `#b5a2e8` (Lavender) | `#7dd3fc` (Sky Blue) | `#a78bfa` (Electric Violet) | `#f0b35b` (Gold) |
| **`upColor`** | `#34d399` | `#34d399` | `#4ade80` | `#70d6a3` |
| **`downColor`** | `#fb7185` | `#fb7185` | `#f87171` | `#ee8f83` |
| **`gridOpacity`** | `7` | `7` | `6` | `8` |
| **`density`** | `"compact"` | `"compact"` | `"compact"` | `"comfortable"` |

---

### 8.4 Market Semantic Colors

Market data colors remain restrained and consistent across themes:
- **Positive / Bullish (`--pos`)**: `oklch(0.62 0.14 158)` (`#34d399`) — Non-neon emerald green.
- **Negative / Bearish (`--neg`)**: `oklch(0.6 0.2 25)` (`#fb7185`) — Rose red.
- **Warning / Attention (`--warn`)**: `oklch(0.74 0.13 75)` (`#f59e0b`) — Amber gold.
- **Market Data / Feeds (`--mdata`)**: `oklch(0.7 0.09 205)` (`#7dd3fc`) — Cyan.
- **Research Violet (`--research`)**: `oklch(0.62 0.11 295)` (`#b5a2e8`) — Lavender.

---

### 8.5 Glass Surface Materials & CSS Filter Tokens

Terminal glass styling (`terminal-glass.css`):
- **Blue Glass Material**:
  - Fill: `--zt-glass-fill: rgba(28, 39, 58, 0.66)`.
  - Gradient: `linear-gradient(112deg, rgba(113, 148, 196, .24), rgba(46, 61, 91, .12) 42%, rgba(87, 72, 125, .16) 100%), var(--zt-glass-fill)`.
  - Highlight: `inset 0 1px 0 rgba(239, 248, 255, .24), inset 0 -1px 0 rgba(136, 178, 214, .09)`.
  - Shadow: `0 10px 28px rgba(0, 0, 0, .31)`.
- **Violet Glass Material**:
  - Fill: `--zt-glass-fill: #211a2dd9`.
  - Gradient: `linear-gradient(110deg, color-mix(in srgb, var(--zt-accent) 14%, transparent), transparent 55%, color-mix(in srgb, var(--zt-accent) 7%, transparent)), var(--zt-glass-fill)`.
  - Highlight: `inset 0 1px 0 #ead9ff14, inset 0 -1px 0 #a886cb08`.
- **Backdrop Filter**: `backdrop-filter: blur(16px) saturate(140%)`.
- **Opaque Fallback**: `--zt-glass-opaque: #202a3b` (blue) / `#211a2d` (violet).

---

### 8.6 Motion Timing & Reduced-Motion Contracts

- `--motion-instant`: `150ms` (tooltips, cursor crosshair snapping)
- `--motion-ui`: `200ms` (tab switching, button hover states, dropdown reveals)
- `--motion-reveal`: `600ms` (modal dialog entrances, panel drawer reveals)
- `--motion-hero`: `750ms` (landing page transitions)
- `--ease-out-quint`: `cubic-bezier(0.22, 1, 0.36, 1)`
- `--ease-in-out-smooth`: `cubic-bezier(0.4, 0, 0.2, 1)`
- **Reduced Motion Compliance**: Under `@media (prefers-reduced-motion: reduce)`, all durations collapse to `0ms` and transitions/animations are disabled.

---

### 8.7 Keyboard Shortcuts & Interaction Matrix

#### Global Workstation Hotkeys

| Hotkey Combination | Action / Command | Handler Location |
|---|---|---|
| `Mod+K` | Toggle Command Palette dialog | `TerminalShortcuts` -> `useWorkspace.setCommandOpen` |
| `Mod+B` | Toggle Navigation Sidebar collapsed state | `TerminalShortcuts` -> `useWorkspace.toggleSidebar` |
| `Mod+Shift+,` | Open Terminal Preferences panel (`settings`) | `TerminalShortcuts` -> `dock.openPanel("settings")` |
| `Mod+Shift+.` | Open Chart Settings panel (`chart-settings`) | `TerminalShortcuts` -> `dock.openPanel("chart-settings")` |
| `Alt+1` | Focus Primary Chart panel (`chart`) | `TerminalShortcuts` -> `dock.openPanel("chart")` |
| `Alt+2` | Open Python Strategy Workbench (`strategy`) | `TerminalShortcuts` -> `dock.openPanel("strategy")` |
| `Alt+3` | Open Research Report panel (`research`) | `TerminalShortcuts` -> `dock.openPanel("research")` |

#### Chart Drawing Layer Hotkeys

| Key / Sequence | Context / Selection | Action Performed |
|---|---|---|
| `Ctrl/Cmd+Z` | Chart drawing layer active | Undo last drawing operation (pops from `past` stack). |
| `Ctrl/Cmd+Shift+Z` / `Ctrl/Cmd+Y` | Chart drawing layer active | Redo drawing operation (pops from `future` stack). |
| `Ctrl/Cmd+C` | Drawing object selected | Copies drawing JSON to internal drawing clipboard. |
| `Ctrl/Cmd+V` | Chart document focused | Pastes drawing shifted forward in time by active timeframe offset. |
| `Ctrl/Cmd+D` | Drawing object selected | Duplicates selected drawing in place. |
| `Delete` / `Backspace` | Unlocked drawing selected | Deletes selected drawing. Suppressed if `drawing.locked === true`. |
| `Escape` | Active drawing creation or selection | Cancels drawing in progress, clears selection, resets tool to `"cursor"`. |
| `Enter` | Multi-point `polyline` drawing in progress | Commits polyline anchor array (requires $\ge 2$ anchors). |
| `Double Click` | Multi-point `polyline` drawing in progress | Finalizes polyline drawing. |

---

## 9. Linux Desktop Portability & WebKitGTK 4.1 Considerations

### 9.1 WebKitGTK 4.1 Rendering & Hardware Acceleration Pipeline

In the Tauri v2 Linux runtime (`libwebkit2gtk-4.1-dev`), the frontend is rendered by WebKitGTK via Wry:
1. **Canvas 2D Acceleration**: WebKitGTK utilizes Cairo with Mesa EGL acceleration to rasterize HTML5 Canvas 2D contexts directly to the GPU.
2. **Wayland & X11 Compositing**: WebKit communicates with the compositor (Mutter, KWin, Wayfire) via Wayland subsurfaces or X11 shared memory.
3. **Hardware Acceleration Verification**: WebKitGTK enables GPU acceleration when proper OpenGL/EGL drivers are present. If software rasterization (LLVMpipe) is detected, canvas frame rates drop during rapid multi-pane panning.

### 9.2 DMABuf GPU Driver Quirks & NVIDIA Wayland Mitigation

On Linux systems utilizing proprietary NVIDIA drivers (versions 535, 545, 550) under Wayland, WebKitGTK's DMABuf renderer frequently experiences driver synchronization failures:
- **Symptom**: Black window, transparent window, or severe flickering when resizing or rendering Canvas 2D.
- **Root Cause**: WebKitGTK DMABuf buffer sharing incompatibilities with NVIDIA's EGL Wayland implementation.
- **Mandatory Mitigation**:
  The Linux desktop launcher script and native Rust entrypoint (`src-tauri/src/main.rs`) must evaluate the graphics environment before GTK initialization:
  ```rust
  // If running under NVIDIA proprietary drivers on Wayland, disable DMABuf renderer
  if std::env::var("WAYLAND_DISPLAY").is_ok() {
      if let Ok(gl_vendor) = std::fs::read_to_string("/sys/class/drm/card0/device/vendor") {
          if gl_vendor.contains("0x10de") { // NVIDIA vendor ID
              std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
          }
      }
  }
  ```
  Setting `WEBKIT_DISABLE_DMABUF_RENDERER=1` forces WebKitGTK to fall back to shared memory buffer passing, completely eliminating flickering and blank screens with negligible latency impact.

### 9.3 CSS Backdrop-Filter Performance Bottlenecks & Opaque Fallbacks

Applying `-webkit-backdrop-filter: blur(16px)` across large surfaces (such as `.zt-reference-header`, `.dv-tabs-and-actions-container`, and floating dialogs) introduces significant GPU fillrate stress:
- On low-power Intel integrated GPUs or software rendering, continuous canvas redraws combined with blur shaders cause compositor frame drops.
- **Portability Guardrails Already in Source**:
  `terminal-glass.css:73-79` provides immediate fallbacks:
  ```css
  @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    body[data-terminal="true"], .zt-reference-terminal {
      --zt-glass-fill: var(--zt-glass-opaque);
      --zt-glass-gradient: var(--zt-glass-opaque);
    }
  }
  @media (prefers-reduced-transparency: reduce) {
    body[data-terminal="true"] :is(.zt-reference-header, .dv-tabs-and-actions-container, ...) {
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
  }
  ```
- **Desktop Recommendation**: Expose an appearance preference `"Enable GPU Glass Blur"` in `TerminalPreferences` that toggles `prefers-reduced-transparency` or sets `data-glass-opaque="true"` on Linux environments without hardware EGL acceleration.

### 9.4 Multi-Window Webview Process Isolation & State Sharing

In a desktop environment, users expect to detach chart tabs into separate OS windows (e.g., dual-monitor trading desks):
1. **WebKitGTK Multi-Process Model**: In Tauri v2, secondary windows spawn separate WebKitGTK webview instances running in distinct WebProcesses.
2. **Web Locks & BroadcastChannel Limitations**: While WebKitGTK implements `BroadcastChannel` and `navigator.locks` across threads within the same network session, distinct webview windows may not reliably share locks without a unified profile storage directory.
3. **Native Desktop Solution**:
   - The native Rust core in `src-tauri` must act as the ultimate synchronization authority.
   - All workspace database writes route to the embedded SQLite engine in `zt-workstation-local`.
   - Workspace change notifications and lock arbitration are broadcast across all active Tauri windows via Tauri IPC events:
     ```rust
     app_handle.emit("zterminal:workspace-changed", &workspace_id)?;
     ```

### 9.5 Monaco Editor Worker Loading Under Custom Protocol Schemes

The quantitative Python strategy workbench integrates Monaco Editor (`@monaco-editor/react: 4.7.0`). Monaco requires web worker assets (`editor.worker.js`, `ts.worker.js`) to parse and syntax-highlight code off the UI thread:
- **Tauri Custom Scheme Issue**: When the frontend is loaded via `tauri://localhost`, browser security policies restrict `Worker` instantiation from standard paths unless the worker URL shares the exact origin or is bundled as an inline Blob worker.
- **Mitigation**: Ensure `tauri.conf.json` defines appropriate asset scopes and verify that worker URLs are resolved relative to `window.location.origin` or injected via `scripts/verify-monaco.mjs`.

### 9.6 System Clipboard & Image Blob Export in Linux Wayland/X11

The PNG chart capture feature (`canvas.toBlob(...)` and `navigator.clipboard.write([new ClipboardItem(...)])`) interacts directly with the Linux desktop clipboard:
- Under **X11**, clipboard data requires an active X11 selection owner (`libx11-dev`).
- Under **Wayland**, clipboard transfers require the Wayland data device protocol (`wl_data_device`).
- To prevent silent clipboard write failures on minimalist Linux window managers, the native Tauri Rust backend should expose a fallback command `write_clipboard_image(png_bytes)` leveraging the native `arboard` or `copypasta` crate if WebKitGTK's web clipboard API is denied.

---

## 10. Summary Verification & Sign-Off Checklist

- [x] **Frontend Architecture**: Next.js 16, React 19, Dockview layout, 9 registered dock panels mapped and verified against source.
- [x] **Zustand Stores**: Complete inventory of all 12 stores documented with state attributes, actions, versions, and storage keys.
- [x] **Edit Lock Protocol**: Web Locks API (`navigator.locks`) and BroadcastChannel cooperative takeover verified in `src/lib/workspaces/edit-lock.ts`.
- [x] **Lightweight Charts Pipeline**: Canvas 2D integration, series swapping, and 3 custom primitives (`DrawingPrimitive`, `BigTradesPrimitive`, `VolumeProfilePrimitive`) verified in `src/components/terminal/terminal-chart.tsx`.
- [x] **22 Drawing Tools**: Exhaustive mapping of all 22 drawing tools verified in `src/lib/chart/contracts.ts` and `src/lib/chart/drawings/primitive.ts`.
- [x] **Indicator Computation**: Mathematical formulas for 7 native indicators and Python WASM/Helper execution pipeline documented.
- [x] **Persistence Inventory**: All 12 localStorage keys, 2 IndexedDB databases, Web Locks, and BroadcastChannels inventoried.
- [x] **Design Tokens & Themes**: Layout dimensions, radii, OKLCH base ramps, 4 appearance presets (Violet, Graphite, Midnight, Sandstone), market semantic colors, glass filters, motion timing, and hotkey matrix verified.
- [x] **Linux Portability**: WebKitGTK 4.1 hardware acceleration, NVIDIA/Wayland DMABuf quirks, backdrop-filter fallbacks, and multi-window isolation evaluated.
