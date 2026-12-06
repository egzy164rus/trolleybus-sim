/**
 * Офлайн-кэш карты (Cache API) + обёртка источника тайлов + фоновый
 * претч всех тайлов манифеста.
 *
 * Ключи стабильные: `__offline__/<file из манифеста>` — одна и та же запись
 * работает и для локальных ./tiles/*, и для Яндекс.Диска (ссылки downloader
 * протухают, стабильный ключ — нет). Приложение кладёт и читает сам;
 * Service Worker кэширует только оболочку (см. public/sw.js).
 *
 * Работает в браузере; в Node (тесты) `caches` отсутствует → прозрачный
 * passthrough, игра не ломается.
 */
import type { TileSource } from '@render/index';

export const OFFLINE_CACHE_NAME = 'trolleybus-map-v1';

/** Нормализует путь манифеста к ключу кэша ('tiles/tile_1_2.json.gz'). */
export function offlineKey(file: string): string {
  return file.replace(/^[./]+/, '');
}

function offlineUrl(key: string): string {
  return `./__offline__/${key}`;
}

function cachesAvailable(): boolean {
  return typeof caches !== 'undefined';
}

export async function matchOffline(file: string): Promise<Uint8Array | null> {
  if (!cachesAvailable()) return null;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const res = await cache.match(offlineUrl(offlineKey(file)));
    if (!res) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export async function putOffline(file: string, bytes: Uint8Array): Promise<void> {
  if (!cachesAvailable()) return;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    await cache.put(
      offlineUrl(offlineKey(file)),
      new Response(bytes as unknown as BodyInit, { headers: { 'content-type': 'application/gzip' } })
    );
  } catch (err) {
    // Квота/приватный режим — карта просто не станет офлайн, не фатально.
    console.warn('[offline] не удалось закэшировать', file, err);
  }
}

/**
 * Источник тайлов «сначала из кэша»: офлайн-попадание → мгновенно;
 * иначе — внутренний источник (локальный/Яндекс) и запись в кэш фоном.
 */
export class OfflineFirstTileSource implements TileSource {
  public constructor(private readonly inner: TileSource) {}

  public async loadTileGzip(file: string): Promise<Uint8Array> {
    const hit = await matchOffline(file);
    if (hit) return hit;
    const bytes = await this.inner.loadTileGzip(file);
    void putOffline(file, bytes);
    return bytes;
  }
}

/** Кэшированное чтение (core.json.gz, lod_manifest.json): кэш → сеть → кэш. */
export async function offlineCachedBytes(
  file: string,
  fetcher: () => Promise<Uint8Array>
): Promise<Uint8Array> {
  const hit = await matchOffline(file);
  if (hit) return hit;
  const bytes = await fetcher();
  await putOffline(file, bytes);
  return bytes;
}

export interface PrefetchProgress {
  /** Обработано (успех + ошибки). */
  readonly processed: number;
  readonly done: number;
  readonly failed: number;
  readonly total: number;
}

export interface PrefetchOptions {
  readonly concurrency?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: PrefetchProgress) => void;
}

/**
 * Фоновое скачивание ВСЕХ тайлов манифеста в Cache API (26 МБ на весь город).
 * Уже закэшированные пропускаются мгновенно → прерванный запуск
 * продолжается с того же места. Полностью офлайн игра работает, когда
 * processed === total (или когда хватает стартовой сетки3×3).
 */
export async function prefetchAllTiles(
  manifest: { readonly tiles: readonly { readonly file: string }[] },
  source: TileSource,
  options: PrefetchOptions = {}
): Promise<PrefetchProgress> {
  const concurrency = Math.max(1, options.concurrency ?? 6);
  const total = manifest.tiles.length;
  let next = 0;
  let done = 0;
  let failed = 0;

  const report = (): void => {
    options.onProgress?.({ processed: done + failed, done, failed, total });
  };
  report();

  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.signal?.aborted) return;
      // Офлайн — не копим ошибки: претч просто ждёт сети (следующий запуск
      // продолжит: закэшированные файлы пропускаются мгновенно).
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const i = next++;
      if (i >= total) return;
      const file = manifest.tiles[i]!.file;
      try {
        const hit = await matchOffline(file);
        if (hit) {
          done++;
        } else {
          await source.loadTileGzip(file);
          done++;
        }
      } catch {
        failed++;
      }
      report();
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  return { processed: done + failed, done, failed, total };
}

/** Регистрация Service Worker (оболочка → офлайн-перезагрузка). */
export async function registerServiceWorker(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  try {
    await navigator.serviceWorker.register('./sw.js', { scope: './' });
  } catch (err) {
    console.warn('[pwa] SW не зарегистрирован', err);
  }
}
