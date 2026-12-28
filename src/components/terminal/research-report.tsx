"use client";
import { useEffect, useMemo, useState } from "react";
import { recoverResearchDrafts, useResearch } from "@/stores/research";
import { useWorkspaceDock } from "./docking/workspace-dock-controller";
import { helper } from "@/lib/local-research/client";
import { getDraftStorageStatus } from "@/lib/local-research/drafts";
import { IS_DESKTOP_EXPORT, isTauriRuntime, saveExportFile } from "@/lib/desktop/runtime";
import { isSampleResultId } from "@/lib/workspaces/sample-workspace";
import type { ResearchResult, ResearchTrade } from "@/lib/local-research/contracts";
import { researchEvidence } from "@/lib/local-research/evidence";
const number = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
const percent = (value: number) => `${number(value * 100)}%`;
const date = (value: number) => new Date(value).toISOString().slice(0, 16).replace("T", " ");

interface StationaryMonteCarloPayload {
  method?: string;
  seed?: number;
  simulations?: number;
  observations?: number;
  horizon?: number;
  horizonUnit?: string;
  blockLength?: number | null;
  initialCapital?: number;
  drawdownThreshold?: number;
  drawdownThresholdFrequency?: number;
  lossFrequency?: number;
  excessReturnInterval?: [number, number] | null;
  blockSensitivity?: { blockLength: number; lossFrequency?: number; excessReturnInterval?: [number, number] | null; reason?: string }[];
  bands?: { step: number; lower: number; median: number; upper: number }[];
  samplePaths?: number[][];
  endingEquity?: number[];
  maxDrawdowns?: number[];
  limitations?: string;
}

