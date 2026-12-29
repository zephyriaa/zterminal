import type { Channel } from "@tauri-apps/api/core";
import type { WorkspaceRecord } from "@/lib/workspaces/model";
import type { EconomicCalendarResponse } from "@/lib/economic-calendar/types";

const DESKTOP_EXPORT_ENABLED = process.env.NEXT_PUBLIC_DESKTOP_EXPORT === "1";

export const IS_DESKTOP_EXPORT = DESKTOP_EXPORT_ENABLED;

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
  }
}

export function formatDesktopError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function workspaceHref(id: string): string {
  const encoded = encodeURIComponent(id);
  return IS_DESKTOP_EXPORT || isTauriRuntime()
    ? `/workspaces/session?id=${encoded}`
    : `/workspaces/${encoded}`;
}

async function invokeTauri<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export async function openWorkspaceWindow(id: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  await invokeTauri<string>("open_workspace_window", { id });
  return true;
}

export async function focusWorkspacesDashboard(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invokeTauri<boolean>("focus_main_window");
}

export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  await invokeTauri<void>("open_external_url", { url });
  return true;
}

export async function saveExportFile(
  filename: string,
  contents: string,
): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("save_export_file", { filename, contents });
}

export async function saveBinaryExportFile(
  filename: string,
  base64Data: string,
): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("save_binary_export_file", { filename, base64Data });
}

export interface LocalHelperStatus {
  running: boolean;
  managed: boolean;
  port: number;
  dataDir: string;
  detail?: string | null;
}

export interface LocalHelperPairingInfo {
  code: string;
  expiresAt: number;
  consumed: boolean;
  locked: boolean;
}

export async function ensureLocalHelper(): Promise<LocalHelperStatus | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<LocalHelperStatus>("ensure_local_helper");
}

export async function getHelperPairingCode(): Promise<LocalHelperPairingInfo | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<LocalHelperPairingInfo | null>("get_helper_pairing_code");
}

export async function fetchDeribitGexNative(
  currency: "BTC" | "ETH",
): Promise<{ result: unknown[] } | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<{ result: unknown[] }>("fetch_deribit_gex", { currency });
}

interface MirroredWorkspaceRow {
  id: string;
  ownerId: string | null;
  updatedAtMs: number;
  lastOpenedAtMs: number;
  dirty: boolean;
  cloudRevision: number | null;
  payload: string;
  hash: string;
}

export async function desktopMirrorWrite(record: WorkspaceRecord): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<string>("mirror_workspace_snapshot", {
    record: {
      id: record.snapshot.id,
      ownerId: record.ownerId,
      updatedAtMs: Math.trunc(record.updatedAt),
      lastOpenedAtMs: Math.trunc(record.lastOpenedAt),
      dirty: Boolean(record.dirty),
      cloudRevision: record.cloudRevision,
      payload: JSON.stringify(record),
    },
  });
}

export async function desktopMirrorList(): Promise<WorkspaceRecord[] | null> {
  if (!isTauriRuntime()) return null;
  const rows = await invokeTauri<MirroredWorkspaceRow[]>("list_mirrored_workspaces");
  const records: WorkspaceRecord[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.payload) as WorkspaceRecord;
      if (parsed?.snapshot?.id === row.id) records.push(parsed);
    } catch {
      /* Corrupt rows fail closed in Rust; skip any unparseable JS entry. */
    }
  }
  return records;
}

export async function desktopMirrorDelete(id: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<boolean>("delete_mirrored_workspace", { id });
}

export interface NativeDesktopSession {
  authenticated: boolean;
  sessionId: string;
  scope: string;
  expiresAt: string;
  user: {
    id: string;
    name: string;
    email?: string | null;
    image?: string | null;
  };
}

export function notifyNativeAuthChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("zterminal:native-auth-changed"));
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel("zterminal-native-auth");
      channel.postMessage({ type: "changed" });
      channel.close();
    } catch {
      /* Ignore BroadcastChannel failures in restricted contexts. */
    }
  }
}

