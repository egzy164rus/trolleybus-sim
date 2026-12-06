/**
 * Источники gzip-байтов тайлов LOD для TileManager.
 *
 * Два рабочих источника:
 *  - LocalTileSource   — статика из public/ (./tiles/tile_X_Y.json.gz);
 *  - YandexDiskTileSource — публичная папка Яндекс.Диска (cloud-api → downloader → mds;
 *    CORS отражает origin на всех трёх хопах — проверено).
 * FallbackTileSource перебирает источники по порядку и запоминает,
 * какой сработал (чтобы не дёргать Яндекс на каждый тайл локальной сборки).
 */

/** Публичная папка с картой (sim/): core.json.gz, lod_manifest.json, tiles/*.json.gz */
export const YANDEX_PUBLIC_KEY = 'https://disk.yandex.ru/d/YHHVJG59GPzqCA';

/**
 * fetch с таймаутом: мобильные Safari/сети могут МОЛЧА висеть на медленных
 * хостах (без таймаута зависший запрос навсегда блокирует очередь тайлов
 * и загрузку core.json.gz).
 */
export async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`таймаут ${Math.round(timeoutMs / 1000)} с: ${url.slice(0, 120)}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export interface TileSource {
  /** Gzip-байты тайла по пути из манифеста (напр. 'tiles/tile_6_6.json.gz'). */
  loadTileGzip(file: string): Promise<Uint8Array>;
}

export class LocalTileSource implements TileSource {
  public constructor(private readonly baseUrl = '.') {}

  public async loadTileGzip(file: string): Promise<Uint8Array> {
    const url = `${this.baseUrl}/${file.replace(/^\//, '')}`;
    const res = await fetchWithTimeout(url, 15_000);
    if (!res.ok) throw new Error(`local tile ${url}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    // Принимаем gzip (сигнатура 1f 8b) либо уже распакованный JSON:
    // vite dev отдаёт .gz с Content-Encoding: gzip, браузер распаковывает
    // на входе. HTML-заглушку SPA-fallback («<») отвергаем — это не тайл.
    const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const isJson = bytes[0] === 0x7b || bytes[0] === 0x5b; // '{' | '['
    if (!isGzip && !isJson) {
      throw new Error(`local tile ${url}: не gzip/JSON (SPA-fallback?)`);
    }
    return bytes;
  }
}

/** URL ресурса публичной папки Яндекс.Диска (path — от корня папки, с ведущим '/'). */
export function yandexResourceUrl(publicKey: string, path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  return `https://cloud-api.yandex.net/v1/disk/public/resources?public_key=${encodeURIComponent(
    publicKey
  )}&path=${encodeURIComponent(p)}&fields=file`;
}

export class YandexDiskTileSource implements TileSource {
  private readonly urlCache = new Map<string, string>();

  public constructor(private readonly publicKey = YANDEX_PUBLIC_KEY) {}

  public async loadTileGzip(file: string): Promise<Uint8Array> {
    const path = file.startsWith('/') ? file : `/${file}`;
    let url = this.urlCache.get(path);
    if (url === undefined) {
      url = await this.resolveFileUrl(path);
      this.urlCache.set(path, url);
    }
    try {
      return await this.fetchBytes(url);
    } catch {
      // Ссылка downloader может протухнуть — перерезолвим один раз без кэша.
      this.urlCache.delete(path);
      url = await this.resolveFileUrl(path);
      this.urlCache.set(path, url);
      return await this.fetchBytes(url);
    }
  }

  private async resolveFileUrl(path: string): Promise<string> {
    const res = await fetchWithTimeout(yandexResourceUrl(this.publicKey, path), 20_000);
    if (!res.ok) throw new Error(`yandex resolve ${path}: HTTP ${res.status}`);
    const data = (await res.json()) as { file?: string };
    if (!data.file) throw new Error(`yandex resolve ${path}: нет поля file`);
    return data.file;
  }

  private async fetchBytes(url: string): Promise<Uint8Array> {
    const res = await fetchWithTimeout(url, 45_000);
    if (!res.ok) throw new Error(`yandex download: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** Пробует источники по порядку; после успеха этот источник закрепляется за файлом. */
export class FallbackTileSource implements TileSource {
  private readonly preferred = new Map<string, TileSource>();

  public constructor(private readonly sources: readonly TileSource[]) {
    if (sources.length === 0) throw new Error('FallbackTileSource: пустой список источников');
  }

  public async loadTileGzip(file: string): Promise<Uint8Array> {
    const pinned = this.preferred.get(file);
    if (pinned) return pinned.loadTileGzip(file);

    let lastError: unknown = null;
    for (const src of this.sources) {
      try {
        const bytes = await src.loadTileGzip(file);
        this.preferred.set(file, src);
        return bytes;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`все источники не дали ${file}`);
  }
}

export type TileSourceMode = 'auto' | 'local' | 'yandex';

/**
 * Фабрика источников по query-параметру ?tiles=:
 *  - auto (default) и local: только локальный ./tiles — все 2101 тайл
 *    лежат в public/tiles и деплоятся на GitHub Pages (Яндекс.Диск
 *    из цепочки убран);
 *  - yandex: аварийный явный режим ?tiles=yandex (бывший Яндекс.Диск),
 *    в обычной работе не используется.
 */
export function createTileSource(mode: TileSourceMode = 'auto'): TileSource {
  const local = new LocalTileSource('.');
  switch (mode) {
    case 'yandex':
      return new YandexDiskTileSource();
    case 'local':
    default:
      return local;
  }
}