export function ResearchReport() {
  const dock = useWorkspaceDock();
  const { result, job, archived, analyses, reportTab: tab, error, helperFeatures } = useResearch();
  const visibleEquity = useMemo(() => result?.equity.filter(p => p.time >= (result.config.evaluationFrom ?? result.config.from)) ?? [], [result]);
  const dailyCount = result?.dailyReturns?.length ?? 0;
  const recommendedBlock = Math.max(1, Math.round(Math.max(1, dailyCount) ** (1 / 3)));
  const [seed, setSeed] = useState(42), [simulations, setSimulations] = useState(1000);
  const [mcMethod, setMcMethod] = useState<"stationary_daily" | "iid_trades">("iid_trades");
  const [blockLength, setBlockLength] = useState<number>(recommendedBlock);
  const [importMessage, setImportMessage] = useState("");
  const [desktopApp, setDesktopApp] = useState(IS_DESKTOP_EXPORT);
  const busy = Boolean(job && !["complete", "failed", "cancelled"].includes(job.stage));
  useEffect(() => {
    setBlockLength(Math.max(1, Math.round(Math.max(1, dailyCount) ** (1 / 3))));
  }, [result?.id, dailyCount]);
  useEffect(() => {
    const isDesktop = IS_DESKTOP_EXPORT || isTauriRuntime();
    if (isDesktop) setDesktopApp(true);
    if (!isDesktop || useResearch.getState().connection !== "unchecked") return;
    let active = true;
    void (async () => {
      try { await recoverResearchDrafts(); } catch { /* Preserve unread storage and still allow engine inspection. */ }
      if (!active || useResearch.getState().connection !== "unchecked") return;
      if (getDraftStorageStatus() === "ready") await useResearch.getState().connect();
    })();
    return () => { active = false; };
  }, []);
  const exportResult = () => {
    if (!result) return;
    const filename = `zterminal-${result.id}.json`;
    const serialized = JSON.stringify(result);
    void saveExportFile(filename, serialized).then(saved => {
      if (saved !== null) return;
      const url = URL.createObjectURL(new Blob([serialized], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }).catch(err => useResearch.setState({ error: err instanceof Error ? err.message : String(err) }));
  };
  const sample = isSampleResultId(result?.id);
  const healthAnalysis = useMemo(() => {
    if (!result) return undefined;
    return [...analyses].reverse().find(a => a.kind === "health" && a.parentHash === result.resultHash);
  }, [analyses, result]);
  const healthPayload = healthAnalysis?.payload as { risk?: string; score?: number | null; reasons?: string[]; limitations?: string; walkForward?: unknown[]; monteCarloMethod?: string; monteCarlo?: { lossFrequency?: number; simulations?: number; seed?: number } } | undefined;
  const stationaryAnalysis = useMemo(() => {
    if (!result) return undefined;
    return [...analyses].reverse().find(a => a.kind === "monte_carlo" && a.parentHash === result.resultHash && (a.payload as StationaryMonteCarloPayload | undefined)?.method === "stationary_daily");
  }, [analyses, result]);
  const stationaryPayload = stationaryAnalysis?.payload as StationaryMonteCarloPayload | undefined;
  const canRunStationary = dailyCount >= 60 && helperFeatures.includes("research_analyses_v1");

  return <div className="zt-research-report">
    <header className="zt-report-toolbar"><select aria-label="Open archived backtest" value={result?.id ?? ""} onChange={e => { if (e.target.value) void useResearch.getState().openResult(e.target.value); }}><option value="">Local archive…</option>{archived.map(p => <option key={p.id} value={p.id}>{p.name} / {date(p.created)}</option>)}</select><button onClick={exportResult} disabled={!result}>Export JSON + data</button><label className="zt-report-import">Import<input type="file" accept=".json,application/json" onChange={async e => {
      const file = e.target.files?.[0]; if (!file) return;
      try { if (file.size > 32_000_000) throw new Error("Import limit: 32 MB."); const payload = JSON.parse(await file.text()); if (payload.version === 1 && payload.resultHash) { const { id } = await helper.importResult(payload); await useResearch.getState().connect(); await useResearch.getState().openResult(id); setImportMessage("Verified envelope imported. No source was executed."); } else { const imported = await helper.importLegacy(payload); setImportMessage(imported.reason); } } catch (error) { setImportMessage((error as Error).message); } finally { e.target.value = ""; }
    }} /></label></header>
    <nav className="zt-report-tabs" aria-label="Research report views">{["Overview", "Performance", "Trades", "Risk", "Monte Carlo", "Logs"].map(value => <button key={value} aria-current={tab === value ? "page" : undefined} onClick={() => useResearch.setState({ reportTab: value as typeof tab })}>{value}</button>)}</nav>
    {busy && <div className="zt-report-run-status" role="status">{job!.stage.replaceAll("_", " ")} <button onClick={() => useResearch.getState().cancel()}>Cancel run</button><span>Historical-data download and first initialization are separate from cached execution. Direct vectorbt imports may compile kernels on first use.</span></div>}
    {importMessage && <p className="px-4 py-2 text-xs" role="status">{importMessage}</p>}
    <div className="zt-report-content">{error && !sample && <p role="alert" className="zt-report-error">{error}</p>}
      {!result ? <div className="zt-report-empty"><span>WRITE → BACKTEST → INSPECT</span><h3>A report starts with a testable idea.</h3><p>{desktopApp ? "Write Python in Strategy Developer and run a backtest locally on your CPU against a complete historical dataset. Zero server compute is used; successful runs archive their source, data, and assumptions locally." : "Write Python in the connected editor, pair the local Helper, and run a test against a complete historical dataset. Successful runs retain their source, data and assumptions."}</p>{error && <p role="alert">{error}</p>}<button onClick={() => dock.openPanel("strategy")}>Open strategy editor →</button></div> : <>
        {sample && (
          <div className="zt-sample-banner" role="note">
            <b>SAMPLE DATA · EXAMPLE RESULT</b>
            <span>Computed by the ZTerminal Python engine on 128 synthetic hourly candles. Not live exchange history and not a forecast.</span>
          </div>
        )}
        <div className="zt-report-identity"><strong>{result.name}</strong><span>{result.dataset.provider} / {result.dataset.symbol} / {result.dataset.timeframe}</span><span>{date(result.dataset.from)} — {date(result.dataset.to)} UTC (end exclusive)</span><span>Historical simulation · not live execution</span></div>
        <ReportExecutiveSummary
          result={result}
          healthPayload={healthPayload}
          onInspectTrades={() => useResearch.setState({ reportTab: "Trades" })}
          onViewChart={() => {
            useResearch.setState({ chartResult: result, selectedTrade: result.trades[0]?.id ?? null });
            dock.focusPanel("chart");
          }}
        />
        {tab === "Overview" && <>
          <Metrics result={result} keys={["totalReturn", "netProfit", "maxDrawdown", "totalTrades", "winRate", "profitFactor", "exposure", "openTrades"]} />
          <SeriesPlot label="Account equity and passive price benchmark" series={[{ values: visibleEquity.map(p => p.equity), color: "#9ac7e5", name: "Equity" }, { values: visibleEquity.map(p => p.benchmark), color: "#788c9e", name: "Benchmark (captured cost model)" }]} />
          <ul className="zt-report-observations">{result.observations.map(p => <li key={p}>{p}</li>)}</ul>
          {(result.config.autoValidation || healthAnalysis) && <StrategyHealth result={result} busy={busy} />}
          <details>
            <summary>Execution assumptions, data coverage &amp; SHA-256 provenance</summary>
            <RunEvidence result={result} />
            <Provenance result={result} />
          </details>
        </>}
        {tab === "Performance" && <><Metrics result={result} keys={["totalReturn", "cagr", "sharpe", "sortino", "profitFactor", "expectancy", "averageWinner", "averageLoser", "consecutiveWins", "consecutiveLosses"]} /><SeriesPlot label="Equity" series={[{ values: visibleEquity.map(p => p.equity), color: "#9ac7e5", name: "Quote-currency equity" }]} /><Histogram label="Closed-trade P&L distribution" values={result.trades.filter(p => p.status === "closed").map(p => p.pnl)} />{result.dataset.to - result.dataset.from >= 28 * 86400000 && <div className="zt-monthly">{result.monthly.map(p => <span key={p.period}>{p.period}<b>{p.return == null ? "Unavailable" : percent(p.return)}</b></span>)}</div>}</>}
        {tab === "Trades" && <TradeList trades={result.trades} result={result} />}
        {tab === "Risk" && <><Metrics result={result} keys={["maxDrawdown", "exposure", "volatility", "downsideVolatility", "sharpe", "sortino", "calmar", "openTrades"]} /><SeriesPlot label="Drawdown from peak equity" series={[{ values: visibleEquity.map(p => -p.drawdown * 100), color: "#c48491", name: "Drawdown (%)" }]} /><div className="zt-drawdown-list">{result.drawdowns.slice(0, 100).map((p, i) => <p key={i}>{date(p.start)} → {p.recovery ? date(p.recovery) : "Unrecovered"}<b>{percent(p.depth)}</b><span>{number(p.durationMs / 86400000)} days</span></p>)}</div><p className="text-xs text-muted-foreground">Price-based, unlevered simulation. Funding, liquidation, margin and market impact are not modeled.</p></>}
        {tab === "Monte Carlo" && (
          <>
            <div className="zt-mc-method-toggle" role="tablist" aria-label="Bootstrap method">
              <button type="button" role="tab" aria-selected={mcMethod === "iid_trades"} onClick={() => setMcMethod("iid_trades")}>IID Closed-Trade Bootstrap</button>
              <button type="button" role="tab" aria-selected={mcMethod === "stationary_daily"} onClick={() => setMcMethod("stationary_daily")}>Stationary Daily Block Bootstrap</button>
            </div>
            {mcMethod === "iid_trades" ? (
              <>
                <p className="zt-method-note">Resamples closed-trade account returns independently with replacement and compounds them from initial capital. Conditional on the observed sample and independence assumption; not a forecast.</p>
                <div className="zt-monte-controls">
                  <label>Seed<input type="number" min={0} max={4294967295} value={seed} onChange={e => setSeed(Number(e.target.value))} /></label>
                  <label>Paths<input type="number" min={100} max={5000} step={100} value={simulations} onChange={e => setSimulations(Number(e.target.value))} /></label>
                  <button disabled={busy || sample} onClick={() => useResearch.getState().analyze(seed, simulations)}>{sample ? "Precomputed on sample" : "Generate IID bootstrap"}</button>
                </div>
                {result.monteCarlo && (
                  <>
                    <div className="zt-method-note">
                      <strong>IID trade bootstrap</strong> · {result.monteCarlo.observations} closed trades · horizon {result.monteCarlo.observations} trades · {result.monteCarlo.simulations} paths · seed {result.monteCarlo.seed}. Conditional loss frequency: {percent(result.monteCarlo.probabilityOfLoss)}.{result.monteCarlo.observations < 30 && " Small sample (< 30 trades): estimates may be unstable."}
                    </div>
                    <SeriesPlot label="Bootstrap equity percentile bands (5 / 50 / 95%)" series={[{ values: result.monteCarlo.bands.map(p => p.lower), color: "#655376", name: "5th percentile" }, { values: result.monteCarlo.bands.map(p => p.median), color: "#c5a4eb", name: "Median" }, { values: result.monteCarlo.bands.map(p => p.upper), color: "#9882b2", name: "95th percentile" }]} />
                    <SeriesPlot label="Twenty bounded sample paths" showLegend={false} series={result.monteCarlo.samplePaths.slice(0, 20).map((values, index) => ({ values, color: index % 2 ? "#5f536b" : "#766484", name: `Sample ${index + 1}` }))} />
                    <Histogram label="Ending equity distribution" values={result.monteCarlo.endingEquity} />
                    <Histogram label="Maximum drawdown distribution (%)" values={result.monteCarlo.maxDrawdowns.map(p => p * 100)} />
                  </>
                )}
              </>
            ) : (
              <>
                <p className="zt-method-note">Politis &amp; Romano (1994) stationary block bootstrap resamples geometric-length blocks of complete daily account returns (preserving short-range autocorrelation and volatility clustering). Conditional on the historical sample and block length; not a forecast.</p>
                <div className="zt-monte-controls">
                  <label>Seed<input type="number" min={0} max={4294967295} value={seed} onChange={e => setSeed(Number(e.target.value))} /></label>
                  <label>Paths<input type="number" min={100} max={5000} step={100} value={simulations} onChange={e => setSimulations(Number(e.target.value))} /></label>
                  <label>Block (days)<input type="number" min={1} max={Math.max(1, Math.floor(dailyCount / 5))} value={blockLength} onChange={e => setBlockLength(Math.max(1, Math.round(Number(e.target.value))))} /></label>
                  <button
                    disabled={busy || !canRunStationary}
                    onClick={() => void useResearch.getState().researchAnalyze("monte_carlo", { method: "stationary_daily", seed, simulations, blockLength })}
                  >
                    Run block bootstrap
                  </button>
                </div>
                {dailyCount < 60 && (
                  <p className="zt-method-note" role="status">
                    Requires at least 60 complete daily returns (this run has {dailyCount}). Switch to IID Closed-Trade Bootstrap or run over ≥ 60 days.
                  </p>
                )}
                {dailyCount >= 60 && !helperFeatures.includes("research_analyses_v1") && (
                  <p className="zt-method-note" role="status">
                    Connect the local Python engine to run the stationary daily block bootstrap on this machine.
                  </p>
                )}
                {stationaryPayload && (
                  <>
                    <div className="zt-method-note">
                      <strong>Stationary daily block bootstrap</strong> · {stationaryPayload.observations ?? dailyCount} daily returns · horizon {stationaryPayload.horizon ?? dailyCount} {stationaryPayload.horizonUnit ?? "days"} · expected block length {stationaryPayload.blockLength ?? blockLength} days · {stationaryPayload.simulations ?? simulations} paths · seed {stationaryPayload.seed ?? seed}. Conditional loss frequency: {stationaryPayload.lossFrequency == null ? "—" : percent(stationaryPayload.lossFrequency)}.{stationaryPayload.drawdownThresholdFrequency != null && ` Drawdown ≥ ${percent(stationaryPayload.drawdownThreshold ?? 0.2)} frequency: ${percent(stationaryPayload.drawdownThresholdFrequency)}.`}
                      {stationaryPayload.excessReturnInterval && ` Paired benchmark 95% excess return interval: [${percent(stationaryPayload.excessReturnInterval[0])}, ${percent(stationaryPayload.excessReturnInterval[1])}].`}
                    </div>
                    {stationaryPayload.blockSensitivity && stationaryPayload.blockSensitivity.length > 0 && (
                      <div className="zt-mc-sensitivity">
                        <h4>Block-length sensitivity</h4>
                        <table>
                          <thead><tr><th>Block (days)</th><th>Loss frequency</th><th>95% excess return interval</th></tr></thead>
                          <tbody>
                            <tr>
                              <td>{stationaryPayload.blockLength} (base)</td>
                              <td>{stationaryPayload.lossFrequency == null ? "—" : percent(stationaryPayload.lossFrequency)}</td>
                              <td>{stationaryPayload.excessReturnInterval ? `${percent(stationaryPayload.excessReturnInterval[0])} to ${percent(stationaryPayload.excessReturnInterval[1])}` : "—"}</td>
                            </tr>
                            {stationaryPayload.blockSensitivity.map(row => (
                              <tr key={row.blockLength}>
                                <td>{row.blockLength}</td>
                                <td>{row.lossFrequency == null ? row.reason ?? "Unavailable" : percent(row.lossFrequency)}</td>
                                <td>{row.excessReturnInterval ? `${percent(row.excessReturnInterval[0])} to ${percent(row.excessReturnInterval[1])}` : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {stationaryPayload.bands && <SeriesPlot label="Block bootstrap equity percentile bands (5 / 50 / 95%)" series={[{ values: stationaryPayload.bands.map(p => p.lower), color: "#655376", name: "5th percentile" }, { values: stationaryPayload.bands.map(p => p.median), color: "#c5a4eb", name: "Median" }, { values: stationaryPayload.bands.map(p => p.upper), color: "#9882b2", name: "95th percentile" }]} />}
                    {stationaryPayload.samplePaths && <SeriesPlot label="Twenty bounded sample paths" showLegend={false} series={stationaryPayload.samplePaths.slice(0, 20).map((values, index) => ({ values, color: index % 2 ? "#5f536b" : "#766484", name: `Sample ${index + 1}` }))} />}
                    {stationaryPayload.endingEquity && <Histogram label="Ending equity distribution" values={stationaryPayload.endingEquity} />}
                    {stationaryPayload.maxDrawdowns && <Histogram label="Maximum drawdown distribution (%)" values={stationaryPayload.maxDrawdowns.map(p => p * 100)} />}
                    {stationaryPayload.limitations && <p className="zt-method-note">{stationaryPayload.limitations}</p>}
                  </>
                )}
              </>
            )}
          </>
        )}
        {tab === "Logs" && <><Provenance result={result} /><pre className="zt-report-log">{result.logs.join("\n") || "No strategy output was logged."}</pre><details><summary>Exact executed Python source</summary><pre className="zt-report-log">{result.source}</pre></details><details><summary>Captured parameters</summary><pre className="zt-report-log">{JSON.stringify(result.params, null, 2)}</pre></details></>}
      </>}
    </div>
  </div>;
}

function ReportExecutiveSummary({
  result,
  healthPayload,
  onInspectTrades,
  onViewChart,
}: {
  result: ResearchResult;
  healthPayload?: { risk?: string; score?: number | null; reasons?: string[] };
  onInspectTrades: () => void;
  onViewChart: () => void;
}) {
  const netReturn = result.metrics.totalReturn?.value;
  const maxDd = result.metrics.maxDrawdown?.value;
  const closedTrades = result.trades.filter(t => t.status === "closed").length;
  const openTrades = result.trades.filter(t => t.status === "open").length;
  const bench = result.metrics.benchmarkReturn?.value;
  const primaryFinding = healthPayload?.reasons?.[0] ?? result.assessment?.reasons?.[0] ?? result.assessment?.label ?? "Review execution assumptions and out-of-sample evidence before drawing conclusions.";
  const findingLabel = healthPayload?.risk ?? result.assessment?.label ?? "Screening pending";

  return (
    <section className="zt-report-summary" aria-label="Executive summary">
      <div className="zt-report-summary-grid">
        <div>
          <dt>Net Return</dt>
          <dd className={netReturn == null ? "" : netReturn >= 0 ? "is-pos" : "is-neg"}>{netReturn == null ? "—" : percent(netReturn)}</dd>
          <small>{bench == null ? "No benchmark" : `Benchmark ${percent(bench)}`}</small>
        </div>
        <div>
          <dt>Max Drawdown</dt>
          <dd>{maxDd == null ? "—" : percent(maxDd)}</dd>
          <small>Peak-to-trough</small>
        </div>
        <div>
          <dt>Trades</dt>
          <dd>{closedTrades + openTrades}</dd>
          <small>{closedTrades} closed · {openTrades} open</small>
        </div>
        <div>
          <dt>Data Coverage</dt>
          <dd>{result.dataset.bars.length.toLocaleString()}</dd>
          <small>{result.dataset.timeframe} bars · {result.dataset.provider}</small>
        </div>
      </div>
      <div className="zt-report-finding">
        <div>
          <span className="zt-report-badge">{findingLabel}</span>
          <p>{primaryFinding}</p>
        </div>
        <div className="zt-report-summary-actions">
          <button type="button" onClick={onInspectTrades}>Inspect trades</button>
          <button type="button" onClick={onViewChart}>View archived chart →</button>
        </div>
      </div>
    </section>
  );
}

function RunEvidence({ result }: { result: ResearchResult }) {
  const evidence = researchEvidence(result);
  return <section aria-label="Captured run evidence" className="zt-method-note">
    <strong>Captured run evidence · {result.dataset.provider} perpetual OHLCV</strong>
    <p>{evidence.coverage}</p><p>{evidence.freshness}</p>
    <p>Scored start {date(result.config.evaluationFrom ?? result.config.from)} UTC → {date(result.quality?.executionTo ?? result.config.to)} UTC (end exclusive). {result.config.evaluationFrom && `Pre-roll retained from ${date(result.config.from)} UTC.`}</p>
    <p>Engine {result.engine.engine ?? "version not recorded"} · Python {result.engine.python} · vectorbt {result.engine.vectorbt} · SDK {result.engine.sdk} · analytics {result.engine.analytics}</p>
    <p>Fees {result.config.feeBps} bps per fill · {result.config.impactModel === "atr_volume_v1" ? "prior ATR / volume impact" : `slippage ${result.config.slippageBps} bps per fill`} · funding {result.config.fundingMode ?? "excluded"} · capital {number(result.config.initialCapital)} quote · allocation {percent(result.config.allocation)} · {result.config.direction} · multiplier {result.config.multiplier} · quantity step {result.config.quantityStep}.</p>
    <p>{evidence.limitations}</p>
    <ul aria-label="Saved execution assumptions">{result.assumptions.map((value, index) => <li key={index}>{value}</li>)}</ul>
  </section>;
}

function StrategyHealth({ result, busy }: { result: ResearchResult; busy: boolean }) {
  const state = useResearch();
  const analysis = [...state.analyses].reverse().find(a => a.kind === "health" && a.parentHash === result.resultHash);
  const payload = analysis?.payload as { risk?: string; score?: number | null; reasons?: string[]; limitations?: string; walkForward?: unknown[]; monteCarloMethod?: string; monteCarlo?: { lossFrequency?: number; simulations?: number; seed?: number } } | undefined;
  return <section className="zt-research-health" aria-label="Strategy health"><h2>Strategy health</h2>
    {!payload ? <p role="status">{busy ? "Checking chronological folds and seeded resampled paths in the background…" : "Checks have not completed. No health score is available."}</p> : <><strong>Overfitting risk: {payload.risk}{payload.score != null ? ` · diagnostic score ${payload.score}/100` : ""}</strong><p>{payload.reasons?.join(". ")}</p>
      <details><summary>What was checked</summary><p>{payload.walkForward?.length ?? 0} chronological folds · {payload.monteCarlo?.simulations ?? 0} resampled paths · method {payload.monteCarloMethod} · seed {payload.monteCarlo?.seed ?? "unavailable"}.{payload.monteCarlo?.lossFrequency != null && ` Modeled loss frequency ${percent(payload.monteCarlo.lossFrequency)}.`}</p><p>{payload.limitations}</p><p>Analysis hash: {analysis?.hash}</p></details></>}
    {!busy && state.helperFeatures.includes("strategy_health_v1") && !isSampleResultId(result.id) && <button onClick={() => void state.researchAnalyze("health")}>{payload ? "Recheck diagnostics" : "Run health checks"}</button>}
  </section>;
}
function Metrics({ result, keys }: { result: ResearchResult; keys: string[] }) {
  const fractions = new Set(["totalReturn", "cagr", "maxDrawdown", "winRate", "exposure", "volatility", "downsideVolatility"]);
  return <dl className="zt-report-metrics">{keys.map(key => { const metric = result.metrics[key]; return <div key={key} title={metric?.reason}><dt>{key.replace(/([A-Z])/g, " $1")}</dt><dd>{metric?.value == null ? "—" : fractions.has(key) ? percent(metric.value) : number(metric.value)}</dd>{metric?.value == null && <small>{metric?.reason ?? "Unavailable"}</small>}</div>; })}</dl>;
}
function Provenance({ result }: { result: ResearchResult }) {
  return <dl className="zt-provenance"><dt>Source SHA-256</dt><dd>{result.sourceHash}</dd><dt>Dataset SHA-256</dt><dd>{result.dataset.hash}</dd><dt>Result SHA-256</dt><dd>{result.resultHash}</dd><dt>Engine</dt><dd>{result.engine.engine ? `engine ${result.engine.engine} / ` : ""}Python {result.engine.python} / vectorbt {result.engine.vectorbt} / SDK {result.engine.sdk} / analytics {result.engine.analytics}</dd><dt>Saved locally</dt><dd>{date(result.createdAt)} UTC · {result.dataset.bars.length.toLocaleString()} complete candles</dd></dl>;
}
function SeriesPlot({ label, series, showLegend = true }: { label: string; series: { name: string; values: number[]; color: string }[]; showLegend?: boolean }) {
  const sampled = useMemo(() => series.map(p => ({ ...p, values: p.values.filter((_, i) => i % Math.max(1, Math.ceil(p.values.length / 800)) === 0 || i === p.values.length - 1) })), [series]);
  const all = sampled.flatMap(p => p.values).filter(Number.isFinite);
  if (all.length < 2) return <p className="zt-method-note">{label}: insufficient observations.</p>;
  const min = Math.min(...all), max = Math.max(...all), range = max - min || 1;
  return <figure className="zt-report-plot"><figcaption>{label}{showLegend && <span>{sampled.map(p => <i key={p.name} style={{ color: p.color }}>{p.name}</i>)}</span>}</figcaption><svg viewBox="0 0 900 180" role="img" aria-label={`${label}. Range ${number(min)} to ${number(max)}.`} preserveAspectRatio="none">{[20, 60, 100, 140].map(y => <line key={y} x1="0" x2="900" y1={y} y2={y} stroke="#282631" strokeWidth=".6" />)}{sampled.map(p => <polyline key={p.name} fill="none" stroke={p.color} strokeWidth={showLegend ? "1.5" : ".75"} opacity={showLegend ? 1 : .55} vectorEffect="non-scaling-stroke" points={p.values.map((v, i) => `${i / Math.max(1, p.values.length - 1) * 900},${160 - (v - min) / range * 140}`).join(" ")} />)}</svg><div className="zt-plot-axis"><span>{number(min)}</span><span>Observation order →</span><span>{number(max)}</span></div></figure>;
}
function Histogram({ label, values }: { label: string; values: number[] }) {
  if (!values.length) return <p className="zt-method-note">{label}: no closed observations.</p>;
  let min = Infinity, max = -Infinity;
  for (const value of values) { if (value < min) min = value; if (value > max) max = value; }
  const span = max - min || 1, bins = Array(20).fill(0) as number[];
  values.forEach(v => bins[Math.min(19, Math.floor((v - min) / span * 20))]++);
  const peak = Math.max(...bins);
  return <figure className="zt-histogram"><figcaption>{label} / {values.length} observations</figcaption><div role="img" aria-label={`${label}: ${number(min)} to ${number(max)}`}>{bins.map((count, i) => <span key={i} title={`${number(min + i / 20 * span)}: ${count}`} style={{ height: `${Math.max(1, count / peak * 100)}%` }} />)}</div><footer>{number(min)} <span>{number(max)}</span></footer></figure>;
}
function TradeList({ trades, result }: { trades: ResearchTrade[]; result: ResearchResult }) {
  const dock = useWorkspaceDock();
  const [offset, setOffset] = useState(0);
  const selected = useResearch(s => s.selectedTrade);
  const start = Math.max(0, Math.floor(offset / 34) - 5), visible = trades.slice(start, start + 30);
  const trade = trades.find(p => p.id === selected);
  return <><p className="zt-method-note">Select a trade to jump to its entry and exit fills on this run&apos;s immutable archived chart. Times are UTC. Open trades are marked to the final close.</p><div className="zt-trade-heading"><span>Direction</span><span>Entry / UTC</span><span>Exit / UTC</span><span>P&L</span><span>Return</span></div><div className="zt-trade-scroll" onScroll={e => setOffset(e.currentTarget.scrollTop)} role="table" aria-label="Archived trades" aria-rowcount={trades.length}><div style={{ height: trades.length * 34, position: "relative" }}>{visible.map((p, i) => <button role="row" aria-rowindex={start + i + 1} aria-selected={p.id === selected} key={p.id} className={`zt-trade-row ${p.id === selected ? "is-selected" : ""}`} style={{ top: (start + i) * 34 }} onClick={() => { useResearch.setState({ chartResult: result, selectedTrade: p.id }); dock.focusPanel("chart"); }}><span role="cell">{p.side}</span><span role="cell">{date(p.entryTime)}</span><span role="cell">{p.exitTime ? date(p.exitTime) : "Open"}</span><span role="cell">{number(p.pnl)}</span><span role="cell">{percent(p.return)}</span></button>)}</div></div>{trade && <p className="zt-method-note">Entry {number(trade.entryPrice)} / exit or mark {number(trade.exitPrice)} / quantity {number(trade.quantity)} / multiplier {result.config.multiplier} / fees {number(trade.fees)} / account return {trade.accountReturn == null ? "Unavailable (nonpositive prior equity)" : percent(trade.accountReturn)}</p>}</>;
}