export async function startNativeSignIn(): Promise<NativeDesktopSession> {
  return invokeTauri<NativeDesktopSession>("start_native_sign_in");
}

export async function getNativeSession(): Promise<NativeDesktopSession | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<NativeDesktopSession | null>("get_native_session");
}

export async function signOutNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("sign_out_native");
}

export async function cloudApiRequest<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  return invokeTauri<{ status: number; body: T }>("cloud_api_request", {
    method,
    path,
    ...(body === undefined ? {} : { body }),
  });
}

export type DesktopResizeDirection =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

export async function minimizeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("minimize_window");
}

export async function toggleMaximizeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("maximize_window");
}

export async function closeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("close_window");
}

export async function isDesktopWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().isMaximized();
}

export async function startDesktopWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startDragging();
}

export async function startDesktopWindowResize(direction: DesktopResizeDirection): Promise<void> {
  if (!isTauriRuntime()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startResizeDragging(direction);
}

export async function fetchLocalEconomicCalendar(
  from: string,
  to: string,
  refresh = false,
): Promise<EconomicCalendarResponse> {
  return invokeTauri<EconomicCalendarResponse>("fetch_local_economic_calendar", {
    from,
    to,
    refresh,
  });
}

export type MarketStreamVenue = "binance" | "gateio" | "bybit" | "okx" | "hyperliquid";

export type MarketStreamFrame =
  | { kind: "raw"; venue: string; symbol: string; payload: string }
  | { kind: "trade"; venue: string; symbol: string; price: number; qty: number; isBuyerMaker: boolean; tsMs: number }
  | { kind: "book"; venue: string; symbol: string; bids: [number, number][]; asks: [number, number][]; tsMs: number }
  | { kind: "bar"; venue: string; symbol: string; interval: string; time: number; open: number; high: number; low: number; close: number; volume: number; closed: boolean }
  | { kind: "status"; venue: string; symbol: string; state: string; detail?: string | null }
  | { kind: "liquidation"; venue: string; symbol: string; side: string; price: number; qty: number; notionalUsd: number; tsMs: number }
  | { kind: "derivatives"; venue: string; symbol: string; markPrice?: number | null; indexPrice?: number | null; fundingRate?: number | null; nextFundingMs?: number | null; openInterest?: number | null; tsMs: number };

export interface StreamMarketDataRequest {
  symbol: string;
  venue?: MarketStreamVenue | "gate";
  provider?: string;
  interval?: string;
  decodeInRust?: boolean;
}

export interface StopMarketStreamRequest {
  venue?: string;
  provider?: string;
  symbol?: string;
}

export async function streamMarketData(
  request: StreamMarketDataRequest,
  onFrame: (frame: MarketStreamFrame) => void,
): Promise<Channel<MarketStreamFrame> | null> {
  if (!isTauriRuntime()) return null;
  const { Channel: TauriChannel } = await import("@tauri-apps/api/core");
  const channel = new TauriChannel<MarketStreamFrame>();
  channel.onmessage = onFrame;
  await invokeTauri<void>("stream_market_data", {
    symbol: request.symbol,
    ...(request.venue !== undefined ? { venue: request.venue } : {}),
    ...(request.provider !== undefined ? { provider: request.provider } : {}),
    interval: request.interval ?? "1m",
    decodeInRust: request.decodeInRust ?? true,
    onEvent: channel,
  });
  return channel;
}

export async function stopMarketStream(request: StopMarketStreamRequest): Promise<number | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<number>("stop_market_stream", {
    ...(request.venue !== undefined ? { venue: request.venue } : {}),
    ...(request.provider !== undefined ? { provider: request.provider } : {}),
    ...(request.symbol !== undefined ? { symbol: request.symbol } : {}),
  });
}

export interface DeribitOptionContractInput {
  strike: number;
  optionType: "call" | "put";
  openInterest: number;
  markIv: number;
  timeToExpiryYears: number;
}

export interface DeribitGexStrikeNative {
  strike: number;
  callGex: number;
  putGex: number;
  netGex: number;
  callOi: number;
  putOi: number;
  callDex?: number;
  putDex?: number;
  netDex?: number;
  avgIv?: number;
}

