"use client";
import Link from "next/link";
import ResearchEditor from "./research-editor-host";
import { type FormEvent, useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Copy, Download, FilePlus2, LoaderCircle, Play, Save, Square, Trash2 } from "lucide-react";
import { recoverResearchDrafts, useResearch } from "@/stores/research";
import { EXAMPLES } from "@/lib/local-research/examples";
import { ResearchSettings } from "./research-settings";
import { getDraftStorageStatus } from "@/lib/local-research/drafts";
import { IS_DESKTOP_EXPORT, isTauriRuntime, saveExportFile } from "@/lib/desktop/runtime";
import { getSampleResearchResult, SAMPLE_SCRIPT_ID } from "@/lib/workspaces/sample-workspace";
import { intervalMs } from "@/lib/local-research/dataset";
type LinuxHelperRelease = { available: boolean; version?: string; format?: string; sha256?: string; bytes?: number };
type HelperRelease = { available: boolean; version?: string; reason?: string; format?: "portable-zip" | "installer"; sha256?: string; bytes?: number; failed?: boolean; linux?: LinuxHelperRelease };

function HelperConnectionPanel({ pairCode, setPairCode }: { pairCode: string; setPairCode: (value: string) => void }) {
  const state = useResearch();
  const [release, setRelease] = useState<HelperRelease | null>(null);
  const [downloadStarted, setDownloadStarted] = useState(false);
  const [releaseAttempt, setReleaseAttempt] = useState(0);
  const connecting = state.connection === "checking";
  const code = pairCode.trim();
  const connected = state.connection === "connected";

  const [desktopApp, setDesktopApp] = useState(IS_DESKTOP_EXPORT);

  useEffect(() => {
    if (isTauriRuntime()) setDesktopApp(true);
  }, []);

  useEffect(() => {
    if (IS_DESKTOP_EXPORT || isTauriRuntime()) return;
    let active = true;
    setRelease(null);
    void fetch("/api/releases/helper", { cache: "no-store", signal: AbortSignal.timeout(10000) })
      .then(async response => {
        const payload = await response.json() as HelperRelease;
        if ((!response.ok && response.status !== 503) || typeof payload.available !== "boolean" || (response.status === 503 && payload.available)) throw new Error("Release request failed");
        if (active) setRelease(payload);
      })
      .catch(() => { if (active) setRelease({ available: false, failed: true }); });
    return () => { active = false; };
  }, [releaseAttempt]);

  const connect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!code || connecting) return;
    await state.connect(code);
    if (useResearch.getState().connection === "connected") setPairCode("");
  };
  const status = desktopApp
    ? connected
      ? { label: "Local Python engine ready", detail: "Backtests, indicators, Monte Carlo, and analyses execute locally on your CPU with zero server resources.", icon: CheckCircle2, tone: "connected" }
      : connecting
        ? { label: "Starting local Python engine", detail: "Launching and pairing the bundled Python engine on 127.0.0.1:47321…", icon: LoaderCircle, tone: "checking" }
        : state.connection === "invalid_code"
          ? { label: "Connection code rejected", detail: "Paste a current code from the local engine pairing file and try again.", icon: CircleAlert, tone: "error" }
          : state.connection === "permission_denied"
            ? { label: "Local network permission needed", detail: "Allow loopback access to 127.0.0.1:47321, then retry.", icon: CircleAlert, tone: "error" }
            : state.connection === "unavailable"
              ? { label: "Local Python engine stopped", detail: "Click Retry connection to start the bundled Python engine on this machine.", icon: CircleAlert, tone: "error" }
              : state.connection === "incompatible"
                ? { label: "Local engine update required", detail: "The running engine on 127.0.0.1:47321 is incompatible with this workbench version.", icon: CircleAlert, tone: "error" }
                : { label: "Local Python engine standby", detail: "Starts automatically on this machine — zero server compute is used.", icon: CircleAlert, tone: "idle" }
    : connected
      ? { label: "ZTerminal Helper connected", detail: "Helper connected. Run will prepare and verify the selected market data.", icon: CheckCircle2, tone: "connected" }
      : connecting
        ? { label: "Connecting to ZTerminal Helper", detail: "Checking the local connection…", icon: LoaderCircle, tone: "checking" }
        : state.connection === "invalid_code"
          ? { label: "Connection code rejected", detail: "Paste a current code from ZTerminal Helper and try again.", icon: CircleAlert, tone: "error" }
        : state.connection === "permission_denied"
            ? { label: "Local network permission needed", detail: "Allow local network access for this site, then retry.", icon: CircleAlert, tone: "error" }
            : state.connection === "unavailable"
              ? { label: "ZTerminal Helper could not be reached", detail: "Open the Helper and try again.", icon: CircleAlert, tone: "error" }
            : state.connection === "incompatible"
              ? { label: "ZTerminal Helper update required", detail: "Install or update to a compatible ZTerminal Helper, then reconnect.", icon: CircleAlert, tone: "error" }
              : { label: "ZTerminal Helper not connected", detail: "Local backtesting is unavailable until the Helper is connected.", icon: CircleAlert, tone: "idle" };
  const StatusIcon = status.icon;
  const pairingForm = <form className="zt-helper-connect-form" onSubmit={connect}><label htmlFor="helper-connection-code">Connection code<span>{desktopApp ? "Optional manual pairing override for the local engine on 127.0.0.1:47321." : "Open ZTerminal Helper on your computer and paste its eight-digit code below."}</span></label><div><input id="helper-connection-code" aria-describedby="helper-connection-help helper-connection-error" placeholder="0000 0000" value={pairCode} inputMode="numeric" autoComplete="one-time-code" maxLength={9} onChange={event => setPairCode(event.target.value.replace(/\D/g, "").slice(0, 8))} disabled={connecting} /><button type="submit" disabled={!/^\d{8}$/.test(code) || connecting}>{connecting ? "Connecting…" : "Connect Helper"}</button></div><p id="helper-connection-help" className="sr-only">Connection codes are used only to pair this session with your local Python engine.</p></form>;
  return <section className="zt-helper-connection" aria-labelledby="helper-connection-title">
    <div className="zt-helper-connection-header"><div><p className="zt-helper-eyebrow">{desktopApp ? "LOCAL ENGINE · ZERO SERVER COMPUTE" : "LOCAL BACKTESTING"}</p><h2 id="helper-connection-title">{desktopApp ? (connected ? "Built-in Python Engine" : "Starting Built-in Python Engine") : (connected ? "ZTerminal Helper" : "ZTerminal Helper required")}</h2></div><div className={`zt-helper-status is-${status.tone}`} role="status" aria-live="polite"><StatusIcon size={13} aria-hidden="true" className={connecting ? "zt-helper-spin" : ""} />{status.label}</div></div>
    <p className="zt-helper-description">{desktopApp ? (connected ? "Backtests, custom indicators, walk-forward validation, and Monte Carlo simulations run locally on your CPU with zero server compute." : "ZTerminal - Linux runs Python backtests and analyses locally on your CPU using the bundled engine (127.0.0.1:47321) — zero server resources are used.") : (connected ? "This browser session can run Python backtests on your computer." : "The Helper runs ZTerminal's local Python backtesting engine and connects it securely to this browser session.")}</p>
    {connected && state.helperVersion && <p className="zt-helper-version">{desktopApp ? `Engine v${state.helperVersion}` : `Helper v${state.helperVersion}`}</p>}
    {!connected && <><div className="zt-helper-download-row">{!desktopApp && (release?.available ? <a className="zt-helper-download" href="/download/helper" onClick={() => setDownloadStarted(true)}><Download size={13} aria-hidden="true" />Download Helper {release.format === "portable-zip" ? "ZIP (Windows)" : "for Windows"}</a> : <button type="button" className="zt-helper-download" disabled><Download size={13} aria-hidden="true" />{release === null ? "Checking Helper release…" : "Windows download unavailable"}</button>)}{!desktopApp && <a className="zt-helper-download" href="/download/helper?platform=linux" onClick={() => setDownloadStarted(true)}><Download size={13} aria-hidden="true" />Download for Linux</a>}<Link className="zt-helper-learn" href="/docs/python-research">Learn more</Link><Link className="zt-helper-learn" href="/research/example" target={desktopApp ? undefined : "_blank"} rel={desktopApp ? undefined : "noopener noreferrer"}>Explore an example report</Link></div>
      <p className="zt-helper-followup" role="status">{desktopApp ? "ZTerminal - Linux automatically launches and pairs the bundled Python engine on 127.0.0.1:47321." : release === null ? "Loading release details…" : release.failed ? "Could not load Windows release metadata. Linux download and connection controls remain available." : !release.available ? release.reason === "HELPER_RELEASE_INCOMPATIBLE" ? "The configured Windows package does not advertise this workbench's required research capabilities. You can still use the Linux build or connect an already installed compatible Helper." : "No verified Windows Helper download is available. You can use the Linux build or connect an already installed compatible Helper." : release.format === "portable-zip" ? "Windows: Extract all → Open ZTerminalResearchHelper.exe. Linux: Extract → run ./install.sh → Open ZTerminal Research Helper." : "Download → Install / Open → Copy Code → Connect."}{downloadStarted && " Download requested; keep the complete package together."}</p>
      {!desktopApp && release?.available && <details className="zt-helper-followup"><summary>Unsigned preview · v{release.version} · Windows ({release.bytes ? Math.ceil(release.bytes / 1048576) + " MB" : "x64"}) / Linux (tar.gz)</summary><p>Windows: No system Python or administrator rights required. Linux: Requires Python 3.12 (installs dependencies via uv or venv via ./install.sh).</p><p className="break-all">Windows SHA-256: {release.sha256}</p>{release.linux?.sha256 && <p className="break-all">Linux SHA-256: {release.linux.sha256}</p>}</details>}
      {!desktopApp && release?.available === false && <button type="button" className="zt-helper-retry" onClick={() => setReleaseAttempt(value => value + 1)}>Retry download check</button>}
      {desktopApp ? <details className="zt-helper-followup"><summary>Manual pairing code (advanced)</summary>{pairingForm}</details> : pairingForm}
      <button type="button" className="zt-helper-retry" onClick={() => void state.connect()} disabled={connecting}>{connecting ? "Starting engine…" : desktopApp ? "Retry local engine" : "Retry connection"}</button></>}
    {connecting && <div className="zt-helper-progress" role="progressbar" aria-label="Local Python engine setup progress"><span /></div>}
    <p className="zt-helper-status-detail">{connecting && state.saveStatus ? state.saveStatus : status.detail}</p>{!connected && state.error && <p id="helper-connection-error" className="zt-helper-error" role="alert">{state.error}</p>}
  </section>;
}

