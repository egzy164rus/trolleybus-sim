/**
 * E2E-прогон новой карты в headless Chromium (одноразовый, playwright ставится
 * через `npm i --no-save playwright && npx playwright install chromium`).
 *   node scripts/e2e-newmap.mjs [baseUrl]
 */
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:5174';
const path = process.argv[3] ?? '/?map=new';
const url = `${base}${path}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const consoleLogs = [];
const pageErrors = [];
const failedRequests = [];
page.on('console', (m) => consoleLogs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('requestfailed', (r) => failedRequests.push(`${r.url().slice(-60)} :: ${r.failure()?.errorText}`));

console.log('goto', url);
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

// Новое меню (режим/маршрут/троллейбус) — ждём его и жмём «Поехали»
const menuShown = await page
  .waitForFunction(() => {
    const menu = document.getElementById('main-menu');
    return !!menu && !menu.classList.contains('hidden');
  }, { timeout: 30000 })
  .then(() => true)
  .catch(() => false);
console.log('menu:', menuShown ? 'OK' : 'TIMEOUT');
if (menuShown) {
  await page.click('#menu-start');
}

// Ждём скрытия loading-overlay (конец startApplication)
const bootOk = await page
  .waitForFunction(() => document.getElementById('loading-overlay')?.classList.contains('hidden'), {
    timeout: 45000
  })
  .then(() => true)
  .catch(() => false);
console.log('boot:', bootOk ? 'OK' : 'TIMEOUT');

// Ждём загрузку всех9 тайлов 3×3 (в headless SwiftShader кадры медленные,
// очередь max2 → может занять до минуты); таймаут60 с.
const deadline = Date.now() + 60000;
let tileLogsCount = 0;
while (Date.now() < deadline) {
  tileLogsCount = consoleLogs.filter((l) => l.includes('[tiles] +')).length;
  if (tileLogsCount >= 9) break;
  await page.waitForTimeout(1000);
}
console.log(`tiles loaded: ${tileLogsCount}/9`);

// Скриншот сцены для визуальной проверки
await page.screenshot({ path: 'logs/e2e-newmap.png' });
console.log('screenshot: logs/e2e-newmap.png');

// FPS за 3 секунды (headless SwiftShader — грубый сигнал, не iPhone)
const fps = await page.evaluate(
  () =>
    new Promise((resolve) => {
      let frames = 0;
      const t0 = performance.now();
      const tick = () => {
        frames++;
        const dt = performance.now() - t0;
        if (dt < 3000) requestAnimationFrame(tick);
        else resolve(frames / (dt / 1000));
      };
      requestAnimationFrame(tick);
    })
);

// Сетевые тайминги ресурсов новой карты
const resources = await page.evaluate(() =>
  performance
    .getEntriesByType('resource')
    .filter((r) => /tile_.*\.json\.gz|core\.json\.gz|lod_manifest\.json/.test(r.name))
    .map((r) => ({
      name: r.name.split('/').slice(-2).join('/'),
      ms: Math.round(r.duration),
      kb: Math.round((r.transferSize || r.encodedBodySize || 0) / 1024)
    }))
);

const tileLogs = consoleLogs.filter((l) => l.includes('[tiles]'));
const summary = {
  bootOk,
  fps: Number(fps.toFixed(1)),
  tileLogsCount: tileLogs.length,
  tileLogs: tileLogs.slice(0, 30),
  resources,
  pageErrors,
  failedRequests: failedRequests.slice(0, 15),
  consoleTail: consoleLogs.slice(-15)
};
console.log(JSON.stringify(summary, null, 2));
await browser.close();
process.exit(pageErrors.length > 0 || !bootOk ? 1 : 0);