export interface IvTermPointNative {
  expiryMs: number;
  dteDays: number;
  atmIv: number;
  totalOi: number;
}

export interface DeribitGexProfileNative {
  currency: string;
  spotPrice: number;
  totalNetGex: number;
  callWallStrike: number;
  putWallStrike: number;
  gammaFlipPrice: number | null;
  zeroGammaZone: { low: number; high: number } | null;
  strikes: DeribitGexStrikeNative[];
  contractCount: number;
  fetchedAtMs: number;
  totalCallGex: number;
  totalPutGex: number;
  totalGrossGamma: number;
  dealerConvention: "DEALER_LONG_CALLS_SHORT_PUTS" | "DEALER_SHORT_ALL";
  totalNetDex?: number;
  maxPainStrike?: number | null;
  ivSkew25d?: number | null;
  termStructure?: IvTermPointNative[];
}

export async function computeDeribitGexProfileNative(request: {
  currency: string;
  spotPrice?: number | null;
  contracts?: DeribitOptionContractInput[] | null;
  maxDteDays?: number | null;
  convention?: "DEALER_LONG_CALLS_SHORT_PUTS" | "DEALER_SHORT_ALL" | null;
}): Promise<DeribitGexProfileNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<DeribitGexProfileNative>("compute_deribit_gex_profile", {
    currency: request.currency,
    ...(request.spotPrice !== undefined ? { spotPrice: request.spotPrice } : {}),
    ...(request.contracts !== undefined ? { contracts: request.contracts } : {}),
    ...(request.maxDteDays !== undefined ? { maxDteDays: request.maxDteDays } : {}),
    ...(request.convention !== undefined ? { convention: request.convention } : {}),
  });
}

export async function fetchAndComputeDeribitGexNative(request: {
  currency: string;
  maxDteDays?: number | null;
  convention?: "DEALER_LONG_CALLS_SHORT_PUTS" | "DEALER_SHORT_ALL" | null;
}): Promise<DeribitGexProfileNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<DeribitGexProfileNative>("fetch_and_compute_deribit_gex", {
    currency: request.currency,
    ...(request.maxDteDays !== undefined ? { maxDteDays: request.maxDteDays } : {}),
    ...(request.convention !== undefined ? { convention: request.convention } : {}),
  });
}

export interface OhlcvBarInput {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndicatorSpecInput {
  id: string;
  kind:
    | "sma"
    | "ema"
    | "wma"
    | "vwma"
    | "vwap"
    | "rsi"
    | "macd"
    | "bollinger"
    | "bb"
    | "atr"
    | "stoch"
    | "stochastic"
    | "donchian";
  period?: number;
  params?: {
    multiplier?: number | null;
    fast?: number | null;
    slow?: number | null;
    signalPeriod?: number | null;
    smoothK?: number | null;
    smoothD?: number | null;
    utcOffsetMinutes?: number | null;
    smoothing?: string | null;
  } | null;
}

export interface IndicatorPointNative {
  time: number;
  value: number | null;
  upper?: number;
  lower?: number;
  signal?: number;
  histogram?: number;
}

export interface ComputeIndicatorsResponse {
  results: Array<{
    id: string;
    points: IndicatorPointNative[];
  }>;
}

export async function computeIndicatorsNative(request: {
  bars: OhlcvBarInput[];
  specs: IndicatorSpecInput[];
}): Promise<ComputeIndicatorsResponse | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ComputeIndicatorsResponse>("compute_indicators", {
    bars: request.bars,
    specs: request.specs,
  });
}

export interface VolumeProfileRowNative {
  price: number;
  low: number;
  high: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
}

export interface VolumeProfileResponse {
  poc: number;
  vah: number;
  val: number;
  totalVolume: number;
  rows: VolumeProfileRowNative[];
}

