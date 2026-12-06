/*
 * Service Worker троллейбус-симулятора.
 *
 * Отвечает только за ОБОЛОЧКУ приложения (index.html, JS/CSS/иконки):
 *  - install: precache шелла (index.html + все ./assets/* из него) — первая
 *    загрузка страницы идёт до регистрации SW, поэтому шелл кладём сами;
 *  - навигация: сеть → fallback на кэш (офлайн-перезагрузка работает);
 *  - статика: cache-first, дозаполняется в рантайме.
 * ВАЖНО: статика может отдаваться с `Vary: Origin` — при записи в кэш
 * заголовок снимаем, иначе cors-запросы модулей не матчатся и офлайн-старт
 * падает с ERR_FAILED.
 * Тайлы/core/манифест кэширует сама страница (Cache API, ключи __offline__/)
 * в кэш `trolleybus-map-v1` через OfflineFirstTileSource — SW их не трогает,
 * чтобы не дублировать 26 МБ карты и не ломать ключи Яндекс.Диска.
 */
const SHELL_CACHE = 'trolleybus-shell-v1';
const SHELL_CACHE_PREFIX = 'trolleybus-shell-';
const SHELL_PREFIXES = ['/tiles/', '/newmap/', '/__offline__/'];

/** Убирает Vary (обычно Origin), иначе cache.match не находит ответ. */
function stripVary(response) {
  const headers = new Headers(response.headers);
  headers.delete('vary');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function putClean(cache, request, response) {
  try {
    await cache.put(request, stripVary(response));
  } catch {
    // memory quota и пр. — не фатально
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await self.skipWaiting();
      const cache = await caches.open(SHELL_CACHE);
      const urls = ['./index.html', './manifest.webmanifest', './icon.png'];
      try {
        const res = await fetch('./index.html');
        if (res.ok) {
          const html = await res.clone().text();
          for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
            const u = m[1];
            // Продакшен-бандлы (vite: ./assets/…) — кладём в шелл сразу.
            if (/^(\.\/|\/)?assets\//.test(u)) urls.push(u);
          }
          await putClean(cache, './index.html', res);
        }
      } catch {
        // офлайн-инсталл маловероятен; runtime fallback ниже
      }
      await Promise.all(
        [...new Set(urls)].map(async (u) => {
          try {
            const r = await fetch(u);
            if (r.ok) await putClean(cache, u, r);
          } catch {
            // отдельный URL недоступен — не блокируем инсталл
          }
        })
      );
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      // Чистим только СТАРЫЕ версии шелла; `trolleybus-map-v1` (карта) не трогаем!
      await Promise.all(
        names
          .filter((n) => n.startsWith(SHELL_CACHE_PREFIX) && n !== SHELL_CACHE)
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

function isShellRequest(url) {
  if (url.origin !== self.location.origin) return false;
  if (SHELL_PREFIXES.some((p) => url.pathname.includes(p))) return false;
  return true;
}

async function cacheFirst(request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    const cache = await caches.open(SHELL_CACHE);
    await putClean(cache, request, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      await putClean(cache, request, response.clone());
    }
    return response;
  } catch (err) {
    const cached =
      (await caches.match(request, { ignoreSearch: false })) ||
      (await caches.match('./index.html')) ||
      (await caches.match('./'));
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }

  if (isShellRequest(url)) {
    event.respondWith(cacheFirst(request));
  }
  // Прочее (тайлы, Яндекс.Диск, прочие домены) — страница сама решает
  // через офлайн-кэш; SW не перехватывает.
});
