import { sanitizeOrderFlowSettings, type OrderFlowContextSettings } from "@/lib/market/order-flow-context";

export const CHART_OVERLAY_SCHEMA_VERSION = 1 as const;

/**
 * Persisted chart configuration only. Live overlay payloads intentionally do
 * not belong in a chart document: they are bounded runtime state.
 */
export type ChartOverlayKind =
  | "big-trades"
  | "order-flow-context"
  | "price-line"
  | "marker"
  | "bubble"
  | "range"
  | "heatmap"
  | "footprint"
  | "profile"
  | "cvd"
  | "open-levels"
  | "liquidations"
  | "open-interest"
  | "funding-rate"
  | "gex-walls"
  | "options-flow";

export type BigTradesDetectionMode = "large_trades" | "burst_clusters";

export type BigTradesOverlaySettings = {
  minimumNotional: number;
  minimumQuantity: number;
  relativeVolumeThreshold: number | null;
  aggregationWindowMs: number;
  bubbleScale: "notional" | "quantity";
  opacity: number;
  maxVisible: number;
  buyColor: string;
  sellColor: string;
  autoThreshold?: boolean;
  showLabels?: boolean;
  detectionMode?: BigTradesDetectionMode;
  priceGroupTicks?: number;
};

export type FootprintOverlaySettings = {
  tickGrouping: number;
  imbalanceRatio: number;
  showDeltaStrip: boolean;
};

export type OpenLevelsOverlaySettings = {
  showDaily: boolean;
  showWeekly: boolean;
  showMonthly: boolean;
  showPrevDay: boolean;
  showNpoc: boolean;
};

export type LiquidationsOverlaySettings = {
  minimumNotional: number;
};

export type GexWallsOverlaySettings = {
  showZeroGammaZone: boolean;
  showMaxPain: boolean;
};

export type OptionsFlowOverlaySettings = {
  minimumPremiumUsd: number;
  blocksOnly: boolean;
};

export type ChartOverlaySettings =
  | BigTradesOverlaySettings
  | OrderFlowContextSettings
  | FootprintOverlaySettings
  | OpenLevelsOverlaySettings
  | LiquidationsOverlaySettings
  | GexWallsOverlaySettings
  | OptionsFlowOverlaySettings
  | Record<string, never>;

/** A renderer capability, not a persisted user selection. */
export interface OverlayDefinition {
  id: string;
  type: ChartOverlayKind;
  label: string;
  aliases: string;
  description: string;
  category: "order-flow" | "liquidity" | "derivatives" | "options" | "drawing";
  requires: readonly string[];
}

export interface ChartOverlayInstance {
  schemaVersion: typeof CHART_OVERLAY_SCHEMA_VERSION;
  id: string;
  type: ChartOverlayKind;
  visible: boolean;
  zIndex: number;
  settings: ChartOverlaySettings;
}

/** Ephemeral runtime data. This deliberately has no place in a ChartDocument. */
export interface OverlayFrame<TPayload = unknown> {
  overlayId: string;
  provider: string;
  sourceTimestamp: number;
  receivedAt: number;
  integrityEpoch?: string;
  calculationVersion: string;
  payload: TPayload;
}

export const BIG_TRADES_OVERLAY_ID = "order-flow.big-trades";
export const HEATMAP_OVERLAY_ID = "order-flow.heatmap";
export const FOOTPRINT_OVERLAY_ID = "order-flow.footprint";
export const CVD_OVERLAY_ID = "order-flow.cvd";
export const OPEN_LEVELS_OVERLAY_ID = "order-flow.open-levels";
export const LIQUIDATIONS_OVERLAY_ID = "derivatives.liquidations";
export const OPEN_INTEREST_OVERLAY_ID = "derivatives.open-interest";
export const FUNDING_RATE_OVERLAY_ID = "derivatives.funding-rate";
export const GEX_WALLS_OVERLAY_ID = "options.gex-walls";
export const OPTIONS_FLOW_OVERLAY_ID = "options.flow";