export async function computeVolumeProfileNative(request: {
  bars: OhlcvBarInput[];
  bins?: number | null;
  valueAreaPct?: number | null;
  tickSize?: number | null;
}): Promise<VolumeProfileResponse | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<VolumeProfileResponse>("compute_volume_profile", {
    bars: request.bars,
    ...(request.bins !== undefined ? { bins: request.bins } : {}),
    ...(request.valueAreaPct !== undefined ? { valueAreaPct: request.valueAreaPct } : {}),
    ...(request.tickSize !== undefined ? { tickSize: request.tickSize } : {}),
  });
}

export interface OrderFlowTradeInput {
  price: number;
  qty: number;
  isBuyerMaker: boolean;
  tsMs: number;
}

export interface OrderFlowResponse {
  totalBuyVol: number;
  totalSellVol: number;
  delta: number;
  cvdSeries: Array<{
    timestamp: number;
    endTimestamp: number;
    buyVolume: number;
    sellVolume: number;
    delta: number;
    tradeCount: number;
    value: number;
  }>;
  bigTrades: Array<{
    tsMs: number;
    price: number;
    qty: number;
    side: "buy" | "sell";
    notionalUsd: number;
  }>;
  absorptionSignals: Array<{
    timestamp: number;
    side: "buy" | "sell";
    buyVolume: number;
    sellVolume: number;
    delta: number;
    priceRange: number;
    notional: number;
    tradeCount: number;
  }>;
  autoThresholdUsd?: number;
}

export interface OpenLevelOutput {
  kind: "dOpen" | "wOpen" | "mOpen" | "pdh" | "pdl" | "npoc";
  label: string;
  price: number;
  startTime: number;
  tested: boolean;
}

export async function computeOpenLevelsNative(
  bars: OhlcvBarInput[],
  utcOffsetMinutes = 0,
): Promise<OpenLevelOutput[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<OpenLevelOutput[]>("compute_open_levels", {
    bars,
    utcOffsetMinutes,
  });
}

export interface FootprintPriceLevelNative {
  price: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  buyImbalance: boolean;
  sellImbalance: boolean;
}

export interface FootprintCandleNative {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  totalBuy: number;
  totalSell: number;
  delta: number;
  pocPrice: number;
  levels: FootprintPriceLevelNative[];
}

export async function computeFootprintCandlesNative(request: {
  trades: OrderFlowTradeInput[];
  intervalMs: number;
  tickSize: number;
  imbalanceRatio?: number | null;
}): Promise<FootprintCandleNative[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<FootprintCandleNative[]>("compute_footprint_candles", {
    trades: request.trades,
    intervalMs: request.intervalMs,
    tickSize: request.tickSize,
    ...(request.imbalanceRatio !== undefined ? { imbalanceRatio: request.imbalanceRatio } : {}),
  });
}

export interface OptionFlowPrint {
  id: string;
  underlying: "BTC" | "ETH" | string;
  instrument: string;
  expiryMs: number;
  dteDays: number;
  strike: number;
  optionType: "call" | "put";
  side: "buy" | "sell";
  contracts: number;
  priceCoin: number;
  indexPrice: number;
  premiumUsd: number;
  iv: number;
  deltaNotionalUsd: number;
  isBlock: boolean;
  isSweep: boolean;
  blockTradeId?: string | null;
  sentiment: "bullish" | "bearish" | "neutral";
  moneyness: "ITM" | "ATM" | "OTM";
  tsMs: number;
}

export interface OptionFlowSummary {
  underlying: string;
  totalCallPremiumUsd: number;
  totalPutPremiumUsd: number;
  netPremiumUsd: number;
  blockCount: number;
  sweepCount: number;
  callPutRatio: number;
  updatedAtMs: number;
}

export type OptionsFlowFrame =
  | { kind: "snapshot"; prints: OptionFlowPrint[]; summary: OptionFlowSummary }
  | { kind: "print"; print: OptionFlowPrint; summary: OptionFlowSummary }
  | { kind: "status"; state: string; detail?: string | null };

