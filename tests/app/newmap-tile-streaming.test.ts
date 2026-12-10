/**
 * TileManager (стриминг тайлов новой карты) + сборка геометрии тайла
 * + WireGraph из core.json. Логика тестируется без браузера: THREE считает
 * геометрию в Node, источники тайлов — фейки.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as THREE from 'three';
import { parseCoreMap, parseTile } from '../../src/core/city/core-map-loader';
import { buildWireGraphFromCore, coreStartPose } from '../../src/core/city/core-wire-graph';
import { wireGraphToCatenaryConfig } from '../../src/core/catenary/wire-graph-to-catenary';
import { TileManager, type TileManifest } from '../../src/render/world/tiles/tile-manager';
import { buildTileGroup, createTileMaterials } from '../../src/render/world/tiles/tile-geometry';
import type { TileSource } from '../../src/render/world/tiles/tile-source';
import { RenderDisposer } from '../../src/render/memory/disposer';

const REAL_MAP_DIR = join(process.cwd(), 'newmap');
const HAS_REAL_MAP =
  existsSync(join(REAL_MAP_DIR, 'core.json.gz')) &&
  existsSync(join(REAL_MAP_DIR, 'tile_6_6.json.gz')) &&
  existsSync(join(REAL_MAP_DIR, 'lod_manifest.json'));

/** Манифест-заглушка: сетка tile_0_0 … tile_4_4, тайл 500 м. */
function fakeManifest(): TileManifest {
  const tiles: TileManifest['tiles'][number][] = [];
  for (let tz = 0; tz < 5; tz++) {
    for (let tx = 0; tx < 5; tx++) {
      tiles.push({
        tile_id: `tile_${tx}_${tz}`,
        file: `tiles/tile_${tx}_${tz}.json.gz`,
        bbox_m: [tx * 500, tz * 500, (tx + 1) * 500, (tz + 1) * 500],
        counts: {},
        total: 1
      });
    }
  }
  return {
    tile_size_m: 500,
    core_file: 'core.json.gz',
    tile_count: tiles.length,
    total_features: 0,
    tiles
  };
}

/** Синтетический тайл: дорога + разметка + здание + дерево. */
function fakeTileGzip(tileId: string): Uint8Array {
  const m = /^tile_(-?\d+)_(-?\d+)$/.exec(tileId);
  if (!m) throw new Error(`bad tile id ${tileId}`);
  const tx = Number(m[1]);
  const tz = Number(m[2]);
  const x0 = tx * 500;
  const z0 = tz * 500;
  const tile = {
    tile_id: tileId,
    bbox_m: [x0, z0, x0 + 500, z0 + 500],
    layers: {
      roads: [
        {
          id: 'r',
          geometry: {
            type: 'LineString',
            coordinates: [
              [x0 + 10, z0 + 250],
              [x0 + 490, z0 + 250]
            ]
          },
          style: { width_m: 8 }
        }
      ],
      buildings: [
        {
          footprint: [
            [x0 + 100, z0 + 100],
            [x0 + 140, z0 + 100],
            [x0 + 140, z0 + 140],
            [x0 + 100, z0 + 140],
            [x0 + 100, z0 + 100]
          ],
          height_m: 12
        }
      ],
      trees: [
        { id: 't', geometry: { type: 'Point', coordinates: [x0 + 200, z0 + 200] }, crown_r_m: 3 },
        // Намеренно некорректная точка на асфальте: генератор обязан её отсечь.
        { id: 'road-tree', geometry: { type: 'Point', coordinates: [x0 + 300, z0 + 250] }, crown_r_m: 3 }
      ],
      road_markings: [
        {
          id: 'm',
          geometry: {
            type: 'LineString',
            coordinates: [
              [x0 + 10, z0 + 250],
              [x0 + 490, z0 + 250]
            ]
          },
          style: { width_m: 0.3, dash_pattern_m: 3 }
        }
      ]
    }
  };
  return new Uint8Array(gzipSync(Buffer.from(JSON.stringify(tile))));
}

class FakeTileSource implements TileSource {
  public readonly requested: string[] = [];
  public readonly failIds = new Set<string>();

