/**
 * TileManager — потоковая подгрузка тайлов LOD большой карты.
 *
 * Политика (по дизайну):
 *  - в кадре читаем позицию троллейбуса (worldX/worldZ) → индекс текущего тайла;
 *  - ЖЕЛАЕМАЯ сетка — 3×3 (loadRadius=1): текущий + 8 соседей;
 *  - ВЫГРУЗКА — дальше 2 квадратов (unloadRadius=2, чебышёв): между радиусами
 *    работает гистерезис (уже загруженный тайл не дёргается на границе);
 *  - загрузка асинхронная и очередная: ≤ maxConcurrentLoads запросов
 *    одновременно (сетевой + gunzip + JSON + построение меша), приоритет —
 *    ближайшие к тайлу игрока;
 *  - выгруженный тайл: группа из сцены + dispose() всех геометрий тайла
 *    (RenderDisposer) → память iOS чистится полностью;
 *  - тайл, уехавший из desired, пока грузился, — отбрасывается без сборки.
 *
 * Подключение (TrolleybusRenderer):
 *  - initTileStreaming(manifest, source, x, z) — создаёт, добавляет group в сцену;
 *  - update(x, z, ox, oz) — в том же кадровом блоке, что и StaticCityChunkStreamer;
 *  - dispose() — в dispose() рендера.
 */
import * as THREE from 'three';
import { RenderDisposer } from '../../memory/disposer';
import {
  buildTileGroup,
  createTileMaterials,
  type TileData,
  type TileMaterials
} from './tile-geometry';
import type { TileSource } from './tile-source';

/**
 * Структурный тип lod_manifest.json (соответствует LodManifest из core-map-loader;
 * render-слой не импортирует @core — правило слоёв).
 */
export interface TileManifest {
  readonly tile_size_m: number;
  readonly core_file: string;
  readonly tile_count: number;
  readonly total_features: number;
  readonly tiles: readonly {
    readonly tile_id: string;
    readonly file: string;
    readonly bbox_m: readonly [number, number, number, number];
    readonly counts: Record<string, number>;
    readonly total: number;
  }[];
}

export type TileManagerEvent =
  | { readonly type: 'load'; readonly tileId: string; readonly ms: number }
  | { readonly type: 'fail'; readonly tileId: string; readonly error: string }
  | { readonly type: 'unload'; readonly tileId: string };

export interface TileManagerOptions {
  readonly manifest: TileManifest;
  readonly source: TileSource;
  /** Парсер gzip-байтов тайла (внедряется из app-слоя: parseTile из core-map-loader). */
  readonly parseTile: (bytes: Uint8Array) => TileData;
  readonly groundY?: number;
  /** Радиус желаемой сетки в тайлах: 1 → 3×3 (текущий + 8 соседей). */
  readonly loadRadius?: number;
  /** Выгрузка дальше этого расстояния (чебышёв), тайлов: 2 → 5×5-граница. */
  readonly unloadRadius?: number;
  readonly maxConcurrentLoads?: number;
  readonly onEvent?: ((event: TileManagerEvent) => void) | undefined;
}

interface LoadedTile {
  readonly tileId: string;
  readonly centerX: number;
  readonly centerZ: number;
  readonly group: THREE.Group;
  readonly disposer: RenderDisposer;
}

type TileStatus = 'queued' | 'loading' | 'loaded' | 'failed';

interface TileState {
  status: TileStatus;
  attempts: number;
}

export interface TileManagerStats {
  readonly loaded: number;
  readonly queued: number;
  readonly loading: number;
  readonly failed: number;
  readonly activeLoads: number;
  readonly triangleCount: number;
}

export class TileManager {
  public readonly group = new THREE.Group();

  private readonly manifest: TileManifest;
  private readonly source: TileSource;
  private readonly parseTile: (bytes: Uint8Array) => TileData;
  private readonly groundY: number;
  private readonly loadRadius: number;
  private readonly unloadRadius: number;
  private readonly maxConcurrentLoads: number;
  private readonly onEvent: ((event: TileManagerEvent) => void) | undefined;

  private readonly byTileId = new Map<string, LoadedTile>();
  private readonly states = new Map<string, TileState>();
  private readonly index = new Map<string, TileManifest['tiles'][number]>();
  private readonly queue: string[] = []; // tile_id в порядке приоритета
  private activeLoads = 0;

