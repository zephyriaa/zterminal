const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const baseURL = process.env.TERMINAL_URL || 'http://127.0.0.1:3000';
const CHROMIUM_FALLBACK = '/home/aykhank/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell';

function makeBars(count = 300, intervalMs = 300_000) {
  const end = Math.floor(Date.now() / intervalMs) * intervalMs - intervalMs;
  const start = end - (count - 1) * intervalMs;
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + i * 0.05;
    const close = base + Math.sin(i / 5);
    return {
      t: start + i * intervalMs,
      o: Number(base.toFixed(2)),
      h: Number((Math.max(base, close) + 1.5).toFixed(2)),
      l: Number((Math.min(base, close) - 1.5).toFixed(2)),
      c: Number(close.toFixed(2)),
      v: 100 + (i % 10) * 5,
    };
  });
}

async function readIndexedDbDrawings(page, workspaceId) {
  return page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('zterminal-workspaces', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readonly');
        const getReq = tx.objectStore('records').get(id);
        tx.oncomplete = () => resolve(getReq.result ?? null);
        tx.onerror = () => reject(tx.error);
      });
      const docs = record?.snapshot?.chartDocuments || [];
      const primary = docs.find(d => d.chartId === 'primary-chart');
      return primary?.drawings || [];
    } finally {
      db.close();
    }
  }, workspaceId);
}

async function readIndexedDbStudies(page, workspaceId) {
  return page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('zterminal-workspaces', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readonly');
        const getReq = tx.objectStore('records').get(id);
        tx.oncomplete = () => resolve(getReq.result ?? null);
        tx.onerror = () => reject(tx.error);
      });
      return record?.snapshot?.studies || [];
    } finally {
      db.close();
    }
  }, workspaceId);
}

async function waitForDrawingCount(page, workspaceId, expected, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const drawings = await readIndexedDbDrawings(page, workspaceId).catch(() => []);
    if (drawings.length === expected) return drawings;
    await page.waitForTimeout(100);
  }
  const actual = await readIndexedDbDrawings(page, workspaceId).catch(() => []);
  throw new Error(`Expected ${expected} drawings in IndexedDB, got ${actual.length}`);
}

