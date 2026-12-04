import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as THREE from 'three';
import {
  type SimSettingsConfig,
  validateCatenaryConfig,
  validateCityMapConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '@config/index';
import {
  CITY_ZONE_DETAILS_BUDGET,
  DEFAULT_CITY_DETAILS_SEED,
  generateCityZoneDetails,
  TrolleybusRenderer
} from '@render/index';
import { describe, expect, it, vi } from 'vitest';
import * as backendFactory from '../../src/render/backend/renderer-factory';
import { resolveShadowProfile } from '../../src/render/backend/renderer-factory';

const root = resolve(__dirname, '../..');
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const testWire = validateCatenaryConfig(
  JSON.parse(readFileSync(join(root, 'configs/catenary/test-wire.json'), 'utf8'))
);
const testStops = validateStopsConfig(
  JSON.parse(readFileSync(join(root, 'configs/stops.json'), 'utf8'))
);
const cityMapCfg = validateCityMapConfig(
  JSON.parse(readFileSync(join(root, 'configs/city-map.json'), 'utf8'))
);

describe('render/world/city-zone-renderer (15.C lakes, parks/trees, depot hangars)', () => {
  it('creates nothing (0 meshes, 0 GPU resources) when graphics.cityDetails is false', () => {
    const offSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: {
        ...simSettings.graphics!,
        cityDetails: false
      }
    };

    const baseRenderer = new TrolleybusRenderer(null, ziu9, offSettings, testWire, testStops);
    const offRenderer = new TrolleybusRenderer(
      null,
      ziu9,
      offSettings,
      testWire,
      testStops,
      undefined,
      undefined,
      cityMapCfg
    );

    try {
      expect(offRenderer.getCityZoneGroup()).toBeNull();
      expect(offRenderer.getSceneChildCount()).toBe(baseRenderer.getSceneChildCount());
      expect(offRenderer.getTrackedResourceCount()).toBe(baseRenderer.getTrackedResourceCount());
    } finally {
      baseRenderer.dispose();
      offRenderer.dispose();
    }
  });

  it('places trees deterministically strictly inside park zones and merges lakes/parks/depots', () => {
    const planA = generateCityZoneDetails(cityMapCfg, DEFAULT_CITY_DETAILS_SEED);
    const planB = generateCityZoneDetails(cityMapCfg, DEFAULT_CITY_DETAILS_SEED);
    expect(planA).toEqual(planB);
    expect(planA.trees.length).toBeGreaterThan(0);

    const parkZones = cityMapCfg.zones.filter((z) => z.type === 'park');
    for (const t of planA.trees) {
      const parentPark = parkZones.find((z) => z.id === t.parkId);
      expect(parentPark).toBeDefined();
      const halfW = parentPark!.width * 0.5;
      const halfD = parentPark!.depth * 0.5;
      expect(t.x).toBeGreaterThan(parentPark!.x - halfW);
      expect(t.x).toBeLessThan(parentPark!.x + halfW);
      expect(t.z).toBeGreaterThan(parentPark!.z - halfD);
      expect(t.z).toBeLessThan(parentPark!.z + halfD);
    }

    const onSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: {
        ...simSettings.graphics!,
        cityDetails: true
      }
    };

    const renderer = new TrolleybusRenderer(
      null,
      ziu9,
      onSettings,
      testWire,
      testStops,
      undefined,
      undefined,
      cityMapCfg
    );

    try {
      const group = renderer.getCityZoneGroup();
      expect(group).not.toBeNull();

      // Озёра объединены в один прозрачный Mesh (opacity 0.8, цвет 0x3b82f6)
      const lakesMesh = group!.getObjectByName('city-lakes-merged') as THREE.Mesh;
      expect(lakesMesh).toBeInstanceOf(THREE.Mesh);
      const lakeMat = lakesMesh.material as THREE.MeshLambertMaterial;
      expect(lakeMat).toBeInstanceOf(THREE.MeshLambertMaterial);
      expect(lakeMat.transparent).toBe(true);
      expect(lakeMat.opacity).toBeCloseTo(0.8, 5);
      expect(lakeMat.color.getHex()).toBe(0x3b82f6);

      // Парки: газон + 2 InstancedMesh деревьев (проверяем матрицы инстансов)
      const parksMesh = group!.getObjectByName('city-parks-merged') as THREE.Mesh;
      expect(parksMesh).toBeInstanceOf(THREE.Mesh);
      expect((parksMesh.material as THREE.MeshLambertMaterial).color.getHex()).toBe(0x22c55e);

      const trunks = group!.getObjectByName('city-park-tree-trunks') as THREE.InstancedMesh;
      const crowns = group!.getObjectByName('city-park-tree-crowns') as THREE.InstancedMesh;
      expect(trunks).toBeInstanceOf(THREE.InstancedMesh);
      expect(crowns).toBeInstanceOf(THREE.InstancedMesh);
      expect(trunks.count).toBe(planA.trees.length);
      expect(crowns.count).toBe(planA.trees.length);

      const mat4 = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      for (let i = 0; i < trunks.count; i++) {
        trunks.getMatrixAt(i, mat4);
        pos.setFromMatrixPosition(mat4);
        const insideSomePark = parkZones.some(
          (p) =>
            pos.x > p.x - p.width * 0.5 &&
            pos.x < p.x + p.width * 0.5 &&
            pos.z > p.z - p.depth * 0.5 &&
            pos.z < p.z + p.depth * 0.5
        );
        expect(insideSomePark).toBe(true);
      }

      // Депо: бетонные площадки и серые ангары
      expect(group!.getObjectByName('city-depots-merged')).toBeInstanceOf(THREE.Mesh);
      expect(group!.getObjectByName('city-depot-hangars-merged')).toBeInstanceOf(THREE.Mesh);
    } finally {
      renderer.dispose();
    }
  });

  it('stays strictly within CITY_ZONE_DETAILS_BUDGET for draw calls and tree instance counts', () => {
    const plan = generateCityZoneDetails(cityMapCfg, DEFAULT_CITY_DETAILS_SEED);
    expect(plan.trees.length).toBeLessThanOrEqual(CITY_ZONE_DETAILS_BUDGET.maxTotalTrees);

    const makeStubBackend = () => {
      const fakeRenderer = {
        info: {
          memory: { geometries: 0, textures: 0 },
          render: { calls: 0, triangles: 0 }
        },
        shadowMap: { enabled: true, type: THREE.PCFShadowMap },
        setSize: vi.fn(),
        render: vi.fn((scene: THREE.Scene) => {
          let drawCalls = 0;
          scene.traverseVisible((obj) => {
            if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
              drawCalls += 1;
            }
          });
          fakeRenderer.info.render.calls = drawCalls;
        }),
        dispose: vi.fn()
      };
      return {
        renderer: fakeRenderer as unknown as THREE.WebGLRenderer,
        info: { backend: 'webgl2' as const, webGpuAvailable: false },
        shadowProfile: resolveShadowProfile(simSettings.graphics, false)
      };
    };

    const spy = vi
      .spyOn(backendFactory, 'createRendererBackend')
      .mockImplementation(() => makeStubBackend());
    const fakeCanvas = { clientWidth: 1280, clientHeight: 720 } as HTMLCanvasElement;

    const baseSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: { ...simSettings.graphics!, cityDetails: false }
    };
    const onSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: { ...simSettings.graphics!, cityDetails: true }
    };

    const baseRenderer = new TrolleybusRenderer(
      fakeCanvas,
      ziu9,
      baseSettings,
      testWire,
      testStops,
      undefined,
      undefined,
      cityMapCfg
    );
    const onRenderer = new TrolleybusRenderer(
      fakeCanvas,
      ziu9,
      onSettings,
      testWire,
      testStops,
      undefined,
      undefined,
      cityMapCfg
    );

    try {
      const baseStats = { geometries: 0, textures: 0, calls: 0, triangles: 0 };
      const onStats = { geometries: 0, textures: 0, calls: 0, triangles: 0 };
      baseRenderer.render();
      onRenderer.render();
      baseRenderer.getRenderMemoryStats(baseStats);
      onRenderer.getRenderMemoryStats(onStats);

      const addedCalls = onStats.calls - baseStats.calls;
      expect(addedCalls).toBeGreaterThan(0);
      expect(addedCalls).toBeLessThanOrEqual(CITY_ZONE_DETAILS_BUDGET.maxDrawCalls);
    } finally {
      baseRenderer.dispose();
      onRenderer.dispose();
      spy.mockRestore();
    }
  });
});