export const OVERLAY_REGISTRY: readonly OverlayDefinition[] = [
  { id: BIG_TRADES_OVERLAY_ID, type: "big-trades", label: "Big Orders", aliases: "whale large trades bubbles block prints", description: "Highlight whale & institutional-sized aggressive prints directly on the chart.", category: "order-flow", requires: ["trades"] },
  { id: HEATMAP_OVERLAY_ID, type: "heatmap", label: "Liquidity Heatmap", aliases: "l2 orderbook walls resting depth bookmap", description: "Plot resting L2 order-book walls and liquidity bands behind candles.", category: "liquidity", requires: ["depth"] },
  { id: FOOTPRINT_OVERLAY_ID, type: "footprint", label: "Footprint Clusters", aliases: "bid ask delta imbalance cluster orderflow", description: "Candle-internal bid×ask clusters, 3:1 diagonal imbalances, and bar POC.", category: "order-flow", requires: ["trades"] },
  { id: CVD_OVERLAY_ID, type: "cvd", label: "CVD & Delta", aliases: "cumulative volume delta aggressive buying selling", description: "Synced sub-pane showing rolling bar delta histogram and cumulative CVD line.", category: "order-flow", requires: ["trades"] },
  { id: OPEN_LEVELS_OVERLAY_ID, type: "open-levels", label: "Open Levels", aliases: "dopen wopen mopen pdh pdl npoc session levels", description: "Daily/Weekly/Monthly opens, previous day high/low, and untested nPOC.", category: "order-flow", requires: ["bars"] },
  { id: LIQUIDATIONS_OVERLAY_ID, type: "liquidations", label: "Liquidations", aliases: "liq forced close rekt cascade squeeze", description: "Real-time exchange-declared long/short liquidation markers on the chart.", category: "derivatives", requires: ["liquidations"] },
  { id: OPEN_INTEREST_OVERLAY_ID, type: "open-interest", label: "Open Interest", aliases: "oi contracts leverage positioning", description: "Synced sub-pane tracking observed perpetual open interest.", category: "derivatives", requires: ["derivatives"] },
  { id: FUNDING_RATE_OVERLAY_ID, type: "funding-rate", label: "Funding Rate", aliases: "perp funding carry rate bps", description: "Synced sub-pane displaying live perpetual funding rate.", category: "derivatives", requires: ["derivatives"] },
  { id: GEX_WALLS_OVERLAY_ID, type: "gex-walls", label: "GEX Walls & Gamma Flip", aliases: "options gamma flip call wall put wall max pain deribit", description: "On-chart Deribit dealer Call/Put walls, Gamma Flip, Zero-Gamma Zone, and Max Pain.", category: "options", requires: ["options"] },
  { id: OPTIONS_FLOW_OVERLAY_ID, type: "options-flow", label: "Options Big Flow", aliases: "deribit option sweep block whale flow call put", description: "Project live Deribit option blocks and sweeps onto BTC/ETH charts.", category: "options", requires: ["options"] },
  { id: "order-flow.context", type: "order-flow-context", label: "Live order-flow context", aliases: "microprice imbalance absorption sweeps table", description: "Detailed live trades, book metrics, and absorption context in the side panel.", category: "order-flow", requires: ["trades", "depth"] },
];

export const DEFAULT_BIG_TRADES_SETTINGS: BigTradesOverlaySettings = {
  minimumNotional: 500_000,
  minimumQuantity: 0,
  relativeVolumeThreshold: null,
  aggregationWindowMs: 250,
  bubbleScale: "notional",
  opacity: 0.58,
  maxVisible: 500,
  buyColor: "#34d399",
  sellColor: "#fb7185",
  autoThreshold: false,
  showLabels: true,
  detectionMode: "large_trades",
  priceGroupTicks: 0,
};

export const DEFAULT_FOOTPRINT_SETTINGS: FootprintOverlaySettings = { tickGrouping: 1, imbalanceRatio: 3, showDeltaStrip: true };
export const DEFAULT_OPEN_LEVELS_SETTINGS: OpenLevelsOverlaySettings = { showDaily: true, showWeekly: true, showMonthly: true, showPrevDay: true, showNpoc: true };
export const DEFAULT_LIQUIDATIONS_SETTINGS: LiquidationsOverlaySettings = { minimumNotional: 10_000 };
export const DEFAULT_GEX_WALLS_SETTINGS: GexWallsOverlaySettings = { showZeroGammaZone: true, showMaxPain: true };
export const DEFAULT_OPTIONS_FLOW_SETTINGS: OptionsFlowOverlaySettings = { minimumPremiumUsd: 50_000, blocksOnly: false };

export function createBigTradesOverlay(): ChartOverlayInstance {
  return {
    schemaVersion: CHART_OVERLAY_SCHEMA_VERSION,
    id: BIG_TRADES_OVERLAY_ID,
    type: "big-trades",
    visible: true,
    zIndex: 30,
    settings: { ...DEFAULT_BIG_TRADES_SETTINGS },
  };
}

/** Smart OpenMarket-simple preset using adaptive 98th-percentile sizing + $50K floor. */
export function createSmartBigTradesOverlay(minimumNotional = 50_000, autoThreshold = true): ChartOverlayInstance {
  return {
    schemaVersion: CHART_OVERLAY_SCHEMA_VERSION,
    id: BIG_TRADES_OVERLAY_ID,
    type: "big-trades",
    visible: true,
    zIndex: 30,
    settings: { ...DEFAULT_BIG_TRADES_SETTINGS, minimumNotional, autoThreshold, showLabels: true },
  };
}