export function ResearchWorkbench() {
  const state = useResearch();
  const script = state.drafts[state.activeId];
  const [pairCode, setPairCode] = useState("");
  const [desktopApp, setDesktopApp] = useState(IS_DESKTOP_EXPORT);
  const [scriptAction, setScriptAction] = useState<"rename" | "copy" | "delete" | null>(null);
  const [name, setName] = useState("");
  const [storageStatus, setStorageStatus] = useState(getDraftStorageStatus);
  const [draftsReady, setDraftsReady] = useState(false);
  const [paramsText, setParamsText] = useState(() => JSON.stringify(state.params));
  const [paramsError, setParamsError] = useState("");
  const busy = state.job && !["complete", "failed", "cancelled"].includes(state.job.stage);
  useEffect(() => {
    if (isTauriRuntime()) setDesktopApp(true);
  }, []);
  useEffect(() => {
    const warn = () => setStorageStatus(getDraftStorageStatus());
    window.addEventListener("zterminal:draft-storage-failed", warn);
    const stopHydration = useResearch.persist.onFinishHydration(current => setParamsText(JSON.stringify(current.params)));
    let active = true;
    void (async () => {
      try { await recoverResearchDrafts(); } catch { /* Preserve unread storage and permit in-memory editing. */ }
      if (!active) return;
      setDraftsReady(true);
      setParamsText(JSON.stringify(useResearch.getState().params));
      // Connecting mutates persisted state; recovery must finish first.
      if (getDraftStorageStatus() === "ready") await useResearch.getState().connect();
    })();
    return () => { active = false; window.removeEventListener("zterminal:draft-storage-failed", warn); stopHydration(); };
  }, []);
  useEffect(() => { if (!draftsReady) return; const timer = setTimeout(() => void useResearch.getState().verifyInstrument(), 500); return () => clearTimeout(timer); }, [draftsReady, state.config.provider, state.config.symbol, state.connection]);
  useEffect(() => { if (!draftsReady || state.connection !== "connected" || !state.helperFeatures.includes("script_inspection_v1")) return; const timer = setTimeout(() => void useResearch.getState().inspectScript(), 450); return () => clearTimeout(timer); }, [draftsReady, state.connection, state.helperFeatures, script?.source, state.params]);
  const exportSource = () => {
    const filename = `${script.name.replace(/[^a-z0-9_-]/gi, "_")}.py`;
    void saveExportFile(filename, script.source).then(saved => {
      if (saved !== null) return;
      const url = URL.createObjectURL(new Blob([script.source], { type: "text/x-python" }));
      const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }).catch(error => useResearch.setState({ error: error instanceof Error ? error.message : String(error) }));
  };
  const exportDrafts = () => {
    const { drafts, activeId, config, params, minimap } = useResearch.getState();
    const serialized = JSON.stringify({ version: 1, state: { drafts, activeId, config, params, minimap } }, null, 2);
    void saveExportFile("zterminal-draft-recovery.json", serialized).then(saved => {
      if (saved !== null) return;
      const url = URL.createObjectURL(new Blob([serialized], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = "zterminal-draft-recovery.json"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }).catch(error => useResearch.setState({ error: error instanceof Error ? error.message : String(error) }));
  };
  if (!draftsReady) return <p role="status">Recovering local research drafts…</p>;
  return <div className="zt-research-workbench">
    <div className="zt-research-files"><select aria-label="Current research artifact" value={state.activeId} onChange={e => state.selectScript(e.target.value)}>{Object.values(state.drafts).sort((a, b) => b.updatedAt - a.updatedAt).map(p => <option key={p.id} value={p.id}>{p.kind === "indicator" ? "ƒ " : "↗ "}{p.name}{p.source !== p.savedSource ? " •" : ""}</option>)}</select><button aria-label="New strategy" title="New strategy" onClick={() => state.createScript()}><FilePlus2 size={14} />S</button><button aria-label="New Python indicator" title="New Python indicator" onClick={() => state.createScript("Untitled indicator", undefined, "indicator")}><FilePlus2 size={14} />ƒ</button><button aria-label="Save artifact" title="Save (Ctrl/Cmd+S)" onClick={() => state.save()} ><Save size={14} /></button><button aria-label="Save As or duplicate artifact" title="Save As / duplicate" onClick={() => { setName(`${script.name} copy`); setScriptAction("copy"); }}><Copy size={14} /></button><button aria-label="Download Python source" title="Export source" onClick={exportSource}><Download size={14} /></button></div>
    <div className="zt-research-script-meta"><button onClick={() => { setName(script.name); setScriptAction("rename"); }}>Rename</button><span>{script.kind === "indicator" ? "Indicator" : "Strategy"} · {script.revision ? `Revision ${script.revision}` : "Unsaved"}</span><span className={`zt-draft-status-pill ${script.source !== (script.localSavedSource ?? script.savedSource) ? "is-dirty" : "is-saved"}`}>{script.source !== (script.localSavedSource ?? script.savedSource) ? "Unsaved changes" : desktopApp ? "Saved locally" : "Snapshot saved"}</span><span>{state.saveStatus}</span><button aria-label="Delete artifact" onClick={() => setScriptAction("delete")}><Trash2 size={12} /></button></div>
    {scriptAction && <form className="zt-research-inline-form" onSubmit={e => { e.preventDefault(); if (scriptAction === "delete") void state.deleteScript(); else void state.save(name, scriptAction === "copy"); setScriptAction(null); }}>
      {scriptAction === "delete" ? <p>Delete “{script.name}”? Archived runs and saved revisions remain in the helper.</p> : <label>Script name<input autoFocus required maxLength={120} value={name} onChange={e => setName(e.target.value)} /></label>}<button type="button" onClick={() => setScriptAction(null)}>Cancel</button><button type="submit">{scriptAction === "delete" ? "Delete script" : "Apply"}</button>
    </form>}
    <div className="zt-research-body"><div className="zt-research-main">
    <HelperConnectionPanel pairCode={pairCode} setPairCode={setPairCode} />
    <div className="zt-research-runbar">
      <button className="zt-backtest-button" aria-describedby={state.connection !== "connected" ? "helper-backtest-unavailable" : undefined} disabled={state.connection !== "connected" && !busy} onClick={() => { if (busy) { void state.cancel(); return; } try { const parsed = JSON.parse(paramsText); if (!parsed || Array.isArray(parsed) || typeof parsed !== "object" || Object.values(parsed).some(value => !["string", "number", "boolean"].includes(typeof value) || typeof value === "number" && !Number.isFinite(value))) throw new Error("Parameters must be a flat object of finite numbers, strings, or booleans."); useResearch.setState({ params: parsed }); setParamsError(""); void state.run(); } catch (error) { setParamsError((error as Error).message); } }}>{busy ? <Square size={12} /> : <Play size={12} />}{busy ? "Cancel" : script.kind === "indicator" ? "Preview + add" : "Run Backtest"}</button>
      {script.id === SAMPLE_SCRIPT_ID && !busy && (
        <>
          <button
            type="button"
            className="rounded border border-[#9ac7e5]/45 bg-[#538bb2]/20 px-2 py-1 text-[11px] font-medium text-[#f1f5f9] hover:bg-[#538bb2]/34 disabled:opacity-50"
            disabled={state.connection !== "connected"}
            data-testid="sample-rerun-frozen-btn"
            onClick={() => {
              const sample = getSampleResearchResult();
              state.configure(sample.config);
              setParamsText(JSON.stringify(sample.params));
              useResearch.setState({ params: sample.params });
              setParamsError("");
              void state.run({ frozenDataset: sample.dataset, frozenInstrument: sample.instrument });
            }}
            title="Re-execute on the bundled immutable 128-bar synthetic sample dataset (bypasses exchange retention limits)"
          >
            Rerun frozen synthetic (128h)
          </button>
          <button
            type="button"
            className="rounded border border-[#344b5f] bg-[#18232d] px-2 py-1 text-[11px] font-medium text-[#c4d2de] hover:border-[#9ac7e5]/45 hover:text-[#f1f5f9] disabled:opacity-50"
            disabled={state.connection !== "connected"}
            data-testid="sample-run-recent-30d-btn"
            onClick={() => {
              const step = intervalMs(state.config.timeframe);
              const to = Math.floor(Date.now() / step) * step;
              state.configure({ from: to - 30 * 86_400_000, to });
              setParamsError("");
              void state.run();
            }}
            title="Switch dates to the last 30 days (within exchange retention) and run against live exchange history"
          >
            Run on recent 30d history
          </button>
        </>
      )}
      <span>{state.config.symbol} / {state.config.timeframe}</span><span>{script.kind === "indicator" ? "Immutable dataset evaluation" : `${state.config.initialCapital.toLocaleString()} quote`}</span>{state.connection !== "connected" && <span id="helper-backtest-unavailable" className="zt-backtest-unavailable">{desktopApp ? "Inspect archived reports anytime; start the local Python engine to rerun." : "Inspect archived reports anytime; connect ZTerminal Helper to rerun."}</span>}
    </div>
    <div className="zt-research-editor-tools"><label>Import .py<input type="file" accept=".py,text/x-python" onChange={async event => { const file = event.target.files?.[0]; if (!file) return; try { if (!file.name.toLowerCase().endsWith(".py") || file.size > 256_000) throw new Error("Choose a UTF-8 .py file up to 256 KB."); const source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); state.createScript(file.name.replace(/\.py$/i, ""), source); } catch (error) { useResearch.setState({ error: (error as Error).message }); } event.target.value = ""; }} /></label><select aria-label="Open educational example" value="" onChange={e => { const example = EXAMPLES.find(p => p.id === e.target.value); if (example) state.createScript(example.name, example.source); }}><option value="">Educational examples…</option>{EXAMPLES.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select><label><input type="checkbox" checked={state.minimap} onChange={e => useResearch.setState({ minimap: e.target.checked })} />Minimap</label><span>Ctrl/⌘ ↵</span></div>
    <div className="zt-research-editor"><ResearchEditor /></div>
    <div className="zt-research-status" aria-live="polite">{busy ? state.job!.stage.replaceAll("_", " ") : state.job?.stage === "complete" ? "Result archived locally" : "Python / ZTerminal SDK v1"}{storageStatus !== "ready" && <p role="alert">{storageStatus === "conflict" ? "Another window changed the saved drafts. Local autosave is paused to preserve both versions." : "Local draft recovery failed. Autosave is paused; existing storage has not been replaced."} Export these drafts before closing or reloading. <button onClick={exportDrafts}>Export all drafts + configuration</button></p>}<p>{desktopApp ? "Drafts, cached datasets, and run archives stay on this machine. Backtests and analyses execute locally on your CPU with zero server compute." : "Drafts stay in this browser. Helper saves and run archives stay on this computer. Offline runs require the Helper, an exact cached dataset, and instrument units already verified in this session; downloads and fresh unit verification need a connection."}</p>{state.error && <p role="alert">{state.error}</p>}{state.diagnostic?.line && <button onClick={() => document.querySelector<HTMLElement>(".monaco-editor [role=textbox], textarea[aria-label=\"Python strategy editor (plain text)\"]")?.focus()}>Inspect line {state.diagnostic.line}</button>}</div>
    </div><ResearchSettings paramsText={paramsText} setParamsText={setParamsText} paramsError={paramsError} setParamsError={setParamsError} /></div>
  </div>;
}
