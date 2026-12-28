import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { createRequire, register } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ZTerminalSessionProvider } from "../src/components/auth/session-provider";
import { ChartToolbar } from "../src/components/terminal/chart-toolbar";

register(`data:text/javascript,${encodeURIComponent(`
  export async function load(url, context, nextLoad) {
    if (url.endsWith(".module.css")) {
      return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, k) => String(k) });" };
    }
    if (url.endsWith(".css")) {
      return { format: "module", shortCircuit: true, source: "export default {};" };
    }
    return nextLoad(url, context);
  }
`)}`);

const require = createRequire(import.meta.url);
const cssProxy = new Proxy({}, { get: (_target, prop) => String(prop) });
require.extensions[".css"] = (mod) => {
  mod.exports = { __esModule: true, default: cssProxy };
};

test("terminal-motion.css honors [data-terminal-motion='reduced'] while preserving ease & press polish", () => {
  const css = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/terminal/terminal-motion.css"),
    "utf-8",
  );
  assert.ok(
    css.includes('body[data-terminal="true"][data-terminal-motion="reduced"]'),
    "terminal-motion.css must handle body[data-terminal=\"true\"][data-terminal-motion=\"reduced\"]",
  );
  assert.ok(css.includes("cubic-bezier(0.23, 1, 0.32, 1)"));
  assert.ok(css.includes("scale(0.98)"));
});

test("ChartToolbar exposes menu ARIA semantics and keyboard navigation", () => {
  const html = renderToStaticMarkup(
    createElement(ChartToolbar, {
      symbol: "BTC / USDT",
      productLabel: "PERPETUAL",
      timeframe: "5m",
      archived: false,
      price: "95,000.00",
      providerLabel: "BINANCE",
      dataStatus: "LIVE",
      chartType: "candles",
      indicatorsOpen: false,
      layout: "1",
      onTimeframe: () => {},
      onChartType: () => {},
      onIndicators: () => {},
      onSettings: () => {},
      onReturnLive: () => {},
      onLayoutChange: () => {},
      onProviderChange: () => {},
    }),
  );
  assert.ok(html.includes('aria-haspopup="menu"'), "ChartToolbar menu triggers must have aria-haspopup=\"menu\"");

  const src = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/terminal/chart-toolbar.tsx"),
    "utf-8",
  );
  assert.ok(src.includes('role="menu"'), "ChartToolbar popovers must use role=\"menu\"");
  assert.ok(src.includes('role="menuitemradio"'), "ChartToolbar menu options must use role=\"menuitemradio\"");
  assert.ok(src.includes("aria-checked"), "ChartToolbar menu options must set aria-checked");
  assert.ok(src.includes("ArrowDown") && src.includes("ArrowUp"), "ChartToolbar menus must support ArrowDown/ArrowUp keyboard nav");
});

test("WorkspaceDashboard and FloatingWorkstationShell render skip-links targeting <main id=...>", async () => {
  const { WorkspaceDashboard } = await import("../src/components/workspaces/dashboard");
  const { FloatingWorkstationShell } = await import("../src/components/terminal/floating-workstation-shell");

  type SessionProps = Parameters<typeof ZTerminalSessionProvider>[0];
  const dashboardHtml = renderToStaticMarkup(
    createElement(ZTerminalSessionProvider, { session: null } as SessionProps, createElement(WorkspaceDashboard)),
  );
  assert.ok(dashboardHtml.includes('href="#workspaces-main"'), "WorkspaceDashboard must render skip-link to #workspaces-main");
  assert.ok(dashboardHtml.includes('id="workspaces-main"'), "WorkspaceDashboard <main> must have id=\"workspaces-main\"");

  const shellHtml = renderToStaticMarkup(
    createElement(ZTerminalSessionProvider, { session: null } as SessionProps, createElement(FloatingWorkstationShell)),
  );
  assert.ok(shellHtml.includes('href="#workspace-main"'), "FloatingWorkstationShell must render skip-link to #workspace-main");
  assert.ok(shellHtml.includes('id="workspace-main"'), "FloatingWorkstationShell <main> must have id=\"workspace-main\"");
});

test("terminal CSS keeps >= 10px micro-labels, >= 4.5:1 muted text hexes, and unified row depth bars", () => {
  const globalsLines = fs.readFileSync(path.resolve(process.cwd(), "src/app/globals.css"), "utf-8").split("\n");
  const sub10px: string[] = [];
  const lowContrast: string[] = [];
  const bannedLowContrast = new Set(["#657590", "#65738b", "#81748f", "#64748b"]);

  for (let i = 921; i < Math.min(1658, globalsLines.length); i++) {
    const line = globalsLines[i];
    for (const match of line.matchAll(/(?:font-size:\s*|font:[^;]*?\b)(\d+(?:\.\d+)?)px\b/g)) {
      if (parseFloat(match[1]) < 10) {
        sub10px.push(`globals.css:${i + 1} (${match[0]})`);
      }
    }
    for (const match of line.matchAll(/color:\s*(#[0-9a-fA-F]{3,6})/g)) {
      if (bannedLowContrast.has(match[1].toLowerCase())) {
        lowContrast.push(`globals.css:${i + 1} (${match[1]})`);
      }
    }
  }
  assert.deepEqual(sub10px, [], `Sub-10px fonts remain in globals.css: ${sub10px.join(", ")}`);
  assert.deepEqual(lowContrast, [], `Low-contrast hexes remain in globals.css: ${lowContrast.join(", ")}`);

  const toolbarSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/terminal/chart-toolbar.tsx"), "utf-8");
  assert.ok(!toolbarSrc.includes("text-[8px]"), "chart-toolbar.tsx must not use text-[8px]");

  const glassCss = fs.readFileSync(path.resolve(process.cwd(), "src/components/terminal/terminal-glass.css"), "utf-8");
  assert.ok(!/font-size:\s*9px\b/.test(glassCss), "terminal-glass.css must not use font-size: 9px");
  assert.ok(
    glassCss.includes(".zt-orderbook tbody tr.zt-ob-row.is-bid {") &&
      glassCss.includes(".zt-orderbook tbody tr.zt-ob-row.is-ask {"),
    "terminal-glass.css must apply --ob-depth gradient to tr.zt-ob-row rather than repeating per <td>",
  );
});