  public async loadTileGzip(file: string): Promise<Uint8Array> {
    this.requested.push(file);
    const tileId = file.replace(/^.*\//, '').replace(/\.json\.gz$/, '');
    if (this.failIds.has(tileId)) throw new Error(`fake 404: ${file}`);
    return fakeTileGzip(tileId);
  }
}

function makeManager(source: TileSource): TileManager {
  return new TileManager({
    manifest: fakeManifest(),
    source,
    parseTile,
    groundY: 0
  });
}

describe('TileManager: радиусы загрузки/выгрузки', () => {
  it('старт: желаемая сетка 3×3 вокруг тайла игрока', async () => {
    const mgr = makeManager(new FakeTileSource());
    mgr.update(750, 750, 0, 0); // tile_1_1
    await mgr.waitForIdle();

    const stats = mgr.getStats();
    expect(stats.loaded).toBe(9);
    expect(stats.failed).toBe(0);
    expect(mgr.group.children).toHaveLength(9);
    mgr.dispose();
  });

  it('шаг вправо: тайлы на чебышёве ≤2 остаются (гистерезис), новые догружаются', async () => {
    const mgr = makeManager(new FakeTileSource());
    mgr.update(750, 750, 0, 0);
    await mgr.waitForIdle();
    expect(mgr.getStats().loaded).toBe(9);

    mgr.update(1250, 750, 0, 0); // tile_2_1
    await mgr.waitForIdle();

    // 3×3(1,1) ∪ 3×3(2,1) = 4×3 = 12; tile_0_* (чебышёв 2) остаются
    expect(mgr.getStats().loaded).toBe(12);
    mgr.dispose();
  });

  it('дальше 2 квадратов: полная выгрузка + dispose', async () => {
    const mgr = makeManager(new FakeTileSource());
    mgr.update(750, 750, 0, 0);
    await mgr.waitForIdle();
    expect(mgr.getStats().loaded).toBe(9);

    mgr.update(100_000, 100_000, 0, 0); // мимо манифеста — ни одного желаемого
    await mgr.waitForIdle();

    expect(mgr.getStats().loaded).toBe(0);
    expect(mgr.group.children).toHaveLength(0);
    mgr.dispose();
  });

  it('origin-shift: группы перепозиционируются относительно нового origin', async () => {
    const mgr = makeManager(new FakeTileSource());
    mgr.update(750, 750, 700, 500);
    await mgr.waitForIdle();
    // центр tile_1_1 = (750,750) → локально (50, 250)
    const g = mgr.group.children[0]!;
    expect(g.position.x).toBeCloseTo(50, 5);
    expect(g.position.z).toBeCloseTo(250, 5);

    mgr.update(750, 750, 740, 500); // тот же тайл, origin сдвинулся
    expect(g.position.x).toBeCloseTo(10, 5);
    mgr.dispose();
  });

  it('ошибка источника: failed-счётчик, остальные тайлы грузятся, без падения', async () => {
    const src = new FakeTileSource();
    src.failIds.add('tile_1_1');
    const mgr = makeManager(src);
    mgr.update(750, 750, 0, 0);
    await mgr.waitForIdle();

    const stats = mgr.getStats();
    expect(stats.failed).toBe(1);
    expect(stats.loaded).toBe(8);
    mgr.dispose();
  });
});

describe('геометрия тайла', () => {
  it('синтетический тайл: меши строятся, координаты конечны, dispose чистит', () => {
    const shared = new RenderDisposer();
    const materials = createTileMaterials(shared);
    const built = buildTileGroup(parseTile(fakeTileGzip('tile_1_1')), materials, 0);

    // дороги + разметка + стены + крыша + ствол + крона → как минимум 6 мешей
    expect(built.group.children.length).toBeGreaterThanOrEqual(6);

    let tris = 0;
    let allFinite = true;
    built.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const pos = obj.geometry.getAttribute('position');
      tris += pos.count / 3;
      for (let i = 0; i < pos.count && allFinite; i++) {
        if (
          !Number.isFinite(pos.getX(i)) ||
          !Number.isFinite(pos.getY(i)) ||
          !Number.isFinite(pos.getZ(i))
        ) {
          allFinite = false;
        }
      }
    });
    expect(tris).toBeGreaterThan(0);
    expect(allFinite).toBe(true);

    // Ни существующие, ни новые кроны не пересекают полосу асфальта.
    const crowns = built.group.getObjectByName('tile-crowns');
    expect(crowns).toBeInstanceOf(THREE.Mesh);
    const crownPos = (crowns as THREE.Mesh).geometry.getAttribute('position');
    let minRoadClearance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < crownPos.count; i++) {
      const x = crownPos.getX(i);
      const z = crownPos.getZ(i);
      const closestX = Math.max(-240, Math.min(240, x));
      minRoadClearance = Math.min(minRoadClearance, Math.hypot(x - closestX, z) - 4);
    }
    expect(minRoadClearance).toBeGreaterThan(0.4);

    built.disposer.disposeAll();
    expect(built.disposer.getCount()).toBe(0);
    shared.disposeAll();
  });
});