  private readonly sharedDisposer = new RenderDisposer();
  private readonly materials: TileMaterials;

  private lastTx = Number.NaN;
  private lastTz = Number.NaN;
  private lastOriginX = Number.NaN;
  private lastOriginZ = Number.NaN;
  private lastNightFactor = Number.NaN;

  private idleResolvers: Array<() => void> = [];

  public constructor(options: TileManagerOptions) {
    this.manifest = options.manifest;
    this.source = options.source;
    this.parseTile = options.parseTile;
    this.groundY = options.groundY ?? 0;
    this.loadRadius = Math.max(0, Math.floor(options.loadRadius ?? 1));
    this.unloadRadius = Math.max(this.loadRadius, Math.floor(options.unloadRadius ?? 2));
    this.maxConcurrentLoads = Math.max(1, Math.floor(options.maxConcurrentLoads ?? 2));
    this.onEvent = options.onEvent;
    this.group.name = 'tile-streaming-group';
    this.materials = createTileMaterials(this.sharedDisposer);
    for (const t of this.manifest.tiles) this.index.set(t.tile_id, t);
  }

  /** Вызывать из игрового цикла: позиция игрока + текущий origin-shift. */
  public update(worldX: number, worldZ: number, originX: number, originZ: number): void {
    if (originX !== this.lastOriginX || originZ !== this.lastOriginZ) {
      this.lastOriginX = originX;
      this.lastOriginZ = originZ;
      for (const tile of this.byTileId.values()) {
        tile.group.position.set(tile.centerX - originX, 0, tile.centerZ - originZ);
      }
    }

    const size = this.manifest.tile_size_m;
    const tx = Math.floor(worldX / size);
    const tz = Math.floor(worldZ / size);
    if (tx === this.lastTx && tz === this.lastTz) return;
    this.lastTx = tx;
    this.lastTz = tz;
    this.refresh(tx, tz);
  }

  /** Дожидается окончания текущей очереди загрузок (тесты / прогрев старта). */
  public async waitForIdle(): Promise<void> {
    if (this.activeLoads === 0 && this.queue.length === 0) return;
    await new Promise<void>((resolve) => this.idleResolvers.push(resolve));
  }

  /**
   * Блок2: ночной фактор 0..1 → окна домов (emissiveMap фасада) разгораются.
   * Общие материалы тайлов едины для всех тайлов — один вызов на кадр.
   */
  public setNightFactor(night: number): void {
    const n = Math.max(0, Math.min(1, night));
    if (n === this.lastNightFactor) return;
    this.lastNightFactor = n;
    this.materials.wall.emissiveIntensity = n * 1.15;
  }