export function createDefaultOverlay(id: string): ChartOverlayInstance | null {
  switch (id) {
    case BIG_TRADES_OVERLAY_ID: return createSmartBigTradesOverlay();
    case HEATMAP_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "heatmap", visible: true, zIndex: -10, settings: {} };
    case FOOTPRINT_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "footprint", visible: true, zIndex: 20, settings: { ...DEFAULT_FOOTPRINT_SETTINGS } };
    case CVD_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "cvd", visible: true, zIndex: 10, settings: {} };
    case OPEN_LEVELS_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "open-levels", visible: true, zIndex: 15, settings: { ...DEFAULT_OPEN_LEVELS_SETTINGS } };
    case LIQUIDATIONS_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "liquidations", visible: true, zIndex: 35, settings: { ...DEFAULT_LIQUIDATIONS_SETTINGS } };
    case OPEN_INTEREST_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "open-interest", visible: true, zIndex: 10, settings: {} };
    case FUNDING_RATE_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "funding-rate", visible: true, zIndex: 10, settings: {} };
    case GEX_WALLS_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "gex-walls", visible: true, zIndex: 12, settings: { ...DEFAULT_GEX_WALLS_SETTINGS } };
    case OPTIONS_FLOW_OVERLAY_ID: return { schemaVersion: CHART_OVERLAY_SCHEMA_VERSION, id, type: "options-flow", visible: true, zIndex: 40, settings: { ...DEFAULT_OPTIONS_FLOW_SETTINGS } };
    default: return null;
  }
}

export const WORKFLOW_BUNDLES = [
  { id: "orderflow", label: "Scalper Orderflow", description: "Big Orders (Auto) + Heatmap + Footprint + CVD + Liquidations", overlayIds: [BIG_TRADES_OVERLAY_ID, HEATMAP_OVERLAY_ID, FOOTPRINT_OVERLAY_ID, CVD_OVERLAY_ID, LIQUIDATIONS_OVERLAY_ID] },
  { id: "options-whale", label: "Whale & Options", description: "Big Orders ($100K+) + GEX Walls + Options Big Flow + Open Levels", overlayIds: [BIG_TRADES_OVERLAY_ID, GEX_WALLS_OVERLAY_ID, OPTIONS_FLOW_OVERLAY_ID, OPEN_LEVELS_OVERLAY_ID] },
  { id: "clean-price", label: "Clean Price", description: "Clear all overlays and focus on price action + Open Levels", overlayIds: [OPEN_LEVELS_OVERLAY_ID] },
] as const;

export function searchOverlays(query: string): readonly OverlayDefinition[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 12);
  if (!words.length) return OVERLAY_REGISTRY;
  return OVERLAY_REGISTRY.filter(item => {
    const haystack = `${item.label} ${item.aliases} ${item.description} ${item.category}`.toLowerCase();
    return words.every(word => haystack.includes(word));
  });
}

function finite(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function color(value: unknown, fallback: string) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
}

export function sanitizeBigTradesSettings(value: unknown): BigTradesOverlaySettings {
  const input = value && typeof value === "object" ? value as Partial<BigTradesOverlaySettings> : {};
  const relative = input.relativeVolumeThreshold;
  return {
    minimumNotional: finite(input.minimumNotional, DEFAULT_BIG_TRADES_SETTINGS.minimumNotional, 0, 1_000_000_000_000),
    minimumQuantity: finite(input.minimumQuantity, DEFAULT_BIG_TRADES_SETTINGS.minimumQuantity, 0, 1_000_000_000_000),
    relativeVolumeThreshold: typeof relative === "number" && Number.isFinite(relative) ? finite(relative, 1, 1, 1000) : null,
    aggregationWindowMs: Math.round(finite(input.aggregationWindowMs, DEFAULT_BIG_TRADES_SETTINGS.aggregationWindowMs, 50, 60_000)),
    bubbleScale: input.bubbleScale === "quantity" ? "quantity" : "notional",
    opacity: finite(input.opacity, DEFAULT_BIG_TRADES_SETTINGS.opacity, 0.05, 1),
    maxVisible: Math.round(finite(input.maxVisible, DEFAULT_BIG_TRADES_SETTINGS.maxVisible, 10, 500)),
    buyColor: color(input.buyColor, DEFAULT_BIG_TRADES_SETTINGS.buyColor),
    sellColor: color(input.sellColor, DEFAULT_BIG_TRADES_SETTINGS.sellColor),
    ...(input.autoThreshold !== undefined ? { autoThreshold: Boolean(input.autoThreshold) } : {}),
    ...(input.showLabels !== undefined ? { showLabels: Boolean(input.showLabels) } : {}),
    detectionMode: input.detectionMode === "burst_clusters" ? "burst_clusters" : "large_trades",
    priceGroupTicks: Math.round(finite(input.priceGroupTicks, DEFAULT_BIG_TRADES_SETTINGS.priceGroupTicks ?? 0, 0, 1000)),
  };
}

