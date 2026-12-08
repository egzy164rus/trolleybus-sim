/**
 * Блок2 (материалы): normal maps из canvas, металлические окна, ночной emissive.
 * В Node нет document → фабрики текстур возвращают null, материалы остаются
 * на fallback-цветах; проверяем контракты, которые не зависят от canvas.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TileManager, type TileManifest } from '../../src/render/world/tiles/tile-manager';
import {
  buildTileGroup,
  createTileMaterials,
  type TileMaterials
} from '../../src/render/world/tiles/tile-geometry';
import { deriveNormalMap, createFacadeTexture } from '../../src/render/world/texture-factory';
import type { TileSource } from '../../src/render/world/tiles/tile-source';
import { parseTile } from '../../src/core/city/core-map-loader';
import { RenderDisposer } from '../../src/render/memory/disposer';
import type { TileData } from '../../src/render/world/tiles/tile-geometry';

class NeverSource implements TileSource {
  public async loadTileGzip(): Promise<Uint8Array> {
    throw new Error('not used');
  }
}

function tinyManifest(): TileManifest {
  return {
    tile_size_m: 500,
    core_file: 'core.json.gz',
    tile_count: 1,
    total_features: 0,
    tiles: [
      {
        tile_id: 'tile_0_0',
        file: 'tiles/tile_0_0.json.gz',
        bbox_m: [0, 0, 500, 500],
        counts: {},
        total: 0
      }
    ]
  };
}

function makeManager(): TileManager {
  return new TileManager({
    manifest: tinyManifest(),
    source: new NeverSource(),
    parseTile,
    groundY: 0
  });
}

/** Приватное поле materials — только для проверок контракта в тестах. */
function materialsOf(mgr: TileManager): TileMaterials {
  return (mgr as unknown as { materials: TileMaterials }).materials;
}

const syntheticTile: TileData = {
  tile_id: 'tile_0_0',
  bbox_m: [0, 0, 500, 500],
  layers: {
    buildings: [
      {
        footprint: [
          [100, 100],
          [140, 100],
          [140, 140],
          [100, 140],
          [100, 100]
        ],
        height_m: 12
      }
    ]
  }
};

describe('Блок2: материалы тайлов без canvas (fallback)', () => {
  it('текстурные фабрики в Node дают null, материалы — fallback-цвета', () => {
    const d = new RenderDisposer();
    const m = createTileMaterials(d);

    expect(createFacadeTexture(d)).toBeNull();
    // deriveNormalMap от null-текстуры не падает.
    expect(deriveNormalMap(d, null as unknown as THREE.CanvasTexture)).toBeNull();

    expect(m.wall.map).toBeNull();
    expect(m.wall.normalMap).toBeNull();
    expect(m.wall.metalnessMap).toBeNull();
    expect(m.wall.emissiveMap).toBeNull();
    expect(m.wall.color.getHex()).toBe(0xc9bcaa);
    expect(m.wall.emissive.getHex()).toBe(0x000000);
    expect(m.wall.emissiveIntensity).toBe(0);
    expect(m.wall.metalness).toBe(0);

    expect(m.road.color.getHex()).toBe(0x59626f);
    expect(m.road.normalMap).toBeNull();
    expect(m.grass.color.getHex()).toBe(0xb9cf96);
    d.disposeAll();
  });

  it('setNightFactor: emissive окон 0 → 1.15, клампинг, идемпотентность', () => {
    const mgr = makeManager();
    const wall = materialsOf(mgr).wall;

    expect(wall.emissiveIntensity).toBe(0);
    mgr.setNightFactor(1);
    expect(wall.emissiveIntensity).toBeCloseTo(1.15, 6);
    mgr.setNightFactor(0.5);
    expect(wall.emissiveIntensity).toBeCloseTo(0.575, 6);
    mgr.setNightFactor(-3);
    expect(wall.emissiveIntensity).toBe(0);
    mgr.setNightFactor(7);
    expect(wall.emissiveIntensity).toBeCloseTo(1.15, 6);
    mgr.setNightFactor(0);
    expect(wall.emissiveIntensity).toBe(0);
    mgr.dispose();
  });

  it('синтетический тайл: меш стен строится с общим материалом wall', () => {
    const shared = new RenderDisposer();
    const materials = createTileMaterials(shared);
    const built = buildTileGroup(syntheticTile, materials, 0);
    const walls: THREE.Mesh[] = [];
    built.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material === materials.wall) walls.push(o);
    });
    expect(walls.length).toBeGreaterThan(0);
    built.disposer.disposeAll();
    shared.disposeAll();
  });
});