describe.runIf(HAS_REAL_MAP)('реальные данные newmap/', () => {
  it('tile_6_6: сборка мешей без NaN, dispose чистит все ресурсы', () => {
    const bytes = new Uint8Array(readFileSync(join(REAL_MAP_DIR, 'tile_6_6.json.gz')));
    const tile = parseTile(bytes);
    expect(tile.tile_id).toBe('tile_6_6');

    const shared = new RenderDisposer();
    const materials = createTileMaterials(shared);
    const built = buildTileGroup(tile, materials, 0);

    // В тайле ~665 фич по 11 слоям — мешей минимум по основным слоям
    expect(built.group.children.length).toBeGreaterThanOrEqual(8);

    let allFinite = true;
    built.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const pos = obj.geometry.getAttribute('position');
      for (let i = 0; i < pos.count && allFinite; i++) {
        if (
          !Number.isFinite(pos.getX(i)) ||
          !Number.isFinite(pos.getY(i)) ||
          !Number.isFinite(pos.getZ(i))
        ) {
          allFinite = false;
        }
      }
    });
    expect(allFinite).toBe(true);

    built.disposer.disposeAll();
    expect(built.disposer.getCount()).toBe(0);
    shared.disposeAll();
  });

  it('core.json: WireGraph из контактных пар → катенари, старт-поза конечна', () => {
    const core = parseCoreMap(new Uint8Array(readFileSync(join(REAL_MAP_DIR, 'core.json.gz'))));
    const graph = buildWireGraphFromCore(core);

    // 8 vehicle-маршрутов × пара left/right → 8 рёбер, 16 опор
    expect(graph.edges).toHaveLength(8);
    expect(graph.nodes).toHaveLength(16);
    for (const e of graph.edges) {
      expect(e.wireSpacingM).toBeCloseTo(0.96, 5);
      expect((e.controlPoints ?? []).length).toBeGreaterThan(0);
    }

    const catenary = wireGraphToCatenaryConfig(graph);
    expect(catenary.segments.length).toBeGreaterThan(0);

    const start = coreStartPose(core, '7_forward');
    expect(Number.isFinite(start.x)).toBe(true);
    expect(Number.isFinite(start.z)).toBe(true);
    expect(Number.isFinite(start.yawRad)).toBe(true);
    expect(start.routeId).toBe('7_forward');

    // Спавн стоит на полотне (не в траве), но не на оси дороги: маршрут
    // идёт по выделенной полосе (+3.5 м от центра), там же провода — иначе
    // штанги висят над соседней полосой и сходят.
    let nearest: { dist: number; halfW: number } | null = null;
    for (const c of core.road_corridors) {
      if (!(c.route_refs?.includes('7_forward') ?? false)) continue;
      const dx = c.x2 - c.x1;
      const dz = c.z2 - c.z1;
      const len2 = dx * dx + dz * dz;
      const t =
        len2 > 0
          ? Math.max(0, Math.min(1, ((start.x - c.x1) * dx + (start.z - c.z1) * dz) / len2))
          : 0;
      const dist = Math.hypot(start.x - (c.x1 + t * dx), start.z - (c.z1 + t * dz));
      const halfW = ((c.rendered_lanes ?? 4) * (c.lane_width_m ?? 3.5)) / 2;
      if (!nearest || dist < nearest.dist) nearest = { dist, halfW };
    }
    expect(nearest).not.toBeNull();
    // На асфальте (с запасом до кромки), но не по центру дороги.
    expect(nearest!.dist).toBeLessThan(nearest!.halfW - 0.5);
    expect(nearest!.dist).toBeGreaterThan(2);
    const vp = core.vehicle_paths['7_forward'] as { blocks?: number[][][] } | undefined;
    const firstPt = vp?.blocks?.[0]?.[0];
    expect(firstPt).toBeDefined();
    const distFromRouteStart = Math.hypot(
      start.x - firstPt![0]!,
      start.z - firstPt![1]!
    );
    expect(distFromRouteStart).toBeGreaterThanOrEqual(15);
  });
});
