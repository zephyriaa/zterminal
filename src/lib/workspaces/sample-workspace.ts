import rawExample from "../../../public/research/example-result.json";
import type {
  MonteCarloResult,
  ResearchAnalysis,
  ResearchResult,
  ScriptRecord,
} from "@/lib/local-research/contracts";
import { PANEL_DEFINITIONS } from "@/lib/workspace-dock-layout";
import {
  workspaceSnapshotSchema,
  type WorkspaceRecord,
} from "./model";
import { createWorkspace, getWorkspace, updateWorkspace } from "./storage";

export const SAMPLE_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
export const SAMPLE_WORKSPACE_NAME = "Sample: BTC/USDT SMA Crossover";
export const SAMPLE_RESULT_ID = rawExample.id;
export const SAMPLE_SCRIPT_ID = "sample-ema-crossover";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSampleMonteCarlo(result: ResearchResult, seed = 42, simulations = 500): MonteCarloResult {
  const returns = result.trades
    .filter(trade => trade.status === "closed" && trade.accountReturn != null && Number.isFinite(trade.accountReturn))
    .map(trade => trade.accountReturn as number);
  const initial = result.config.initialCapital;
  const horizon = returns.length;
  const rng = mulberry32(seed);
  const endingEquity: number[] = [];
  const maxDrawdowns: number[] = [];
  const allPaths: number[][] = [];

  for (let s = 0; s < simulations; s++) {
    let eq = initial;
    let peak = initial;
    let maxDd = 0;
    const path = [eq];
    for (let i = 0; i < horizon; i++) {
      const r = returns[Math.floor(rng() * horizon)] ?? 0;
      eq *= 1 + r;
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? (peak - eq) / peak : 0;
      if (dd > maxDd) maxDd = dd;
      path.push(eq);
    }
    endingEquity.push(eq);
    maxDrawdowns.push(maxDd);
    allPaths.push(path);
  }

  const quantile = (sorted: number[], p: number) => {
    if (!sorted.length) return initial;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
    return sorted[idx];
  };

  const bands = Array.from({ length: horizon + 1 }, (_, step) => {
    const col = allPaths.map(p => p[step]).sort((a, b) => a - b);
    return {
      step,
      lower: quantile(col, 0.05),
      median: quantile(col, 0.5),
      upper: quantile(col, 0.95),
    };
  });

  const lossCount = endingEquity.filter(v => v < initial).length;
  return {
    method: "iid_closed_trade_account_returns",
    seed,
    simulations,
    observations: horizon,
    bands,
    samplePaths: allPaths.slice(0, 20),
    endingEquity,
    maxDrawdowns,
    probabilityOfLoss: simulations > 0 ? lossCount / simulations : 0,
    initialCapital: initial,
  };
}

let cachedSampleResult: ResearchResult | null = null;

/** Returns the immutable bundled sample research result (zero network or Python required). */
export function getSampleResearchResult(): ResearchResult {
  if (cachedSampleResult) return cachedSampleResult;
  const parsed = structuredClone(rawExample) as unknown as ResearchResult;
  parsed.name = "Sample · SMA Crossover (128h synthetic)";
  if (parsed.trades.filter(t => t.status === "closed").length >= 2) {
    parsed.monteCarlo = buildSampleMonteCarlo(parsed, 42, 500);
  }
  cachedSampleResult = parsed;
  return cachedSampleResult;
}

export function getSampleHealthAnalysis(): ResearchAnalysis {
  const sample = getSampleResearchResult();
  const closedCount = sample.trades.filter(t => t.status === "closed").length;
  const dailyCount = sample.dailyReturns?.length ?? 0;
  return {
    version: 1,
    id: "sample-health-analysis",
    createdAt: sample.createdAt,
    kind: "health",
    parentId: sample.id,
    parentHash: sample.resultHash,
    hash: sample.evidenceHash ?? sample.resultHash,
    analysisVersion: "1.1.0",
    payload: {
      policy: "diagnostic-screen-v1",
      risk: "Insufficient evidence",
      score: null,
      reasons: [
        `Sample dataset contains only ${closedCount} closed trades and ${dailyCount} complete daily returns (at least 30 closed trades and 60 complete days are required for statistical screening).`,
        "Use this sample workspace to inspect the archived chart, trade fills, assumptions, and SHA-256 provenance without live exchange access.",
      ],
      walkForward: [],
      monteCarloMethod: "iid_trades",
      monteCarlo: sample.monteCarlo
        ? {
            simulations: sample.monteCarlo.simulations,
            seed: sample.monteCarlo.seed,
            lossFrequency: sample.monteCarlo.probabilityOfLoss,
          }
        : undefined,
      limitations:
        "Synthetic demonstration prices only. Not historical exchange performance and not a forecast.",
    },
  };
}

