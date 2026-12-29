import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const CHROMIUM_FALLBACK =
  "/home/aykhank/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell";

function parseArgs(argv) {
  const opts = {
    url: "http://127.0.0.1:3000",
    cold: 20,
    warm: 20,
    out: "artifacts/benchmarks/latest.json",
    ignoreOrigins: new Set(),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--smoke") {
      opts.cold = 3;
      opts.warm = 3;
    } else if (arg === "--url" && argv[i + 1]) {
      opts.url = argv[++i].replace(/\/$/, "");
    } else if (arg === "--cold" && argv[i + 1]) {
      opts.cold = Math.max(1, Number(argv[++i]));
    } else if (arg === "--warm" && argv[i + 1]) {
      opts.warm = Math.max(0, Number(argv[++i]));
    } else if (arg === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (arg === "--ignore-origin" && argv[i + 1]) {
      opts.ignoreOrigins.add(new URL(argv[++i]).origin);
    }
  }
  return opts;
}

function stats(values) {
  if (!values.length) return { count: 0, min: null, p50: null, p95: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = q => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(2)),
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function getCommitSha() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function measureLanding(context, baseUrl) {
  const page = await context.newPage();
  const jsEncoded = { total: 0 };
  const jsDecoded = { total: 0 };
  page.on("response", async response => {
    if (!response.url().startsWith(baseUrl)) return;
    if (response.request().resourceType() !== "script") return;
    try {
      const headers = response.headers();
      const len = Number(headers["content-length"]);
      if (Number.isFinite(len) && len > 0) jsEncoded.total += len;
      const body = await response.body();
      jsDecoded.total += body.byteLength;
      if (!Number.isFinite(len) || len <= 0) jsEncoded.total += body.byteLength;
    } catch {
      /* Ignore aborted/redirected responses. */
    }
  });

  await page.addInitScript(() => {
    window.__ztPerf = { lcp: 0, cls: 0 };
    try {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          window.__ztPerf.lcp = entry.startTime;
        }
      }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) window.__ztPerf.cls += entry.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      /* Unsupported observer. */
    }
  });

  await page.goto(baseUrl + "/", { waitUntil: "load", timeout: 60000 });
  await page.waitForTimeout(250);
  const metrics = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const ttfb = nav ? Math.max(0, nav.responseStart - nav.requestStart) : 0;
    return {
      ttfbMs: ttfb,
      lcpMs: window.__ztPerf?.lcp || 0,
      cls: window.__ztPerf?.cls || 0,
    };
  });
  await page.close();
  return {
    ...metrics,
    jsEncodedKiB: jsEncoded.total / 1024,
    jsDecodedKiB: jsDecoded.total / 1024,
  };
}

