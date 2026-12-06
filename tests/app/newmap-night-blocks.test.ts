/**
 * Ночные блоки (КС/UI, светофоры, ширина дорог):
 *  1) провода новой карты строго на оси vehicle_paths (проекция после
 *     сглаживания — «провод над тротуаром» исключён);
 *  2) светофоры на перекрёстках маршрутов: цикл Г→Ж→К по игровому времени;
 *  3) RoadWidthIndex: приоритет тайлов (style.width_m) над core-коридорами;
 *  4) StreetLightSystem.setTileSpots: фонари из тайлов заменяют демо-полосу.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCoreMap } from '../../src/core/city/core-map-loader';
import { buildWireGraphFromCore } from '../../src/core/city/core-wire-graph';
import { NewMapSignalSystem } from '../../src/core/traffic/newmap-signals';
import { RoadWidthIndex } from '../../src/render/world/tiles/road-width-index';
import { StreetLightSystem } from '../../src/render/world/street-light-renderer';
import { RenderDisposer } from '../../src/render/memory/disposer';

const REAL_MAP_DIR = join(process.cwd(), 'newmap');
const hasRealCore = existsSync(join(REAL_MAP_DIR, 'core.json.gz'));

function distToPath(
  px: number,
  pz: number,
  path: readonly (readonly number[])[]
): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const ax = a[0]!;
    const az = a[1]!;
    const dx = b[0]! - ax;
    const dz = b[1]! - az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + dx * t), pz - (az + dz * t)));
  }
  return best;
}

describe.runIf(hasRealCore)('newmap: провода на оси маршрута (блок «проводы»)', () => {
  it('controlPoints каждого ребра лежат на vehicle_paths (смещение < 1 м)', () => {
    const core = parseCoreMap(new Uint8Array(readFileSync(join(REAL_MAP_DIR, 'core.json.gz'))));
    const graph = buildWireGraphFromCore(core);
    expect(graph.edges.length).toBeGreaterThan(0);

    let maxDev = 0;
    for (const e of graph.edges) {
      const routeId = e.id.replace(/^e-/, '');
      const path = (
        core.vehicle_paths as Record<string, { blocks?: number[][][] }>
      )[routeId]?.blocks?.[0];
      expect(path, `нет vehicle_paths для ${routeId}`).toBeTruthy();
      for (const p of e.controlPoints ?? []) {
        maxDev = Math.max(maxDev, distToPath(p.x, p.z, path!));
      }
      for (const n of [graph.nodes.find((x) => x.id === e.fromNodeId), graph.nodes.find((x) => x.id === e.toNodeId)]) {
        if (n) maxDev = Math.max(maxDev, distToPath(n.position.x, n.position.z, path!));
      }
    }
    expect(maxDev).toBeLessThan(1);
  });
});

describe.runIf(hasRealCore)('newmap: светофоры на перекрёстках маршрутов (блок «светофоры»)', () => {
  it('посты вдоль route7, все в пределах45 м от пути, цикл Г→Ж→К', () => {
    const core = parseCoreMap(new Uint8Array(readFileSync(join(REAL_MAP_DIR, 'core.json.gz'))));
    const signals = NewMapSignalSystem.build(core, '7_forward');
    const posts = signals.getPosts();
    expect(posts.length).toBeGreaterThanOrEqual(5);
    expect(posts.length).toBeLessThanOrEqual(128);

    const pathRaw = (core.vehicle_paths as Record<string, { blocks?: number[][][] }>)[
      '7_forward'
    ]?.blocks?.[0];
    expect(pathRaw).toBeTruthy();
    const path = pathRaw ?? [];
    for (const p of posts) {
      expect(distToPath(p.postX, p.postZ, path)).toBeLessThan(45);
      expect(Math.hypot(p.approachDirX, p.approachDirZ)).toBeCloseTo(1, 3);
    }

    // Цикл фаз: за симуляцию33 с пост проходит все три цвета
    const colors = new Set<string>();
    for (let t = 0; t < 33; t += 0.5) {
      signals.simTimeSec = t;
      colors.add(signals.getPostColor(posts[0]!));
    }
    expect([...colors].sort()).toEqual(['green', 'red', 'yellow']);
  });
});

describe('RoadWidthIndex: ширина проезжейной части (блок «опоры КС»)', () => {
  it('приоритет тайлов (style.width_m) над core-коридорами, дефолт7 м', () => {
    const idx = new RoadWidthIndex();
    idx.addCoreCorridors([
      { x1: 0, z1: 0, x2: 100, z2: 0, rendered_lanes: 4, lane_width_m: 2.5 }
    ]);
    expect(idx.widthAt(50, 2)).toBeCloseTo(10, 5); // 4 × 2.5 из core

    idx.addTileRoads({
      tile_id: 'tile_0_0',
      bbox_m: [0, 0, 500, 500],
      layers: {
        roads: [
          {
            geometry: { type: 'LineString', coordinates: [[0, 0], [100, 0]] },
            style: { width_m: 14 }
          }
        ]
      }
    });
    expect(idx.widthAt(50, 2)).toBeCloseTo(14, 5); // тайл важнее коридора
    expect(idx.widthAt(5000, 5000)).toBe(7); // дальше дорог — дефолт
  });
});

describe('StreetLightSystem: фонари из тайлов (блок «день/ночь»)', () => {
  it('setTileSpots заменяет стартовый набор (демо-полоса)', () => {
    const disposer = new RenderDisposer();
    try {
      const sys = new StreetLightSystem(false, disposer);
      const before = sys.getLightCount();
      expect(before).toBeGreaterThan(0); // демо-полоса по умолчанию
      sys.setTileSpots([
        { x: 1600, z: 8800, inwardX: -1, inwardZ: 0 },
        { x: 1650, z: 8800, inwardX: 0, inwardZ: 1 },
        { x: 1700, z: 8800, inwardX: 1, inwardZ: 0 }
      ]);
      expect(sys.getLightCount()).toBe(3);
      sys.setTileSpots([]);
      expect(sys.getLightCount()).toBe(0);
    } finally {
      disposer.disposeAll();
    }
  });
});
