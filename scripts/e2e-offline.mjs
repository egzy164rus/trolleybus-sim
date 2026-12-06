/**
 * E2E офлайн-режима: первый запуск (меню, претч в Cache API), затем
 * контекст уходит в офлайн и страница перезагружается — всё должно
 * подняться из кэша (Service Worker + trolleybus-map-v1).
 *
 *   npm run build && npx vite preview --port 4175 &
 *   node scripts/e2e-offline.mjs http://localhost:4175
 *
 * Падение: code1 + сводка в stdout.
 */
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4175';
const url = `${base}/?map=new`;
const OFFLINE_CACHE = 'trolleybus-map-v1';

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();

const pageErrors = [];
const consoleLogs = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => consoleLogs.push(`[${m.type()}] ${m.text()}`));

const cacheKeys = () =>
  page.evaluate(async (name) => {
    if (!('caches' in globalThis)) return -1;
    const cache = await caches.open(name);
    return (await cache.keys()).length;
  }, OFFLINE_CACHE);

const summary = { online: {}, offline: {} };

try {
  // ---------- Онлайн-проход ----------
  console.log('goto', url);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

  const menuShown = await page
    .waitForFunction(() => {
      const menu = document.getElementById('main-menu');
      return !!menu && !menu.classList.contains('hidden');
    }, { timeout: 30000 })
    .then(() => true)
    .catch(() => false);
  summary.online.menuShown = menuShown;
  console.log('online menu:', menuShown ? 'OK' : 'TIMEOUT');

  // Претч стартовал: core+манифест уже в Cache API
  await page.waitForTimeout(4000);
  const keysOnline = await cacheKeys();
  summary.online.cacheKeys = keysOnline;
  console.log(`online cache keys (${OFFLINE_CACHE}):`, keysOnline);

  // Чистый HUD скрыт, пока меню открыто? — виден сразу; главное: нет отладки
  summary.online.debugHudHidden =
    (await page.evaluate(() => {
      const hud = document.getElementById('debug-hud');
      return !hud || getComputedStyle(hud).display === 'none';
    })) ?? false;

  await page.screenshot({ path: 'logs/e2e-offline-menu.png' });
  console.log('screenshot: logs/e2e-offline-menu.png');

  // Старт (по умолчанию — «Карьера», маршрут7)
  await page.click('#menu-start');
  const bootOk = await page
    .waitForFunction(() => document.getElementById('loading-overlay')?.classList.contains('hidden'), {
      timeout: 60000
    })
    .then(() => true)
    .catch(() => false);
  summary.online.bootOk = bootOk;
  console.log('online boot:', bootOk ? 'OK' : 'TIMEOUT');

  const cleanHudVisible = await page.evaluate(() => {
    const hud = document.getElementById('clean-hud');
    return !!hud && getComputedStyle(hud).display !== 'none';
  });
  summary.online.cleanHudVisible = cleanHudVisible;
  await page.screenshot({ path: 'logs/e2e-offline-online.png' });
  console.log('screenshot: logs/e2e-offline-online.png');

  // ---------- Офлайн-проход ----------
  await context.setOffline(true);
  console.log('offline: reload');
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });

  const menuOffline = await page
    .waitForFunction(() => {
      const menu = document.getElementById('main-menu');
      return !!menu && !menu.classList.contains('hidden');
    }, { timeout: 45000 })
    .then(() => true)
    .catch(() => false);
  summary.offline.menuShown = menuOffline;
  console.log('offline menu:', menuOffline ? 'OK' : 'TIMEOUT (нет офлайн-шелла?)');

  if (menuOffline) {
    await page.click('#menu-start');
    const bootOffline = await page
      .waitForFunction(
        () => document.getElementById('loading-overlay')?.classList.contains('hidden'),
        { timeout: 60000 }
      )
      .then(() => true)
      .catch(() => false);
    summary.offline.bootOk = bootOffline;
    console.log('offline boot:', bootOffline ? 'OK' : 'TIMEOUT');
    summary.offline.tileLogs = consoleLogs.filter((l) => l.includes('[tiles] +')).length;
  }
  summary.offline.cacheKeys = await cacheKeys();
  await page.screenshot({ path: 'logs/e2e-offline-offline.png' });
  console.log('screenshot: logs/e2e-offline-offline.png');
} finally {
  summary.pageErrors = pageErrors;
  console.log('SUMMARY', JSON.stringify(summary, null, 2));
  await browser.close();
}

const ok =
  summary.online.menuShown &&
  summary.online.bootOk &&
  summary.online.cacheKeys >= 2 &&
  summary.offline.menuShown &&
  summary.offline.bootOk &&
  pageErrors.length === 0;
console.log(ok ? 'OFFLINE E2E: PASS' : 'OFFLINE E2E: FAIL');
process.exit(ok ? 0 : 1);
