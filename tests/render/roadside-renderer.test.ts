import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as THREE from 'three';
import {
  type RoadsideConfig,
  type SimSettingsConfig,
  validateCatenaryConfig,
  validateRoadsideConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '@config/index';
import {
  createRoadsideMesh,
  generateRoadsideDescriptors,
  ROADSIDE_CATEGORIES,
  RoadsideBudgetExceededError,
  TrolleybusRenderer
} from '@render/index';
import { describe, expect, it, vi } from 'vitest';
import * as backendFactory from '../../src/render/backend/renderer-factory';
import { resolveShadowProfile } from '../../src/render/backend/renderer-factory';
import { RenderDisposer } from '../../src/render/memory/disposer';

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
const roadsideCfg = validateRoadsideConfig(
  JSON.parse(readFileSync(join(root, 'configs/roadside.json'), 'utf8'))
);

describe('render/world/roadside-renderer (15.A.2 InstancedMesh city)', () => {
  it('creates 0 InstancedMesh and 0 GPU resources when graphics.roadside is false', () => {
    const offSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: {
        ...simSettings.graphics!,
        roadside: false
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
      roadsideCfg
    );

    try {
      expect(offRenderer.getRoadsideGroup()).toBeNull();
      expect(offRenderer.getSceneChildCount()).toBe(baseRenderer.getSceneChildCount());
      expect(offRenderer.getTrackedResourceCount()).toBe(baseRenderer.getTrackedResourceCount());
    } finally {
      baseRenderer.dispose();
      offRenderer.dispose();
    }
  });

  it('creates exactly 3 InstancedMesh (one per category) with matching descriptor counts and matrices when graphics.roadside is true', () => {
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
      graphics: { ...simSettings.graphics!, roadside: false }
    };
    const onSettings: SimSettingsConfig = {
      ...simSettings,
      graphics: { ...simSettings.graphics!, roadside: true }
    };

    const baseRenderer = new TrolleybusRenderer(
      fakeCanvas,
      ziu9,
      baseSettings,
      testWire,
      testStops,
      undefined,
      roadsideCfg
    );
    const onRenderer = new TrolleybusRenderer(
      fakeCanvas,
      ziu9,
      onSettings,
      testWire,
      testStops,
      undefined,
      roadsideCfg
    );

    try {
      const group = onRenderer.getRoadsideGroup();
      expect(group).not.toBeNull();
      expect(onRenderer.getSceneChildCount()).toBe(baseRenderer.getSceneChildCount() + 1);

      const instancedMeshes = group!.children.filter(
        (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh
      );
      expect(instancedMeshes).toHaveLength(ROADSIDE_CATEGORIES.length);

      const descriptors = generateRoadsideDescriptors(
        roadsideCfg,
        roadsideCfg.seed,
        onSettings.graphics?.roadsideBudget
      );

      const expectedMatrix = new THREE.Matrix4();
      const actualMatrix = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const yAxis = new THREE.Vector3(0, 1, 0);

      for (const category of ROADSIDE_CATEGORIES) {
        const expected = descriptors.filter((d) => d.category === category);
        const mesh = group!.getObjectByName(`roadside-${category}`);
        expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
        const im = mesh as THREE.InstancedMesh;
        expect(im.count).toBe(expected.length);
        expect(im.material).toBeInstanceOf(THREE.MeshLambertMaterial);
        expect(im.castShadow).toBe(false);
        expect(im.receiveShadow).toBe(false);

        for (let i = 0; i < expected.length; i++) {
          const d = expected[i]!;
          pos.set(d.position.x, d.position.y, d.position.z);
          quat.setFromAxisAngle(yAxis, d.rotationYRad);
          scale.set(d.scale.x, d.scale.y, d.scale.z);
          expectedMatrix.compose(pos, quat, scale);
          im.getMatrixAt(i, actualMatrix);
          for (let e = 0; e < 16; e++) {
            expect(actualMatrix.elements[e]).toBeCloseTo(
              Math.fround(expectedMatrix.elements[e]!),
              5
            );
          }
        }
      }

      // Проверяем, что добавилось ровно 3 draw calls (по одному на категорию) и корректно считается число инстансов
      const baseStats = {
        geometries: 0,
        textures: 0,
        calls: 0,
        triangles: 0,
        programs: 0,
        roadsideInstances: 0
      };
      const onStats = {
        geometries: 0,
        textures: 0,
        calls: 0,
        triangles: 0,
        programs: 0,
        roadsideInstances: 0
      };
      baseRenderer.render();
      onRenderer.render();
      baseRenderer.getRenderMemoryStats(baseStats);
      onRenderer.getRenderMemoryStats(onStats);
      expect(onStats.calls).toBe(baseStats.calls + 3);
      expect(baseRenderer.getRoadsideInstanceCount()).toBe(0);
      expect(onRenderer.getRoadsideInstanceCount()).toBe(descriptors.length);
      expect(onStats.roadsideInstances).toBe(descriptors.length);
    } finally {
      baseRenderer.dispose();
      onRenderer.dispose();
      spy.mockRestore();
    }
  });

  it('throws RoadsideBudgetExceededError without allocating GPU resources when budget is exceeded', () => {
    const tightConfig: RoadsideConfig = {
      ...roadsideCfg,
      categories: {
        ...roadsideCfg.categories,
        curb: {
          ...roadsideCfg.categories.curb,
          densityPerMeter: 5.0
        }
      }
    };

    const disposer = new RenderDisposer();
    try {
      expect(() =>
        createRoadsideMesh(
          tightConfig,
          {
            ...simSettings.graphics!,
            roadside: true,
            roadsideBudget: {
              maxInstancesPerCategory: 5000,
              maxDrawCalls: 20,
              maxTotalInstances: 50
            }
          },
          disposer
        )
      ).toThrow(RoadsideBudgetExceededError);
      expect(disposer.getCount()).toBe(0);
    } finally {
      disposer.disposeAll();
    }
  });
});