export function getSampleStrategyScript(): ScriptRecord {
  const sample = getSampleResearchResult();
  return {
    id: SAMPLE_SCRIPT_ID,
    name: "Sample · SMA crossover (5/15)",
    kind: "strategy",
    description: "Readable 5/15 rolling arithmetic mean (SMA) crossover matching the bundled 128-hour sample report.",
    source: sample.source,
    savedSource: sample.source,
    localSavedSource: sample.source,
    updatedAt: sample.createdAt,
    revision: 1,
  };
}

const SAMPLE_DOCK_LAYOUT = {
  grid: {
    root: {
      type: "branch",
      data: [
        { type: "leaf", data: { views: ["chart"], activeView: "chart", id: "1" }, size: 760 },
        {
          type: "leaf",
          data: { views: ["research", "strategy"], activeView: "research", id: "2" },
          size: 520,
        },
      ],
      size: 858,
    },
    width: 1280,
    height: 858,
    orientation: "HORIZONTAL",
  },
  panels: Object.fromEntries(
    (["chart", "research", "strategy"] as const).map(id => [
      id,
      { id, contentComponent: PANEL_DEFINITIONS[id].component, title: PANEL_DEFINITIONS[id].title },
    ]),
  ),
  activeGroup: "2",
};

export function createSampleWorkspaceRecord(): WorkspaceRecord {
  const sample = getSampleResearchResult();
  const script = getSampleStrategyScript();
  const snapshot = workspaceSnapshotSchema.parse({
    version: 3,
    revision: 1,
    id: SAMPLE_WORKSPACE_ID,
    name: SAMPLE_WORKSPACE_NAME,
    starter: "research",
    marketProvider: "gateio",
    symbol: "BTCUSDT",
    timeframe: "1h",
    timezone: "UTC",
    createdAt: sample.createdAt,
    view: "research",
    sidebarCollapsed: true,
    layoutLocked: false,
    chartDocuments: [],
    dockLayout: SAMPLE_DOCK_LAYOUT,
    multiChart: {
      layout: "1",
      activePaneIndex: 0,
      syncCrosshairs: true,
      syncSymbol: false,
      panes: Array.from({ length: 4 }, (_, i) => ({
        id: `pane-${i}`,
        symbol: "BTCUSDT",
        timeframe: "1h",
        chartType: "candles",
      })),
    },
    studies: [],
    research: {
      activeId: SAMPLE_SCRIPT_ID,
      config: sample.config as unknown as Record<string, unknown>,
      params: sample.params,
      minimap: false,
    },
  });
  return {
    importedDrafts: { [SAMPLE_SCRIPT_ID]: script },
    snapshot,
    updatedAt: sample.createdAt,
    lastOpenedAt: Date.now(),
    ownerId: null,
    cloudRevision: null,
    dirty: false,
  };
}

/** Idempotently creates the offline sample workspace without overwriting user edits. */
export async function ensureSampleWorkspace(): Promise<WorkspaceRecord> {
  const existing = await getWorkspace(SAMPLE_WORKSPACE_ID);
  if (existing) {
    if (existing.snapshot.name === "Sample: BTC/USDT EMA Crossover") {
      const updated = await updateWorkspace(SAMPLE_WORKSPACE_ID, current => {
        if (!current) return null;
        if (current.snapshot.name !== "Sample: BTC/USDT EMA Crossover") return current;
        return { ...current, snapshot: { ...current.snapshot, name: SAMPLE_WORKSPACE_NAME } };
      });
      return updated ?? existing;
    }
    return existing;
  }
  const created = createSampleWorkspaceRecord();
  await createWorkspace(created.snapshot, created.importedDrafts);
  return (await getWorkspace(SAMPLE_WORKSPACE_ID)) ?? created;
}

export function isSampleResultId(id: string | null | undefined): boolean {
  return Boolean(id && id === SAMPLE_RESULT_ID);
}