export async function streamOptionsFlow(
  currency: "BTC" | "ETH",
  onFrame: (frame: OptionsFlowFrame) => void,
): Promise<Channel<OptionsFlowFrame> | null> {
  if (!isTauriRuntime()) return null;
  const { Channel: TauriChannel } = await import("@tauri-apps/api/core");
  const channel = new TauriChannel<OptionsFlowFrame>();
  channel.onmessage = onFrame;
  await invokeTauri<void>("stream_options_flow", { currency, onEvent: channel });
  return channel;
}

export async function stopOptionsFlow(currency: "BTC" | "ETH"): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("stop_options_flow", { currency });
}

export async function getOptionsFlowSnapshot(
  currency: "BTC" | "ETH",
): Promise<[OptionFlowPrint[], OptionFlowSummary] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<[OptionFlowPrint[], OptionFlowSummary]>("get_options_flow_snapshot", { currency });
}

export async function computeOrderFlowNative(request: {
  trades: OrderFlowTradeInput[];
  bucketMs?: number | null;
  bigTradeUsdThreshold?: number | null;
}): Promise<OrderFlowResponse | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<OrderFlowResponse>("compute_order_flow", {
    trades: request.trades,
    ...(request.bucketMs !== undefined ? { bucketMs: request.bucketMs } : {}),
    ...(request.bigTradeUsdThreshold !== undefined ? { bigTradeUsdThreshold: request.bigTradeUsdThreshold } : {}),
  });
}

export type CrossDirection = "above" | "below" | "either";
export type AlertEvalMode = "onEvent" | "onClosedBar";
export type AlertDaemonState = "armed" | "sleeping" | "disconnected" | "catchUpComplete";

export interface AlertDaemonStatus {
  state: AlertDaemonState;
  armedRuleCount: number;
  feedConnected: boolean;
  lastEventMs?: number | null;
  lastCatchUpMs?: number | null;
  detail?: string | null;
}

export type AlertCondition =
  | { kind: "horizontalCross"; level: number; direction: CrossDirection }
  | { kind: "trendlineCross"; t1Ms: number; p1: number; t2Ms: number; p2: number; direction: CrossDirection };

export interface PriceAlertRule {
  id: string;
  symbol: string;
  name: string;
  drawingId?: string | null;
  condition: AlertCondition;
  once: boolean;
  enabled: boolean;
  cooldownMs: number;
  lastTriggeredMs?: number | null;
  createdAtMs: number;
  evalMode?: AlertEvalMode;
}

export interface AlertTriggerEvent {
  ruleId: string;
  symbol: string;
  name: string;
  drawingId?: string | null;
  triggerPrice: number;
  levelPrice: number;
  direction: string;
  message: string;
  triggeredAtMs: number;
  dedupKey?: string;
}

export async function listPriceAlertsNative(): Promise<PriceAlertRule[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PriceAlertRule[]>("list_price_alerts");
}

export async function upsertPriceAlertNative(rule: PriceAlertRule): Promise<PriceAlertRule | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PriceAlertRule>("upsert_price_alert", { rule });
}

export async function deletePriceAlertNative(id: string): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("delete_price_alert", { id });
}

export async function evaluatePriceAlertTickNative(
  symbol: string,
  price: number,
  tsMs: number,
): Promise<AlertTriggerEvent[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<AlertTriggerEvent[]>("evaluate_price_alert_tick", { symbol, price, tsMs });
}

export async function evaluatePriceAlertClosedBarNative(
  symbol: string,
  open: number,
  high: number,
  low: number,
  close: number,
  closeTsMs: number,
): Promise<AlertTriggerEvent[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<AlertTriggerEvent[]>("evaluate_price_alert_closed_bar", {
    symbol,
    open,
    high,
    low,
    close,
    closeTsMs,
  });
}

export async function getAlertDaemonStatusNative(): Promise<AlertDaemonStatus | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<AlertDaemonStatus>("get_alert_daemon_status");
}

export async function setAlertDaemonFeedStateNative(
  connected: boolean,
  detail?: string,
): Promise<AlertDaemonStatus | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<AlertDaemonStatus>("set_alert_daemon_feed_state", {
    connected,
    ...(detail ? { detail } : {}),
  });
}

