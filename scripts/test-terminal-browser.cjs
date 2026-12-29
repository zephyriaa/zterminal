const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const REQUIRED_ORDERFLOW_PANELS = ['chart', 'orderbook'];

async function readIndexedDbWorkspace(page, workspaceId) {
  return page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('zterminal-workspaces', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readonly');
        const getReq = tx.objectStore('records').get(id);
        tx.oncomplete = () => resolve(getReq.result ?? null);
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, workspaceId);
}

async function waitForIndexedDbCondition(page, workspaceId, predicate, description, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const rec = await readIndexedDbWorkspace(page, workspaceId);
      if (predicate(rec)) return rec;
    } catch {
      /* Retry while page/IDB settles */
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`Timed out waiting for IndexedDB condition: ${description}`);
}

async function writeIndexedDbCorruptLayout(page, workspaceId, corruptLayout) {
  await page.evaluate(async ({ id, layout }) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('zterminal-workspaces', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        const store = tx.objectStore('records');
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const rec = getReq.result;
          if (!rec) return;
          rec.snapshot.dockLayout = layout;
          rec.snapshot.revision = (rec.snapshot.revision ?? 0) + 100;
          store.put(rec);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, { id: workspaceId, layout: corruptLayout });
}

async function verifyTerminal(baseURL, options = {}) {
  const fallback = '/home/aykhank/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell';
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(fallback) ? { executablePath: fallback } : {}) });
  const results = [];
  const output = path.resolve(options.output || 'artifacts/terminal');
  fs.mkdirSync(output, { recursive: true });
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
      const context = await browser.newContext({ viewport, colorScheme: 'dark', reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultNavigationTimeout(90000);
      const fatal = [], consoleErrors = [], zustandWarnings = [];
      results.push({ viewport, consoleErrors, zustandWarnings, uncaught: fatal });
      page.on('pageerror', error => { fatal.push(error.stack || error.message); console.error('Uncaught:', error.message); });
      page.on('console', message => {
        if (message.type() === 'warning' && /zustand|migrate/i.test(message.text())) {
          zustandWarnings.push(message.text());
        }
        if (message.type() === 'error') {
          consoleErrors.push(message.text());
          if (/dockview/i.test(message.text())) fatal.push(message.text());
        }
      });

      const ready = async () => {
        await page.locator('[data-testid="workspace-dock"][data-ready="true"]').waitFor({ timeout: 60000 });
        await page.locator('[data-testid="primary-chart"] canvas').first().waitFor({ state: 'attached', timeout: 60000 });
        await page.waitForFunction(() => (document.querySelector('[data-testid="primary-chart"] canvas')?.width ?? 0) > 0);
      };

      const savedLayout = async (workspaceId) => {
        const rec = await waitForIndexedDbCondition(
          page,
          workspaceId,
          r => r?.snapshot?.dockLayout?.grid?.root?.type === 'branch' && Boolean(r?.snapshot?.dockLayout?.panels),
          'valid saved dockLayout in IndexedDB',
        );
        return rec.snapshot.dockLayout;
      };

      const nav = async (name) => {
        if (viewport.width <= 1100) {
          await page.getByRole('button', { name: 'Open workspace navigation', exact: true }).click();
          await page.getByRole('navigation', { name: 'Mobile workspace tools' }).getByRole('button', { name: new RegExp('^' + name) }).click();
          await page.locator('[data-slot="sheet-content"]').waitFor({ state: 'hidden' });
        } else {
          await page.getByRole('navigation', { name: 'Workspace tools', exact: true }).getByRole('button', { name, exact: true }).click();
        }
      };

      const reset = async (workspaceId) => {
        if (viewport.width <= 1100) {
          await page.getByRole('button', { name: 'Open workspace navigation', exact: true }).click();
          await page.getByRole('button', { name: /Layout settings/ }).click();
          await page.locator('[data-slot="sheet-content"]').waitFor({ state: 'hidden' });
        } else {
          await page.getByRole('button', { name: 'Layout settings', exact: true }).click();
        }
        const resetBtn = page.getByRole('button', { name: 'Reset layout', exact: true });
        await resetBtn.waitFor({ state: 'visible', timeout: 15000 });
        await resetBtn.click();
        await waitForIndexedDbCondition(
          page,
          workspaceId,
          r => {
            const keys = Object.keys(r?.snapshot?.dockLayout?.panels || {});
            return REQUIRED_ORDERFLOW_PANELS.every(k => keys.includes(k)) && !keys.includes('indicators') && !keys.includes('calendar');
          },
          'Reset layout restored default panels in IndexedDB',
        );
        if (viewport.width <= 900) await nav('Chart');
        await ready();
      };

      // 1. /terminal -> /workspaces redirect
      const response = await page.goto(baseURL + '/terminal', { waitUntil: 'domcontentloaded' });
      assert.equal(response.status(), 200);
      assert.equal(new URL(page.url()).pathname, '/workspaces', '/terminal must redirect to /workspaces');

      // 2. Create & open Order Flow workspace from /workspaces dashboard
      await page.getByRole('button', { name: /Create workspace/ }).click();
      await page.locator('input[name="starter"][value="orderflow"]').check();
      await page.getByLabel('Workspace name').fill(`E2E Terminal ${viewport.width}`);

      const popupPromise = page.waitForEvent('popup').catch(() => null);
      await page.getByRole('button', { name: /Create and open/ }).click();
      const popup = await popupPromise;
      if (popup) await popup.close();

      const openLink = page.getByRole('link', { name: /Open workspace/ });
      await openLink.waitFor({ state: 'visible', timeout: 15000 });
      const href = await openLink.getAttribute('href');
      assert.ok(href && /\/workspaces\/[0-9a-f-]+/i.test(href), `Expected workspace href, got ${href}`);
      const workspaceId = href.split('/').pop();

      await page.goto(baseURL + href, { waitUntil: 'domcontentloaded' });
      await ready();

      const materials = await page.evaluate(() => {
        const style = selector => getComputedStyle(document.querySelector(selector));
        return {
          supportsBlur: CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'),
          reducedTransparency: matchMedia('(prefers-reduced-transparency: reduce)').matches,
          header: style('.zt-reference-header').backdropFilter,
          tabs: style('.dv-tabs-and-actions-container').backdropFilter,
          panel: style('.zt-dock-panel').backdropFilter,
          sidebar: document.querySelector('.zt-research-sidebar') ? style('.zt-research-sidebar').backdropFilter : null,
        };
      });
      if (materials.supportsBlur && !materials.reducedTransparency) {
        assert.match(materials.header, /blur\(/, 'header uses glass blur');
        assert.match(materials.tabs, /blur\(/, 'Dockview tabs use glass blur');
        if (materials.sidebar !== null) assert.match(materials.sidebar, /blur\(/, 'sidebar uses glass blur');
      }
      assert.equal(materials.panel, 'none', 'chart and dense panels remain opaque');

      const initial = await savedLayout(workspaceId);
      assert.deepEqual(Object.keys(initial.panels).sort(), [...REQUIRED_ORDERFLOW_PANELS].sort());
      if (viewport.width > 900) {
        await page.locator('[data-panel-id="orderbook"]').waitFor({ state: 'visible' });
        const workspace = await page.locator('[data-testid="workspace-dock"]').boundingBox();
        const chart = await page.locator('[data-panel-id="chart"]').boundingBox();
        assert.ok(chart.width / workspace.width > .65 && chart.width / workspace.width < .75, 'chart should occupy about 70%');
      }

      for (const [name, id] of [['Indicators', 'indicators'], ['Strategy Developer', 'strategy'], ['Research', 'research'], ['Market Context', 'orderbook'], ['Calendar', 'calendar'], ['Settings', 'settings'], ['Chart', 'chart']]) {
        await nav(name);
        await page.locator('[data-panel-id="' + id + '"]').waitFor({ state: 'visible' });
        if (viewport.width > 1100) {
          assert.equal(await page.locator('.zt-sidebar-tool[aria-label="' + name + '"]').getAttribute('aria-current'), 'page', 'navigation tracks active Dockview panel');
        }
        await page.waitForFunction(id => document.querySelector('[data-tab-panel-id="' + id + '"]')?.getAttribute('aria-selected') === 'true', id);
        if (id === 'strategy') await page.locator('[data-panel-id="strategy"] .monaco-editor').waitFor({ timeout: 45000 });
        if (viewport.width <= 900) {
          const bounds = await page.locator('[data-panel-id="' + id + '"]').boundingBox();
          assert.ok(bounds.width >= viewport.width - 8, id + ' must fill narrow workspace');
        }
      }

      // Reopening must focus the existing tab, never add a duplicate.
      await nav('Indicators'); await nav('Indicators');
      assert.equal(await page.locator('[data-tab-panel-id="indicators"]').count(), 1);
      await waitForIndexedDbCondition(
        page,
        workspaceId,
        r => Boolean(r?.snapshot?.dockLayout?.panels?.indicators),
        'indicators panel persisted in IndexedDB',
      );

      if (viewport.width > 900) {
        const chart = await page.locator('[data-panel-id="chart"]').boundingBox();
        await page.mouse.move(chart.x + chart.width, chart.y + chart.height / 2);
        await page.mouse.down();
        await page.mouse.move(chart.x + chart.width - 90, chart.y + chart.height / 2, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(450);
        const resized = await page.locator('[data-panel-id="chart"]').boundingBox();
        assert.ok(resized.width < chart.width - 50, 'divider resizes chart');
      }

      const before = await savedLayout(workspaceId);
      await page.reload(); await ready();
      const after = await savedLayout(workspaceId);
      for (const key of Object.keys(before.panels)) {
        assert.ok(Object.hasOwn(after.panels, key), `Missing panel ${key} after reload`);
      }

      if (viewport.width > 900) {
        await nav('Chart');
        await page.locator('button[title^="Multi-Chart Layout Grid"]').click();
        await page.getByRole('menuitemradio', { name: '2 Split (Side-by-Side)', exact: true }).click();
        await page.getByRole('button', { name: 'Sync TF', exact: true }).click();
        await page.getByRole('button', { name: /Link group (blue|none|violet|emerald|amber) for pane 1/i }).click();
        await waitForIndexedDbCondition(
          page,
          workspaceId,
          r => r?.snapshot?.multiChart?.layout === '2h'
            && r?.snapshot?.multiChart?.syncTimeframe === true
            && r?.snapshot?.multiChart?.panes?.[0]?.linkGroup !== undefined,
          'multi-chart linkGroup and syncTimeframe persisted in IndexedDB',
        );
        const persistedLinkGroup = await page.evaluate(async (id) => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('zterminal-workspaces', 1);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            const rec = await new Promise((resolve, reject) => {
              const tx = db.transaction('records', 'readonly');
              const g = tx.objectStore('records').get(id);
              tx.oncomplete = () => resolve(g.result ?? null);
              tx.onerror = () => reject(tx.error);
            });
            return rec?.snapshot?.multiChart?.panes?.[0]?.linkGroup;
          } finally { db.close(); }
        }, workspaceId);
        assert.notEqual(persistedLinkGroup, 'none', 'pane 1 linkGroup cycled from default none');
        await page.reload(); await ready();
        assert.equal(await page.getByRole('button', { name: 'Sync TF', exact: true }).getAttribute('aria-pressed'), 'true', 'Sync TF survives reload');
        await page.getByRole('button', { name: new RegExp(`Link group ${persistedLinkGroup} for pane 1`, 'i') }).waitFor({ state: 'visible' });
        await page.locator('button[title^="Multi-Chart Layout Grid"]').click();
        await page.getByRole('menuitemradio', { name: 'Single (1)', exact: true }).click();
      }

      await reset(workspaceId);
      await page.locator('[data-testid="primary-chart"]').getByText('loading…', { exact: true }).waitFor({ state: 'hidden', timeout: 60000 });
      await page.screenshot({ path: path.join(output, 'terminal-' + viewport.width + '.png') });

      // Corrupt IndexedDB dockLayout and verify TerminalErrorBoundary "Reset panel layout" recovery
      await page.waitForTimeout(250);
      await writeIndexedDbCorruptLayout(page, workspaceId, { grid: { root: { type: 'splitview', views: [] } } });
      await page.reload({ waitUntil: 'domcontentloaded' });
      const recoverBtn = page.getByRole('button', { name: 'Reset panel layout', exact: true });
      await recoverBtn.waitFor({ state: 'visible', timeout: 30000 });
      await recoverBtn.click();
      await ready();
      const recovered = await savedLayout(workspaceId);
      assert.ok(REQUIRED_ORDERFLOW_PANELS.every(id => Object.hasOwn(recovered.panels, id)));

      await nav('Chart');
      // Command palette must target the same controller.
      await page.keyboard.press('Control+k');
      await page.getByPlaceholder('Search symbols, views, actions…').fill('Open Indicators');
      await page.getByRole('option', { name: /Open Indicators/ }).click();
      await page.locator('[data-panel-id="indicators"]').waitFor({ state: 'visible' });
      await reset(workspaceId);

      assert.deepEqual(zustandWarnings, [], 'zero Zustand persist/migration warnings at ' + viewport.width);
      assert.deepEqual(fatal, [], 'uncaught exceptions or Dockview errors at ' + viewport.width);
      console.log('PASS terminal ' + viewport.width + ': /workspaces redirect, IndexedDB persistence, panels, navigation, corruption recovery, Layout settings -> Reset layout, command palette');
      await context.close();
    }
  } finally {
    fs.writeFileSync(path.join(output, 'terminal-summary.json'), JSON.stringify(results, null, 2));
    await browser.close();
  }
  return results;
}

module.exports = { verifyTerminal };
if (require.main === module) {
  verifyTerminal(process.env.TERMINAL_URL || 'http://localhost:3000').catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