export function sanitizeFootprintSettings(value: unknown): FootprintOverlaySettings {
  const input = value && typeof value === "object" ? value as Partial<FootprintOverlaySettings> : {};
  return {
    tickGrouping: Math.round(finite(input.tickGrouping, DEFAULT_FOOTPRINT_SETTINGS.tickGrouping, 1, 1000)),
    imbalanceRatio: finite(input.imbalanceRatio, DEFAULT_FOOTPRINT_SETTINGS.imbalanceRatio, 1.5, 20),
    showDeltaStrip: input.showDeltaStrip !== false,
  };
}

export function sanitizeOpenLevelsSettings(value: unknown): OpenLevelsOverlaySettings {
  const input = value && typeof value === "object" ? value as Partial<OpenLevelsOverlaySettings> : {};
  return {
    showDaily: input.showDaily !== false,
    showWeekly: input.showWeekly !== false,
    showMonthly: input.showMonthly !== false,
    showPrevDay: input.showPrevDay !== false,
    showNpoc: input.showNpoc !== false,
  };
}

export function sanitizeLiquidationsSettings(value: unknown): LiquidationsOverlaySettings {
  const input = value && typeof value === "object" ? value as Partial<LiquidationsOverlaySettings> : {};
  return { minimumNotional: finite(input.minimumNotional, DEFAULT_LIQUIDATIONS_SETTINGS.minimumNotional, 0, 1_000_000_000_000) };
}

export function sanitizeGexWallsSettings(value: unknown): GexWallsOverlaySettings {
  const input = value && typeof value === "object" ? value as Partial<GexWallsOverlaySettings> : {};
  return { showZeroGammaZone: input.showZeroGammaZone !== false, showMaxPain: input.showMaxPain !== false };
}

export function sanitizeOptionsFlowSettings(value: unknown): OptionsFlowOverlaySettings {
  const input = value && typeof value === "object" ? value as Partial<OptionsFlowOverlaySettings> : {};
  return {
    minimumPremiumUsd: finite(input.minimumPremiumUsd, DEFAULT_OPTIONS_FLOW_SETTINGS.minimumPremiumUsd, 0, 1_000_000_000_000),
    blocksOnly: input.blocksOnly === true,
  };
}

const VALID_OVERLAY_KINDS = new Set<string>([
  "big-trades", "order-flow-context", "price-line", "marker", "bubble", "range",
  "heatmap", "footprint", "profile", "cvd", "open-levels", "liquidations",
  "open-interest", "funding-rate", "gex-walls", "options-flow",
]);

export function sanitizeChartOverlay(value: unknown): ChartOverlayInstance | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Partial<ChartOverlayInstance>;
  if (typeof input.id !== "string" || !input.id || !VALID_OVERLAY_KINDS.has(String(input.type))) return null;
  const type = input.type as ChartOverlayKind;
  const settings: ChartOverlaySettings =
    type === "big-trades" ? sanitizeBigTradesSettings(input.settings)
      : type === "order-flow-context" ? sanitizeOrderFlowSettings(input.settings)
        : type === "footprint" ? sanitizeFootprintSettings(input.settings)
          : type === "open-levels" ? sanitizeOpenLevelsSettings(input.settings)
            : type === "liquidations" ? sanitizeLiquidationsSettings(input.settings)
              : type === "gex-walls" ? sanitizeGexWallsSettings(input.settings)
                : type === "options-flow" ? sanitizeOptionsFlowSettings(input.settings)
                  : {};
  return {
    schemaVersion: CHART_OVERLAY_SCHEMA_VERSION,
    id: input.id.slice(0, 120),
    type,
    visible: input.visible !== false,
    zIndex: Math.round(finite(input.zIndex, 0, -10_000, 10_000)),
    settings,
  };
}

export function bigTradesSettings(overlays: readonly ChartOverlayInstance[]) {
  const overlay = overlays.find(item => item.id === BIG_TRADES_OVERLAY_ID && item.type === "big-trades");
  if (!overlay || !overlay.visible) return null;
  return sanitizeBigTradesSettings(overlay.settings);
}
