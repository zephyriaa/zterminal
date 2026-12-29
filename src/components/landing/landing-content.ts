export type ProductCapture = {
  src: string;
  mobileSrc?: string;
  width: number;
  height: number;
  alt: string;
  label: string;
  context: string;
};

// Actual application captures; provenance is recorded in docs/landing-redesign.md.
export const captures = {
  desktopSample: {
    src: "/landing/desktop-sample-workspace-021.png",
    width: 1440,
    height: 900,
    alt: "ZTerminal 0.2.1 Linux desktop preview showing the offline BTC/USDT synthetic sample workspace beside the executive-first research report summary",
    label: "Offline sample workspace",
    context: "Synthetic sample · 128h BTC/USDT · Not live performance",
  },
  desktopTrade: {
    src: "/landing/desktop-trade-inspection-021.png",
    width: 1440,
    height: 900,
    alt: "ZTerminal Linux desktop inspecting Trade 1/5 entry at 101.51 and exit at 100.45 on its immutable archived chart",
    label: "Trade-to-chart fill inspection",
    context: "Synthetic sample · Entry 101.51 → Exit 100.45 · Not live execution",
  },
  canvas: {
    src: "/landing/research-canvas-ee09e733.webp",
    mobileSrc: "/landing/research-market-detail-0e354e39.webp",
    width: 900,
    height: 1062,
    alt: "Detail of the actual archived BTC/USDT chart with hourly timeframe, drawing tools, moving averages, and volume",
    label: "Market canvas & studies",
    context: "Archived BTC/USDT · 1h · Historical context",
  },
  workspace: {
    src: "/landing/research-workspace-040b4ada.webp",
    mobileSrc: "/landing/research-workspace-detail-0e354e39.webp",
    width: 1600,
    height: 920,
    alt: "Actual ZTerminal workspace with an archived BTC/USDT chart beside the Python strategy editor and connected local research Helper",
    label: "BTC/USDT · 1h Research Workspace",
    context: "Actual workspace · Archived Gate BTC/USDT 1h · 2,160 closed bars",
  },
  market: {
    src: "/landing/research-market-35361d77.webp",
    mobileSrc: "/landing/research-market-detail-0e354e39.webp",
    width: 1600,
    height: 920,
    alt: "ZTerminal archived BTC/USDT hourly chart beside performance analysis from a real local educational backtest",
    label: "01 · Market observation",
    context: "Archived BTC/USDT · 1h · 2,160 closed bars",
  },
  strategy: {
    src: "/landing/research-strategy-040b4ada.webp",
    mobileSrc: "/landing/research-strategy-detail-96f7c0fe.webp",
    width: 1600,
    height: 920,
    alt: "ZTerminal Python Strategy Developer with an educational moving-average crossover and local research controls",
    label: "02 · Python strategy",
    context: "Standard Python · Paired local compute",
  },
  assumptions: {
    src: "/landing/research-assumptions-bba7b115.webp",
    mobileSrc: "/landing/research-assumptions-detail-741862c8.webp",
    width: 1600,
    height: 920,
    alt: "Actual ZTerminal backtest configuration with explicit fees, slippage, cash allocation, direction, and verified instrument units",
    label: "03 · Execution assumptions",
    context: "Fees 10 bps · Slippage 5 bps · Next-open fills",
  },
  report: {
    src: "/landing/research-report-35361d77.webp",
    mobileSrc: "/landing/research-report-detail-32aca238.webp",
    width: 1600,
    height: 920,
    alt: "ZTerminal performance report with actual metrics, equity curve, and trade distribution from an educational local backtest",
    label: "04 · Research report",
    context: "Archived simulation · Not a forecast",
  },
  provenance: {
    src: "/landing/research-provenance-9ba85573.webp",
    mobileSrc: "/landing/research-provenance-detail-aeef0fbd.webp",
    width: 1600,
    height: 920,
    alt: "ZTerminal archived research logs showing source, dataset and result hashes, engine versions, and captured execution assumptions",
    label: "05 · Archived provenance",
    context: "Source + dataset + result SHA-256 · Stored locally",
  },
} satisfies Record<string, ProductCapture>;

export const researchSteps = [
  {
    id: "observe",
    label: "Observe",
    stageTag: "BTC/USDT · 1H · SPOT & PERP CONTEXT",
    title: "Start with the market.",
    description:
      "Price, volume, moving averages, and order-flow context share one canvas. Isolate a breakout or regime shift without losing the broader structure.",
    detail: "Charts · indicators · order flow",
    capture: captures.market,
  },
  {
    id: "express",
    label: "Express",
    stageTag: "MOVING_AVERAGE.PY · ZTERMINAL SDK",
    title: "Give the idea a rule.",
    description:
      "Translate the observation straight into standard Python beside the exact chart you were inspecting. No proprietary language or black-box compiler.",
    detail: "Python 3.12+ · local execution",
    capture: captures.strategy,
  },
  {
    id: "test",
    label: "Test",
    stageTag: "FEES 10 BPS · SLIPPAGE 5 BPS · NEXT-OPEN",
    title: "Make assumptions visible.",
    description:
      "Declare the historical window, fees, slippage, allocation, and verified contract units before Run. Every simulation carries its exact assumptions forward.",
    detail: "Historical data · explicit friction",
    capture: captures.assumptions,
  },
  {
    id: "inspect",
    label: "Inspect",
    stageTag: "0.85% RETURN · SHARPE 0.94 · 49 TRADES",
    title: "Read beyond the return.",
    description:
      "Scrutinize equity curvature, Sortino, profit factor, closed-trade P&L distribution, and bootstrap resampling before trusting a single headline number.",
    detail: "Trades · drawdown · Monte Carlo",
    capture: captures.report,
  },
  {
    id: "refine",
    label: "Refine",
    stageTag: "2,160 / 2,160 BARS · SHA-256 ARCHIVE",
    title: "Keep the evidence intact.",
    description:
      "Source code, dataset identity, engine version, and result hashes stay archived locally so every later refresh or experiment stays attributable.",
    detail: "Immutable snapshot · local archive",
    capture: captures.provenance,
  },
] as const;

export const sampleTrades = [
  {
    id: "trade-1",
    index: "1/5",
    side: "LONG",
    entryTime: "2025-01-01 15:00 UTC",
    exitTime: "2025-01-01 16:00 UTC",
    entryPrice: "101.51",
    exitPrice: "100.45",
    pnl: "-12.42",
    returnPct: "-1.24%",
    positive: false,
    note: "Shown in capture — entry at 101.51 and exit at 100.45 anchored on the run's immutable hourly bars.",
  },
  {
    id: "trade-2",
    index: "2/5",
    side: "LONG",
    entryTime: "2025-01-02 07:00 UTC",
    exitTime: "2025-01-02 23:00 UTC",
    entryPrice: "Archived fill",
    exitPrice: "Archived fill",
    pnl: "+10.12",
    returnPct: "+1.01%",
    positive: true,
    note: "Open this run in the workspace or example report to step directly to Trade 2/5 on the archived dataset.",
  },
  {
    id: "trade-3",
    index: "3/5",
    side: "LONG",
    entryTime: "2025-01-03 14:00 UTC",
    exitTime: "2025-01-04 07:00 UTC",
    entryPrice: "Archived fill",
    exitPrice: "Archived fill",
    pnl: "+8.73",
    returnPct: "+0.87%",
    positive: true,
    note: "Every row preserves its dataset hash so a later market refresh never replaces historical fills.",
  },
] as const;
