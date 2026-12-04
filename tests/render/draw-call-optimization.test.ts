import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { TrolleybusRenderer } from '@render/index';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { prepareLoadedVehicleScene } from '../../src/render/vehicle/model-loader';
import { describe, expect, it } from 'vitest';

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

describe('render draw-call optimization (batched catenary/stops/gizmo/lanes + GLB shadows)', () => {
  it('batches catenary masts/arms, wire shadows, stops, gizmo, and lane markings into minimal meshes', () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings, testWire, testStops);
    try {
      const scene = (renderer as unknown as { scene: THREE.Scene }).scene;

      const catGroup = scene.getObjectByName('catenary-group')!;
      expect(catGroup.getObjectByName('catenary-masts')).toBeInstanceOf(THREE.InstancedMesh);
      expect(catGroup.getObjectByName('catenary-arms')).toBeInstanceOf(THREE.InstancedMesh);
      expect(catGroup.getObjectByName('catenary-wire-shadows-merged')).toBeInstanceOf(THREE.Mesh);

      let catDrawables = 0;
      catGroup.traverse((o) => {
        if (o instanceof THREE.Mesh) catDrawables += 1;
      });
      expect(catDrawables).toBeLessThanOrEqual(16);

      const stopsGroup = scene.getObjectByName('stops-group')!;
      expect(stopsGroup.getObjectByName('stops-platforms')).toBeInstanceOf(THREE.InstancedMesh);
      let stopDrawables = 0;
      stopsGroup.traverse((o) => {
        if (o instanceof THREE.Mesh) stopDrawables += 1;
      });
      expect(stopDrawables).toBeLessThanOrEqual(14);

      const groundGroup = scene.getObjectByName('ground-group')!;
      expect(groundGroup.getObjectByName('road-lane-markings')).toBeInstanceOf(THREE.Mesh);
      let groundDrawables = 0;
      groundGroup.traverse((o) => {
        if (o instanceof THREE.Mesh) groundDrawables += 1;
      });
      expect(groundDrawables).toBe(2);

      const worldGizmo = scene.getObjectByName('directional-axes-gizmo')!;
      let gizmoDrawables = 0;
      worldGizmo.traverse((o) => {
        if (o instanceof THREE.Mesh) gizmoDrawables += 1;
      });
      expect(gizmoDrawables).toBe(1);
    } finally {
      renderer.dispose();
    }
  });

  it('merges static GLB body meshes and restricts shadow casters to outer body & tires', async () => {
    const g = globalThis as unknown as {
      self?: unknown;
      createImageBitmap?: (blob: unknown) => Promise<{ width: number; height: number; close(): void }>;
    };
    const prevSelf = g.self;
    const prevCreateImageBitmap = g.createImageBitmap;
    g.self = globalThis;
    g.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });

    const disposer = new RenderDisposer();
    try {
      const glbBuf = readFileSync(join(root, 'public/models/trolleybus.glb'));
      const arrayBuf = glbBuf.buffer.slice(glbBuf.byteOffset, glbBuf.byteOffset + glbBuf.byteLength);
      const loader = new GLTFLoader();
      const gltf = await new Promise<{ scene: THREE.Object3D }>((resolveLoad, rejectLoad) => {
        loader.parse(arrayBuf, '', resolveLoad, rejectLoad);
      });

      const prepared = prepareLoadedVehicleScene(gltf.scene, ziu9, disposer);
      let totalMeshes = 0;
      let shadowCasters = 0;
      prepared.group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          totalMeshes += 1;
          if (o.castShadow) shadowCasters += 1;
        }
      });

      // С учётом Phase 15.E (5-створчатые двери + X-разделение фар и поворотников)
      // статическая часть по-прежнему объединена, всего <= 56 мешей.
      expect(totalMeshes).toBeLessThanOrEqual(56);
      expect(prepared.group.getObjectByName('merged-body-solid-colors')).toBeDefined();
      expect(prepared.group.getObjectByName('merged-body-chassis')).toBeDefined();
      expect(shadowCasters).toBeLessThanOrEqual(6);
      expect(shadowCasters).toBeGreaterThanOrEqual(1);
    } finally {
      disposer.disposeAll();
      if (prevSelf === undefined) delete g.self;
      else g.self = prevSelf;
      if (prevCreateImageBitmap === undefined) delete g.createImageBitmap;
      else g.createImageBitmap = prevCreateImageBitmap;
    }
  });
});
