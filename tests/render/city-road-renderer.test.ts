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
import { buildCityRenderDescriptors, TrolleybusRenderer } from '@render/index';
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

describe('render/world/city-road-renderer (15.B avenues, medians, depots, zones)', () => {
  it('creates 0 InstancedMesh and 0 GPU resources when graphics.cityRoads is false', () => {
    const offSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: {
        ...simSettings.graphics!,
        cityRoads: false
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
      expect(offRenderer.getCityRoadGroup()).toBeNull();
      expect(offRenderer.getSceneChildCount()).toBe(baseRenderer.getSceneChildCount());
      expect(offRenderer.getTrackedResourceCount()).toBe(baseRenderer.getTrackedResourceCount());
    } finally {
      baseRenderer.dispose();
      offRenderer.dispose();
    }
  });

  it('creates 6 InstancedMesh layers (zone, depot, asphalt, median, sidewalk, marking) with MeshLambertMaterial when graphics.cityRoads is true', () => {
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
      graphics: { ...simSettings.graphics!, cityRoads: false }
    };
    const onSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: { ...simSettings.graphics!, cityRoads: true }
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
      const group = onRenderer.getCityRoadGroup();
      expect(group).not.toBeNull();
      expect(onRenderer.getSceneChildCount()).toBe(baseRenderer.getSceneChildCount() + 1);

      const expectedLayers = ['zone', 'depot', 'asphalt', 'median', 'sidewalk', 'marking'] as const;
      const instancedMeshes = group!.children.filter(
        (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh
      );
      expect(instancedMeshes).toHaveLength(expectedLayers.length);

      const descriptors = buildCityRenderDescriptors(cityMapCfg);
      for (const layer of expectedLayers) {
        const expectedCount = descriptors.filter((d) => d.layer === layer).length;
        const mesh = group!.getObjectByName(`city-${layer}-instanced`) as THREE.InstancedMesh;
        expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
        expect(mesh.material).toBeInstanceOf(THREE.MeshLambertMaterial);
        expect(mesh.castShadow).toBe(false);
        expect(mesh.count).toBe(expectedCount);
      }

      // Проверяем визуализацию зон (синие озера, зелёные парки) и серых депо
      const zoneMesh = group!.getObjectByName('city-zone-instanced') as THREE.InstancedMesh;
      expect(zoneMesh.count).toBe(cityMapCfg.zones.length);
      const depotMesh = group!.getObjectByName('city-depot-instanced') as THREE.InstancedMesh;
      expect(depotMesh.count).toBe(cityMapCfg.depots.length);

      const tmpColor = new THREE.Color();
      const lakeIdx = cityMapCfg.zones.findIndex((z) => z.type === 'lake');
      const parkIdx = cityMapCfg.zones.findIndex((z) => z.type === 'park');
      zoneMesh.getColorAt(lakeIdx, tmpColor);
      expect(tmpColor.b).toBeGreaterThan(tmpColor.r);
      zoneMesh.getColorAt(parkIdx, tmpColor);
      expect(tmpColor.g).toBeGreaterThan(tmpColor.r);
      depotMesh.getColorAt(0, tmpColor);
      expect(Math.abs(tmpColor.r - tmpColor.b)).toBeLessThan(0.15);

      const baseStats = { geometries: 0, textures: 0, calls: 0, triangles: 0 };
      const onStats = { geometries: 0, textures: 0, calls: 0, triangles: 0 };
      baseRenderer.render();
      onRenderer.render();
      baseRenderer.getRenderMemoryStats(baseStats);
      onRenderer.getRenderMemoryStats(onStats);
      expect(onStats.calls).toBe(baseStats.calls + expectedLayers.length);
    } finally {
      baseRenderer.dispose();
      onRenderer.dispose();
      spy.mockRestore();
    }
  });
});