export async function listTriggeredAlertsNative(): Promise<AlertTriggerEvent[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<AlertTriggerEvent[]>("list_triggered_alerts");
}

export async function clearTriggeredAlertsNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("clear_triggered_alerts");
}

export async function sendTestNotificationNative(title?: string, body?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<string>("send_test_notification", {
    ...(title ? { title } : {}),
    ...(body ? { body } : {}),
  });
}

export async function listenPriceAlertsNative(
  onTrigger: (event: AlertTriggerEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<AlertTriggerEvent>("price-alert-triggered", (evt) => {
    if (evt?.payload) onTrigger(evt.payload);
  });
  return unlisten;
}

export interface ArchivedBarInput {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface ArchivedDatasetSummary {
  id: string;
  provider: string;
  symbol: string;
  timeframe: string;
  intervalMs: number;
  tickSize: number;
  quantityStep: number;
  fromMs: number;
  toMs: number;
  barCount: number;
  segmentSha256: string;
  updatedAtMs: number;
}

export async function archiveMarketBarsNative(input: {
  provider: string;
  symbol: string;
  timeframe: string;
  intervalMs: number;
  tickSize?: number;
  quantityStep?: number;
  bars: ArchivedBarInput[];
}): Promise<ArchivedDatasetSummary | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ArchivedDatasetSummary>("archive_market_bars", { input });
}

export async function readArchivedMarketBarsNative(request: {
  provider: string;
  symbol: string;
  timeframe: string;
  fromMs?: number;
  toMs?: number;
}): Promise<ArchivedBarInput[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ArchivedBarInput[]>("read_archived_market_bars", {
    provider: request.provider,
    symbol: request.symbol,
    timeframe: request.timeframe,
    ...(request.fromMs !== undefined ? { fromMs: request.fromMs } : {}),
    ...(request.toMs !== undefined ? { toMs: request.toMs } : {}),
  });
}

export async function listArchivedMarketDatasetsNative(): Promise<ArchivedDatasetSummary[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ArchivedDatasetSummary[]>("list_archived_market_datasets");
}

export async function deleteArchivedMarketDatasetNative(id: string): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("delete_archived_market_dataset", { id });
}

export interface PaperPositionNative {
  symbol: string;
  qty: number;
  avgEntryPrice: number;
  lastMarkPrice: number;
  unrealizedPnl: number;
  notionalUsd: number;
  updatedAtMs: number;
}

export interface PaperOrderNative {
  id: string;
  symbol: string;
  side: "buy" | "sell" | string;
  orderType: "market" | "limit" | string;
  qty: number;
  limitPrice?: number | null;
  status: string;
  filledQty: number;
  avgFillPrice?: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PaperFillNative {
  id: string;
  orderId: string;
  symbol: string;
  side: "buy" | "sell" | string;
  qty: number;
  price: number;
  fee: number;
  realizedPnl: number;
  filledAtMs: number;
}

export interface PaperAccountStateNative {
  mode: string;
  cash: number;
  equity: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalFees: number;
  killSwitch: boolean;
  feeBps: number;
  slippageBps: number;
  positions: PaperPositionNative[];
  openOrders: PaperOrderNative[];
  fills: PaperFillNative[];
  updatedAtMs: number;
}

export interface PlacePaperOrderRequestNative {
  symbol: string;
  side: "buy" | "sell";
  orderType: "market" | "limit";
  qty: number;
  limitPrice?: number;
  currentPrice: number;
  tsMs?: number;
}

export interface PaperOrderOutcomeNative {
  order: PaperOrderNative;
  fills: PaperFillNative[];
  state: PaperAccountStateNative;
}

export interface PaperTickOutcomeNative {
  filledCount: number;
  fills: PaperFillNative[];
  state: PaperAccountStateNative;
}

export async function paperGetStateNative(): Promise<PaperAccountStateNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PaperAccountStateNative>("paper_get_state");
}

