import styles from "@/components/workspaces/dashboard.module.css";
import Link from "next/link";
import example from "../../../../public/research/example-result.json";
import { ExampleReportInteractive } from "./example-report-interactive";

export const metadata = { title: "Example research report — ZTerminal" };
const number = (value: number | null) => value == null ? "Unavailable" : value.toLocaleString("en-US", { maximumFractionDigits: 4 });

export default function ResearchExample() {
  return <div className={styles.page}><main className="mx-auto max-w-4xl space-y-8 px-6 py-12">
    <Link href="/workspaces" className="underline underline-offset-4">Back to workspaces</Link>
    <header className="space-y-3"><h1 className="text-3xl font-semibold">Explore a research report</h1><p className="max-w-prose leading-relaxed text-muted-foreground">This report was computed by the real ZTerminal Python engine using 128 fixed, synthetic candles. It illustrates the workflow. These prices are not exchange history, and this page executes no Python.</p><p className="max-w-prose leading-relaxed text-muted-foreground">The captured contract uses the Gate BTC identifier to exercise the existing engine interface. It does not certify that the example prices occurred in that market.</p></header>
    <section className="space-y-4" aria-labelledby="example-summary"><h2 id="example-summary" className="text-xl font-semibold">Captured results</h2><dl className="grid gap-5 border-y border-border py-5 sm:grid-cols-3"><div><dt className="text-muted-foreground">Total return</dt><dd>{number(example.metrics.totalReturn.value * 100)}%</dd></div><div><dt className="text-muted-foreground">Closed trades</dt><dd>{number(example.metrics.totalTrades.value)}</dd></div><div><dt className="text-muted-foreground">Maximum drawdown</dt><dd>{number(example.metrics.maxDrawdown.value * 100)}%</dd></div></dl><p>Initial capital: {number(example.config.initialCapital)} · Fees: {example.config.feeBps} bps · Slippage: {example.config.slippageBps} bps · Seed: {example.config.strategySeed}</p><p>Completed-bar signals use the captured next-open model. This is hypothetical research, not an execution forecast.</p></section>
    <ExampleReportInteractive trades={example.trades} />
    <section className="space-y-4"><h2 className="text-xl font-semibold">Inspect the evidence</h2><p>Generated with engine {example.engine.engine}, Python {example.engine.python}. Regeneration runs the engine twice and checks that its evidence hashes and trades match.</p><dl className="space-y-2 break-all text-sm"><dt>Source SHA-256</dt><dd className="font-mono">{example.sourceHash}</dd><dt>Dataset SHA-256</dt><dd className="font-mono">{example.dataset.hash}</dd><dt>Reproducibility evidence SHA-256</dt><dd className="font-mono">{example.evidenceHash}</dd><dt>Result SHA-256</dt><dd className="font-mono">{example.resultHash}</dd></dl><p className="text-muted-foreground">Hashes identify these exact inputs and outputs. They are not a publisher signature or proof that a strategy is sound.</p><a href="/research/example-result.json" download className="inline-block rounded-md border border-border px-4 py-2 underline underline-offset-4">Download report, source and dataset</a></section>
    <details className="space-y-3"><summary className="cursor-pointer font-medium">Executed Python source</summary><pre className="overflow-x-auto rounded-md bg-muted p-4 text-sm">{example.source}</pre></details>
    <details className="space-y-3"><summary className="cursor-pointer font-medium">Execution assumptions</summary><ul className="list-disc space-y-2 pl-6">{example.assumptions.map(text => <li key={text}>{text}</li>)}</ul></details>
    <details className="space-y-3"><summary className="cursor-pointer font-medium">Captured configuration</summary><pre className="overflow-x-auto rounded-md bg-muted p-4 text-sm">{JSON.stringify(example.config, null, 2)}</pre></details>
  </main></div>;
}