async function measureOfflineSample(context, baseUrl, ignoreOrigins = new Set()) {
  const page = await context.newPage();
  const baseOrigin = new URL(baseUrl).origin;
  const externalRequests = [];
  let transferredBytes = 0;

  page.on("request", request => {
    const url = request.url();
    if (/^(?:https?|wss?):\/\//.test(url)) {
      try {
        const origin = new URL(url).origin;
        if (origin !== baseOrigin && !(url.startsWith("http") && ignoreOrigins.has(origin))) {
          externalRequests.push(url);
        }
      } catch {
        externalRequests.push(url);
      }
    }
  });
  page.on("websocket", ws => {
    const url = ws.url();
    try {
      if (new URL(url).origin !== baseOrigin) externalRequests.push(`ws:${url}`);
    } catch {
      externalRequests.push(`ws:${url}`);
    }
  });
  page.on("response", async response => {
    if (!response.url().startsWith(baseUrl)) return;
    if (response.request().resourceType() !== "script") return;
    try {
      const len = Number(response.headers()["content-length"]);
      if (Number.isFinite(len) && len > 0) transferredBytes += len;
      else transferredBytes += (await response.body()).byteLength;
    } catch {
      /* Ignore aborted/redirected responses. */
    }
  });

  const startedAt = Date.now();
  await page.goto(baseUrl + "/workspaces?open=sample", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator('[data-testid="workspace-dock"][data-ready="true"]').waitFor({ timeout: 60000 });
  await page.locator('[data-testid="primary-chart"] canvas').first().waitFor({ timeout: 60000 });
  await page.waitForFunction(() => (document.querySelector('[data-testid="primary-chart"] canvas')?.width ?? 0) > 0);
  const readyMs = Date.now() - startedAt;

  // Settle briefly to catch any delayed background polling or socket attempts.
  await page.waitForTimeout(800);
  await page.close();
  return {
    readyMs,
    jsTransferredKiB: transferredBytes / 1024,
    externalRequestCount: externalRequests.length,
    externalRequests,
  };
}

async function measureFourChartRaf(context, baseUrl) {
  const page = await context.newPage();
  await page.goto(baseUrl + "/workspaces?open=sample", { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator('[data-testid="workspace-dock"][data-ready="true"]').waitFor({ timeout: 60000 });
  await page.locator('[data-testid="primary-chart"] canvas').first().waitFor({ timeout: 60000 });

  await page.locator('button[title^="Multi-Chart Layout Grid"]').click();
  await page.getByRole("menuitemradio", { name: "4 Charts (2x2 Quad)", exact: true }).click();
  await page.waitForTimeout(400);

  const intervals = await page.evaluate(
    () =>
      new Promise(resolve => {
        const deltas = [];
        let last = null;
        const tick = now => {
          if (last !== null) deltas.push(now - last);
          last = now;
          if (deltas.length < 120) requestAnimationFrame(tick);
          else resolve(deltas);
        };
        requestAnimationFrame(tick);
      }),
  );

  // Restore single chart and wait for IndexedDB flush so subsequent runs start clean.
  try {
    await page.locator('button[title^="Multi-Chart Layout Grid"]').click();
    await page.getByRole("menuitemradio", { name: "Single (1)", exact: true }).click();
    await page.waitForTimeout(350);
  } catch {
    /* Non-fatal cleanup. */
  }
  await page.close();
  const s = stats(intervals);
  return { p50Ms: s.p50 ?? 0, p95Ms: s.p95 ?? 0 };
}

async function runSuite(label, browser, opts, warmContext) {
  const trials = warmContext ? opts.warm : opts.cold;
  const landingTtfb = [];
  const landingLcp = [];
  const landingCls = [];
  const landingJsEnc = [];
  const landingJsDec = [];
  const sampleReady = [];
  const sampleJs = [];
  const sampleExternal = [];
  const fourP50 = [];
  const fourP95 = [];

  for (let i = 0; i < trials; i++) {
    const landingCtx = warmContext ?? (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" }));
    try {
      const landing = await measureLanding(landingCtx, opts.url);
      landingTtfb.push(landing.ttfbMs);
      landingLcp.push(landing.lcpMs);
      landingCls.push(landing.cls);
      landingJsEnc.push(landing.jsEncodedKiB);
      landingJsDec.push(landing.jsDecodedKiB);
    } finally {
      if (!warmContext) await landingCtx.close();
    }

    const sampleCtx = warmContext ?? (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" }));
    try {
      const sample = await measureOfflineSample(sampleCtx, opts.url, opts.ignoreOrigins);
      sampleReady.push(sample.readyMs);
      sampleJs.push(sample.jsTransferredKiB);
      sampleExternal.push(sample.externalRequestCount);
      assert.equal(
        sample.externalRequestCount,
        0,
        `Offline sample (${label} trial ${i + 1}) made unexpected external requests: ${sample.externalRequests.join(", ")}`,
      );

      const four = await measureFourChartRaf(sampleCtx, opts.url);
      fourP50.push(four.p50Ms);
      fourP95.push(four.p95Ms);
    } finally {
      if (!warmContext) await sampleCtx.close();
    }
  }

  return {
    trials,
    landing: {
      ttfbMs: stats(landingTtfb),
      lcpMs: stats(landingLcp),
      cls: stats(landingCls),
      jsEncodedKiB: stats(landingJsEnc),
      jsDecodedKiB: stats(landingJsDec),
    },
    offlineSample: {
      readyMs: stats(sampleReady),
      jsTransferredKiB: stats(sampleJs),
      externalRequests: stats(sampleExternal),
    },
    fourChartSession: {
      frameP50Ms: stats(fourP50),
      frameP95Ms: stats(fourP95),
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const launchOpts = { headless: true };
  if (fs.existsSync(CHROMIUM_FALLBACK)) launchOpts.executablePath = CHROMIUM_FALLBACK;
  const browser = await chromium.launch(launchOpts);

  try {
    const cold = await runSuite("cold", browser, opts, null);
    let warm = null;
    if (opts.warm > 0) {
      const warmContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
      try {
        // Prime cache once before warm trials.
        await measureLanding(warmContext, opts.url);
        await measureOfflineSample(warmContext, opts.url, opts.ignoreOrigins);
        warm = await runSuite("warm", browser, opts, warmContext);
      } finally {
        await warmContext.close();
      }
    }

    const report = {
      url: opts.url,
      commit: getCommitSha(),
      timestamp: new Date().toISOString(),
      ignoredOrigins: [...opts.ignoreOrigins],
      environment: {
        platform: `${os.platform()} ${os.release()} ${os.arch()}`,
        cpus: os.cpus().length,
        totalMemGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
        chromium: browser.version(),
      },
      cold,
      warm,
    };

    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

    console.log(`\n### ZTerminal Workstation Benchmark (${report.commit} · ${opts.url})`);
    console.log(`| Surface / Metric | Cold (${cold.trials}) p50 / p95 | Warm (${warm?.trials ?? 0}) p50 / p95 |`);
    console.log(`|---|---|---|`);
    console.log(`| Landing TTFB (ms) | ${cold.landing.ttfbMs.p50} / ${cold.landing.ttfbMs.p95} | ${warm?.landing.ttfbMs.p50 ?? "—"} / ${warm?.landing.ttfbMs.p95 ?? "—"} |`);
    console.log(`| Landing LCP (ms) | ${cold.landing.lcpMs.p50} / ${cold.landing.lcpMs.p95} | ${warm?.landing.lcpMs.p50 ?? "—"} / ${warm?.landing.lcpMs.p95 ?? "—"} |`);
    console.log(`| Landing CLS | ${cold.landing.cls.p50} / ${cold.landing.cls.p95} | ${warm?.landing.cls.p50 ?? "—"} / ${warm?.landing.cls.p95 ?? "—"} |`);
    console.log(`| Offline sample ready (ms) | ${cold.offlineSample.readyMs.p50} / ${cold.offlineSample.readyMs.p95} | ${warm?.offlineSample.readyMs.p50 ?? "—"} / ${warm?.offlineSample.readyMs.p95 ?? "—"} |`);
    console.log(`| Offline sample external reqs | ${cold.offlineSample.externalRequests.max} max | ${warm?.offlineSample.externalRequests.max ?? "—"} max |`);
    console.log(`| 4-chart rAF interval p50/p95 (ms) | ${cold.fourChartSession.frameP50Ms.p50} / ${cold.fourChartSession.frameP95Ms.p95} | ${warm?.fourChartSession.frameP50Ms.p50 ?? "—"} / ${warm?.fourChartSession.frameP95Ms.p95 ?? "—"} |`);
    console.log(`\nSaved benchmark report to ${outPath}`);
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