async function installDeterministicRoutes(context) {
  const bars = makeBars(300, 300_000);
  await context.route('**/api/bars?*', route => route.fulfill({ json: { bars } }));
  await context.route('https://api.gateio.ws/api/v4/futures/usdt/contracts/**', route =>
    route.fulfill({
      json: {
        name: 'BTC_USDT',
        quanto_multiplier: '0.0001',
        order_price_round: '0.1',
        order_size_min: 1,
      },
    }),
  );
  await context.route('https://api.gateio.ws/api/v4/futures/usdt/contracts', route =>
    route.fulfill({
      json: [
        {
          name: 'BTC_USDT',
          quanto_multiplier: '0.0001',
          order_price_round: '0.1',
          order_size_min: 1,
          in_delisting: false,
        },
      ],
    }),
  );
  await context.route('https://api.gateio.ws/api/v4/futures/usdt/candlesticks?*', route =>
    route.fulfill({
      json: bars.map(b => ({
        t: Math.floor(b.t / 1000),
        o: String(b.o),
        h: String(b.h),
        l: String(b.l),
        c: String(b.c),
        v: Math.round(b.v),
      })),
    }),
  );
  await context.route('https://fapi.binance.com/**', route => {
    const url = route.request().url();
    if (url.includes('klines')) {
      return route.fulfill({
        json: bars.map(b => [b.t, String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), b.t + 299999]),
      });
    }
    return route.fulfill({
      json: {
        symbols: [
          {
            symbol: 'BTCUSDT',
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            contractType: 'PERPETUAL',
            status: 'TRADING',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.10' },
              { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
            ],
          },
        ],
      },
    });
  });
  await context.route('https://api.bybit.com/**', route => {
    const url = route.request().url();
    if (url.includes('kline')) {
      return route.fulfill({
        json: {
          retCode: 0,
          result: {
            list: [...bars].reverse().map(b => [String(b.t), String(b.o), String(b.h), String(b.l), String(b.c), String(b.v)]),
          },
        },
      });
    }
    return route.fulfill({
      json: {
        retCode: 0,
        result: { list: [{ symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading', priceFilter: { tickSize: '0.10' }, lotSizeFilter: { qtyStep: '0.001' } }] },
      },
    });
  });
  await context.route('https://www.okx.com/**', route => {
    const url = route.request().url();
    if (url.includes('candles')) {
      return route.fulfill({
        json: {
          code: '0',
          data: [...bars].reverse().map(b => [String(b.t), String(b.o), String(b.h), String(b.l), String(b.c), String(b.v), String(b.v), String(b.v), '1']),
        },
      });
    }
    return route.fulfill({
      json: {
        code: '0',
        data: [{ instId: 'BTC-USDT-SWAP', instType: 'SWAP', settleCcy: 'USDT', ctVal: '0.01', tickSz: '0.1', lotSz: '1', state: 'live' }],
      },
    });
  });
}

async function verifyDrawings() {
  const output = path.resolve('artifacts/drawings');
  fs.mkdirSync(output, { recursive: true });
  const results = [];
  const launchOpts = { headless: true };
  if (fs.existsSync(CHROMIUM_FALLBACK)) launchOpts.executablePath = CHROMIUM_FALLBACK;

  for (const deviceScaleFactor of [1, 2]) {
    const browser = await chromium.launch({
      ...launchOpts,
      args: [`--force-device-scale-factor=${deviceScaleFactor}`],
    });
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 960 },
        deviceScaleFactor,
        hasTouch: true,
        colorScheme: 'dark',
      });
      await installDeterministicRoutes(context);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));

      // Enter through the real /workspaces dashboard
      await page.goto(baseURL + '/workspaces', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /Create workspace/ }).click();
      await page.locator('input[name="starter"][value="chart"]').check();
      await page.getByLabel('Workspace name').fill(`Drawing E2E DPR ${deviceScaleFactor}`);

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
      await page.locator('[data-testid="workspace-dock"][data-ready="true"]').waitFor({ timeout: 60000 });
      const chart = page.locator('[data-drawing-chart="primary"]');
      await chart.locator('canvas').first().waitFor({ timeout: 60000 });
      await page.locator('[data-drawing-chart="primary"] .zt-drawing-input[data-drawing-ready="true"]').waitFor({ timeout: 60000 });

      // Assert high-DPI backing canvas scale
      await page.waitForFunction(dpr => {
        const canvas = document.querySelector('[data-drawing-chart="primary"] canvas');
        if (!canvas) return false;
        const rect = canvas.getBoundingClientRect();
        return rect.width > 0 && Math.abs(canvas.width / rect.width - dpr) < 0.08;
      }, deviceScaleFactor);

      const box = await chart.locator('.zt-drawing-input').boundingBox();
      assert.ok(box && box.width > 200 && box.height > 200, 'chart drawing layer has valid bounds');
      const at = (x, y) => ({ x: box.x + x, y: box.y + y });
      const click = async (x, y, options) => {
        const p = at(x, y);
        await page.mouse.click(p.x, p.y, options);
      };
      const drag = async (x, y, dx, dy) => {
        const p = at(x, y);
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        await page.mouse.move(p.x + dx, p.y + dy, { steps: 10 });
        await page.mouse.up();
      };
      const selectTool = async (name, group) => {
        const button = chart.getByRole('button', { name, exact: true });
        if (await button.count()) await button.click();
        else {
          await chart.locator('.zt-tool-group-btn').nth(group).click({ button: 'right' });
          await page.getByRole('menuitem', { name, exact: true }).click();
        }
      };

      // 1. Create Trend Line
      await selectTool('Trend Line', 1);
      await click(220, 220);
      await page.mouse.move(at(460, 320).x, at(460, 320).y);
      await click(460, 320);
      const afterCreate = await waitForDrawingCount(page, workspaceId, 1);
      const original = afterCreate[0];
      assert.equal(original.type, 'trend-line');

      // 2. Drag whole line (edit) and verify Undo/Redo
      await drag(340, 270, 50, 35);
      const moved = (await (async () => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const list = await readIndexedDbDrawings(page, workspaceId).catch(() => []);
          if (list[0] && JSON.stringify(list[0].anchors) !== JSON.stringify(original.anchors)) return list;
          await page.waitForTimeout(50);
        }
        return readIndexedDbDrawings(page, workspaceId);
      })())[0];
      assert.notDeepEqual(moved.anchors, original.anchors, 'whole-line drag updates market anchors');

      await chart.getByRole('button', { name: 'Undo drawing', exact: true }).click();
      const undone = (await (async () => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const list = await readIndexedDbDrawings(page, workspaceId).catch(() => []);
          if (list[0] && JSON.stringify(list[0].anchors) === JSON.stringify(original.anchors)) return list;
          await page.waitForTimeout(50);
        }
        return readIndexedDbDrawings(page, workspaceId);
      })())[0];
      assert.deepEqual(undone.anchors, original.anchors, 'undo restores original anchors');

      await chart.getByRole('button', { name: 'Redo drawing', exact: true }).click();
      const redone = (await (async () => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const list = await readIndexedDbDrawings(page, workspaceId).catch(() => []);
          if (list[0] && JSON.stringify(list[0].anchors) === JSON.stringify(moved.anchors)) return list;
          await page.waitForTimeout(50);
        }
        return readIndexedDbDrawings(page, workspaceId);
      })())[0];
      assert.deepEqual(redone.anchors, moved.anchors, 'redo reapplies moved anchors');

      // 3. Create Horizontal Line & verify Object List shows both
      await selectTool('Horizontal Line', 1);
      await click(360, 260);
      await waitForDrawingCount(page, workspaceId, 2);

      await chart.getByRole('button', { name: 'Drawing objects', exact: true }).click();
      await chart.locator(`[data-drawing-id="${original.id}"]`).waitFor({ state: 'visible' });
      assert.equal(await chart.locator('[data-drawing-id]').count(), 2, 'object list displays both drawings');
      await chart.getByRole('button', { name: 'Close drawing objects', exact: true }).click();

      // 4. Add two simultaneous studies via anchored Indicators popover (EMA 20 + RSI 14)
      await page.getByTestId('toolbar-indicators-button').click();
      const search = page.getByLabel('Search indicators and overlays');
      await search.waitFor({ state: 'visible' });
      await search.fill('EMA 20');
      await page.keyboard.press('Enter');
      await search.fill('RSI 14');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');

      const studiesBeforeReload = await (async () => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const list = await readIndexedDbStudies(page, workspaceId).catch(() => []);
          if (list.length >= 2) return list;
          await page.waitForTimeout(50);
        }
        return readIndexedDbStudies(page, workspaceId);
      })();
      assert.ok(studiesBeforeReload.length >= 2, `Expected >= 2 simultaneous studies, got ${studiesBeforeReload.length}`);

      // 5. Reload and verify both drawings & studies persist in IndexedDB
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('[data-testid="workspace-dock"][data-ready="true"]').waitFor({ timeout: 60000 });
      await page.locator('[data-drawing-chart="primary"] .zt-drawing-input[data-drawing-ready="true"]').waitFor({ timeout: 60000 });
      const reloadedDrawings = await waitForDrawingCount(page, workspaceId, 2);
      assert.deepEqual(reloadedDrawings[0].anchors, moved.anchors, 'reload preserves edited drawing anchors');
      const studiesAfterReload = await readIndexedDbStudies(page, workspaceId);
      assert.ok(studiesAfterReload.length >= 2, 'reload preserves both studies');

      await page.screenshot({ path: path.join(output, `drawings-dpr-${deviceScaleFactor}.png`) });
      assert.deepEqual(errors, [], `zero page errors at DPR ${deviceScaleFactor}`);
      results.push({ deviceScaleFactor, drawings: reloadedDrawings.length, studies: studiesAfterReload.length, ok: true });
      console.log(`PASS drawings DPR ${deviceScaleFactor}: create, drag, undo/redo, object list, 2 studies, reload persisted`);
    } finally {
      await browser.close();
    }
  }

  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(results, null, 2));
}

verifyDrawings().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