  public getStats(): TileManagerStats {
    let queued = 0;
    let loading = 0;
    let failed = 0;
    for (const s of this.states.values()) {
      if (s.status === 'queued') queued++;
      else if (s.status === 'loading') loading++;
      else if (s.status === 'failed') failed++;
    }
    let triangleCount = 0;
    for (const tile of this.byTileId.values()) {
      tile.group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const pos = obj.geometry.getAttribute('position');
          if (pos) triangleCount += Math.floor(pos.count / 3);
        }
      });
    }
    return {
      loaded: this.byTileId.size,
      queued,
      loading,
      failed,
      activeLoads: this.activeLoads,
      triangleCount
    };
  }

  public dispose(): void {
    for (const tile of this.byTileId.values()) {
      this.group.remove(tile.group);
      tile.disposer.disposeAll();
    }
    this.byTileId.clear();
    this.states.clear();
    this.queue.length = 0;
    this.sharedDisposer.disposeAll();
    for (const resolve of this.idleResolvers) resolve();
    this.idleResolvers = [];
  }

  // --- internals ---

  private manifestEntry(tileId: string): TileManifest['tiles'][number] | undefined {
    return this.index.get(tileId);
  }

  private isDesired(tx: number, tz: number): boolean {
    return (
      Math.abs(tx - this.lastTx) <= this.loadRadius &&
      Math.abs(tz - this.lastTz) <= this.loadRadius
    );
  }

  private tileIndices(tileId: string): { tx: number; tz: number } | null {
    const m = /^tile_(-?\d+)_(-?\d+)$/.exec(tileId);
    if (!m) return null;
    return { tx: Number(m[1]), tz: Number(m[2]) };
  }

  private refresh(tx: number, tz: number): void {
    const r = this.loadRadius;

    // 1. Выгрузка: дальше unloadRadius от текущего тайла.
    for (const [tileId, tile] of [...this.byTileId]) {
      const idx = this.tileIndices(tileId);
      if (!idx) continue;
      const cheb = Math.max(Math.abs(idx.tx - tx), Math.abs(idx.tz - tz));
      if (cheb > this.unloadRadius) {
        this.group.remove(tile.group);
        tile.disposer.disposeAll();
        this.byTileId.delete(tileId);
        this.states.delete(tileId);
        this.onEvent?.({ type: 'unload', tileId });
      }
    }

    // 2. Желаемая сетка 3×3: дозаказать недостающее, выкинуть из очереди лишнее.
    this.queue.length = 0;
    const candidates: Array<{ tileId: string; d: number }> = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const tileId = `tile_${tx + dx}_${tz + dz}`;
        if (!this.manifestEntry(tileId)) continue; // тайла нет в манифесте (края карты)
        const state = this.states.get(tileId);
        if (state?.status === 'loaded' || state?.status === 'loading') continue;
        if (state?.status === 'failed' && state.attempts >= 2) continue;
        this.states.set(tileId, { status: 'queued', attempts: state?.attempts ?? 0 });
        candidates.push({ tileId, d: dx * dx + dz * dz });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (const c of candidates) this.queue.push(c.tileId);

    // Убрать из состояния «queued» всё, что больше не желаемо
    // (сами queued-записи пересобраны выше; состояния вне желаемого — сбрасываем).
    for (const [tileId, state] of [...this.states]) {
      if (state.status !== 'queued') continue;
      const idx = this.tileIndices(tileId);
      if (!idx || !this.isDesired(idx.tx, idx.tz)) this.states.delete(tileId);
    }

    this.pump();
  }

  private pump(): void {
    while (this.activeLoads < this.maxConcurrentLoads && this.queue.length > 0) {
      const tileId = this.queue.shift()!;
      const state = this.states.get(tileId);
      if (!state || state.status !== 'queued') continue; // устаревшая запись
      const entry = this.manifestEntry(tileId);
      if (!entry) continue;

      state.status = 'loading';
      state.attempts += 1;
      this.activeLoads += 1;
      const t0 =
        typeof performance !== 'undefined' ? performance.now() : Date.now();

      void this.source
        .loadTileGzip(entry.file)
        .then((bytes) => this.parseTile(bytes))
        .then((tile) => this.acceptTile(tile, t0))
        .catch((err: unknown) => {
          const cur = this.states.get(tileId);
          if (cur) cur.status = 'failed';
          this.onEvent?.({
            type: 'fail',
            tileId,
            error: err instanceof Error ? err.message : String(err)
          });
        })
        .finally(() => {
          this.activeLoads -= 1;
          this.pump();
        });
    }
    this.maybeIdle();
  }

  private maybeIdle(): void {
    if (this.activeLoads > 0 || this.queue.length > 0) return;
    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    for (const resolve of resolvers) resolve();
  }

  private acceptTile(tile: TileData, t0: number): void {
    const idx = this.tileIndices(tile.tile_id);
    // Пока тайл грузился, игрок мог уехать — desired-проверка перед сборкой.
    if (!idx || !this.isDesired(idx.tx, idx.tz)) {
      this.states.delete(tile.tile_id);
      return;
    }

    const built = buildTileGroup(tile, this.materials, this.groundY);
    const [bx0, bz0, bx1, bz1] = tile.bbox_m;
    const centerX = (bx0 + bx1) * 0.5;
    const centerZ = (bz0 + bz1) * 0.5;
    built.group.position.set(centerX - this.lastOriginX, 0, centerZ - this.lastOriginZ);
    this.group.add(built.group);
    this.byTileId.set(tile.tile_id, {
      tileId: tile.tile_id,
      centerX,
      centerZ,
      group: built.group,
      disposer: built.disposer
    });
    this.states.set(tile.tile_id, { status: 'loaded', attempts: 1 });
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.onEvent?.({ type: 'load', tileId: tile.tile_id, ms: Math.round(t1 - t0) });
  }
}