export async function paperPlaceOrderNative(
  req: PlacePaperOrderRequestNative,
): Promise<PaperOrderOutcomeNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PaperOrderOutcomeNative>("paper_place_order", { req });
}

export async function paperCancelOrderNative(orderId: string): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("paper_cancel_order", { orderId });
}

export async function paperOnTickNative(
  symbol: string,
  bid: number,
  ask: number,
  tsMs: number,
): Promise<PaperTickOutcomeNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PaperTickOutcomeNative>("paper_on_tick", { symbol, bid, ask, tsMs });
}

export async function paperFlattenPositionNative(
  symbol: string,
  price: number,
  tsMs?: number,
): Promise<PaperAccountStateNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PaperAccountStateNative>("paper_flatten_position", {
    symbol,
    price,
    ...(tsMs !== undefined ? { tsMs } : {}),
  });
}

export async function paperResetAccountNative(initialCash?: number): Promise<PaperAccountStateNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PaperAccountStateNative>("paper_reset_account", {
    ...(initialCash !== undefined ? { initialCash } : {}),
  });
}

export async function paperToggleKillSwitchNative(engaged: boolean): Promise<PaperAccountStateNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<PaperAccountStateNative>("paper_toggle_kill_switch", { engaged });
}

export async function createWorkspaceNative(id: string, name: string): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<unknown>("create_workspace", { id, name });
}

export async function importHistory(
  id: string,
  revision: number,
  input: {
    csv: string;
    sourceName: string;
    symbol: string;
    intervalMs: number;
    tickSize: number;
    quantityStep: number;
  },
): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<unknown>("import_history", { id, revision, input });
}

export async function loadScene(
  id: string,
  first: number,
  count: number,
): Promise<ArchivedBarInput[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ArchivedBarInput[]>("load_scene", { id, first, count });
}

export interface HyperliquidContractNative {
  coin: string;
  symbol: string;
  szDecimals: number;
  tickSize: number;
  quantityStep: number;
  markPrice: number;
  oraclePrice: number;
  prevDayPrice: number;
  dayNtlVlm: number;
  openInterest: number;
  fundingHourly: number;
}

export async function fetchHyperliquidCatalogueNative(): Promise<HyperliquidContractNative[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<HyperliquidContractNative[]>("fetch_hyperliquid_catalogue");
}

export async function fetchHyperliquidBarsNative(
  coin: string,
  interval: string,
  startMs: number,
  endMs: number,
): Promise<ArchivedBarInput[] | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ArchivedBarInput[]>("fetch_hyperliquid_bars", {
    coin,
    interval,
    startMs,
    endMs,
  });
}

export type ScreenerSortField =
  | "volume24hUsd"
  | "change24hPct"
  | "openInterestUsd"
  | "fundingAprPct"
  | "absFundingApr"
  | "rsi14"
  | "relVolume"
  | "price";

export interface ScreenerFilterNative {
  search?: string;
  venue?: string;
  minVolumeUsd?: number;
  minOiUsd?: number;
  minAbsFundingApr?: number;
  rsiMin?: number;
  rsiMax?: number;
  signal?: string;
  sortBy?: ScreenerSortField;
  descending?: boolean;
  limit?: number;
}

export interface ScreenerRowNative {
  venue: string;
  symbol: string;
  price: number;
  change24hPct: number;
  volume24hUsd: number;
  openInterestUsd?: number | null;
  fundingAprPct?: number | null;
  rsi14?: number | null;
  ema20?: number | null;
  ema50?: number | null;
  atr14Pct?: number | null;
  relVolume?: number | null;
  trend: string;
  signal: string;
}

export interface ScreenerResponseNative {
  rows: ScreenerRowNative[];
  scannedCount: number;
  matchedCount: number;
  computeUs: number;
  threadsUsed: number;
  venuesOk: string[];
  warnings: string[];
}

export async function screenMarketsNative(
  venues: string[],
  filter: ScreenerFilterNative,
): Promise<ScreenerResponseNative | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<ScreenerResponseNative>("screen_markets_native", { venues, filter });
}
