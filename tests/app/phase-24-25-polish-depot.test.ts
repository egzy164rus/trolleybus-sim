import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { DebugHud } from '../../src/app/hud/debug-hud';
import {
  validateCityMapConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '../../src/config';
import { generateWireFromMap, wireGraphToCatenaryConfig } from '../../src/core';
import { TrolleybusRenderer } from '../../src/render';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { prepareLoadedVehicleScene } from '../../src/render/vehicle/model-loader';
import { createCatenaryMesh } from '../../src/render/world/catenary-mesh';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const stopsCfg = validateStopsConfig(
  JSON.parse(readFileSync(join(root, 'configs/stops.json'), 'utf8'))
);
const cityMapCfg = validateCityMapConfig(
  JSON.parse(readFileSync(join(root, 'configs/city-map.json'), 'utf8'))
);

function makeMinimalDom() {
  const created: Array<Record<string, unknown>> = [];
  const makeEl = (tag: string): Record<string, unknown> => {
    const classes = new Set<string>();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      innerHTML: '',
      title: '',
      type: '',
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      children: [] as Array<Record<string, unknown>>,
      parentElement: null as Record<string, unknown> | null,
      classList: {
        add: (...cls: string[]) => cls.forEach((c) => classes.add(c)),
        remove: (...cls: string[]) => cls.forEach((c) => classes.delete(c)),
        toggle: (cls: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) classes.add(cls);
          else classes.delete(cls);
          return force;
        },
        contains: (cls: string) => classes.has(cls)
      },
      appendChild: (c: Record<string, unknown>) => {
        c.parentElement = el;
        (el.children as Array<Record<string, unknown>>).push(c);
        return c;
      },
      append: (...cs: Array<Record<string, unknown>>) => {
        for (const c of cs) {
          c.parentElement = el;
          (el.children as Array<Record<string, unknown>>).push(c);
        }
      },
      remove: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        const arr = listeners.get(t) ?? [];
        arr.push(fn);
        listeners.set(t, arr);
      },
      removeEventListener: () => {},
      dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => {
        for (const fn of listeners.get(ev.type) ?? []) fn(ev);
      },
      querySelector: (sel: string) => {
        const low = sel.toLowerCase();
        for (const c of el.children as Array<Record<string, unknown>>) {
          if ((c.tagName as string).toLowerCase() === low) return c;
          const nested = (c.querySelector as (s: string) => Record<string, unknown> | null)(sel);
          if (nested) return nested;
        }
        return null;
      }
    };
    created.push(el);
    return el;
  };
  const body = makeEl('body');
  const head = makeEl('head');
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    body,
    head,
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => created.find((e) => e.id === id) ?? null
  };
  return {
    created,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phases 24-25: Smooth catenary, 3D mirrors, salon lights, slow time & Depot upgrade', () => {
  it('24.1: smooths city catenary turns with arc controlPoints and CatmullRomCurve3 tubes', () => {
    const graph = generateWireFromMap(cityMapCfg);
    const curvedEdges = graph.edges.filter((e) => (e.controlPoints?.length ?? 0) > 0);
    expect(curvedEdges.length).toBeGreaterThan(6);

    const catCfg = wireGraphToCatenaryConfig(graph);
    const disposer = new RenderDisposer();
    const catVisual = createCatenaryMesh(catCfg, disposer, cityMapCfg.groundY);
    try {
      const leftWire = catVisual.group.getObjectByName('catenary-wires-left') as THREE.Mesh;
      const rightWire = catVisual.group.getObjectByName('catenary-wires-right') as THREE.Mesh;
      expect(leftWire).toBeInstanceOf(THREE.Mesh);
      expect(rightWire).toBeInstanceOf(THREE.Mesh);
      expect(leftWire.geometry.getAttribute('position').count).toBeGreaterThan(500);
    } finally {
      disposer.disposeAll();
    }
  });

  it('24.2 & 24.3 & 24.4: binds 3D mirror WebGLRenderTargets, toggles salon light & slow 18-min day-night cycle', async () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    const dom = makeMinimalDom();
    const hud = new DebugHud({
      onCycleCamera: () => {},
      onToggleDoors: () => {},
      onReattachPoles: () => {},
      onResetVehicle: () => {},
      onToggleInteriorLight: () => {
        hud.setInteriorLightState(renderer.toggleInteriorLight());
      }
    });

    try {
      // 24.2: WebGLRenderTarget 3D-зеркала и отключенные UI-зеркала по умолчанию
      const rts = renderer.getMirrorRenderTargets();
      expect(rts.left).toBeInstanceOf(THREE.WebGLRenderTarget);
      expect(rts.right).toBeInstanceOf(THREE.WebGLRenderTarget);
      expect(renderer.isMirrorsEnabled()).toBe(false);

      const scene = renderer.getScene();
      const mLeft = scene.getObjectByName('trolley-3d-mirror-left') as THREE.Mesh;
      const mRight = scene.getObjectByName('trolley-3d-mirror-right') as THREE.Mesh;
      expect(mLeft).toBeInstanceOf(THREE.Mesh);
      expect(mRight).toBeInstanceOf(THREE.Mesh);
      expect((mLeft.material as THREE.MeshBasicMaterial).map).toBe(rts.left.texture);
      expect((mRight.material as THREE.MeshBasicMaterial).map).toBe(rts.right.texture);

      const mirrorsBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'mirrors'
      );
      const interiorBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'interior-light'
      );
      const mirrorsSpan = (
        mirrorsBtn?.querySelector as (s: string) => Record<string, unknown> | null
      )?.('span');
      const interiorSpan = (
        interiorBtn?.querySelector as (s: string) => Record<string, unknown> | null
      )?.('span');
      expect(mirrorsSpan?.textContent).toBe('Зеркала (UI)');
      expect(interiorSpan?.textContent).toBe('Свет салона');

      // 24.3: Свет в салоне (ручной тумблер + ночное включение)
      expect(renderer.isInteriorLightEnabled()).toBe(false);
      (interiorBtn!.dispatchEvent as (e: unknown) => void)({
        type: 'click',
        stopPropagation: () => {}
      });
      expect(renderer.isInteriorLightEnabled()).toBe(true);

      // 24.4: Цикл по игровому времени (1 мин реального = 1 ч игрового →
      // сутки = 1440 с), > 5 мин ясной погоды без смены
      const env = renderer.getEnvironmentSystem();
      const t0 = env.getTimeOfDay01();
      const focus = new THREE.Vector3(0, 0, 0);
      for (let i = 0; i < 3000; i++) {
        env.update(0.1, focus); // 300с = 5 минут
      }
      const delta5Min = (env.getTimeOfDay01() - t0 + 1) % 1;
      // 300с / 1440с ≈ 0.208 (полный цикл 24 мин)
      expect(delta5Min).toBeLessThan(0.33);
      // Погода за первые 5 минут не меняется (остаётся ясной)
      expect(env.getRainIntensity()).toBe(0);

      // Проверка привязки нативных зеркал в ziu682-blue.glb
      const g = globalThis as unknown as {
        self?: unknown;
        createImageBitmap?: () => Promise<{ width: number; height: number; close: () => void }>;
      };
      g.self ??= globalThis;
      g.createImageBitmap ??= async () => ({ width: 2, height: 2, close: () => {} });
      const blueBuf = readFileSync(join(root, 'public/models/ziu682-blue.glb'));
      const loader = new GLTFLoader();
      const blueGltf = await new Promise<{ scene: THREE.Group }>((res, rej) => {
        loader.parse(
          blueBuf.buffer.slice(blueBuf.byteOffset, blueBuf.byteOffset + blueBuf.byteLength),
          '',
          res,
          rej
        );
      });
      const disposer = new RenderDisposer();
      const blueLoaded = prepareLoadedVehicleScene(blueGltf.scene, ziu9, disposer);
      expect(blueLoaded.mirrorMeshes?.left).toBeInstanceOf(THREE.Mesh);
      expect(blueLoaded.mirrorMeshes?.right).toBeInstanceOf(THREE.Mesh);
      disposer.disposeAll();
    } finally {
      hud.dispose();
      renderer.dispose();
      dom.restore();
    }
  });

  it('25: builds depot hangars with gable roofs & gates, 2-floor office, KPP, instanced fence, asphalt markings and night floodlights', () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      renderer.initCityLife(stopsCfg, undefined, cityMapCfg);
      const depotGroup = renderer.getDepotRenderer().group;
      expect(depotGroup.visible).toBe(true);

      expect(depotGroup.getObjectByName('depot-hangar-walls')).toBeInstanceOf(THREE.Mesh);
      expect(depotGroup.getObjectByName('depot-hangar-roofs')).toBeInstanceOf(THREE.Mesh);
      expect(depotGroup.getObjectByName('depot-hangar-gates')).toBeInstanceOf(THREE.Mesh);
      expect(depotGroup.getObjectByName('depot-offices-kpp')).toBeInstanceOf(THREE.Mesh);
      expect(depotGroup.getObjectByName('depot-windows')).toBeInstanceOf(THREE.Mesh);
      expect(depotGroup.getObjectByName('depot-asphalt-markings')).toBeInstanceOf(THREE.Mesh);

      const fencePanels = depotGroup.getObjectByName('depot-fence-panels') as THREE.InstancedMesh;
      const fencePosts = depotGroup.getObjectByName('depot-fence-posts') as THREE.InstancedMesh;
      const towers = depotGroup.getObjectByName('depot-floodlight-towers') as THREE.InstancedMesh;
      expect(fencePanels).toBeInstanceOf(THREE.InstancedMesh);
      expect(fencePosts).toBeInstanceOf(THREE.InstancedMesh);
      expect(towers).toBeInstanceOf(THREE.InstancedMesh);
      expect(fencePanels.count).toBeGreaterThan(20);
      expect(towers.count).toBe(cityMapCfg.depots.length * 4);

      // Прожекторы выключены днём и загораются ночью возле депо
      const depot4Pos = new THREE.Vector3(
        cityMapCfg.depots[3]!.position.x,
        0,
        cityMapCfg.depots[3]!.position.z
      );
      const floodPool0 = depotGroup.getObjectByName('depot-flood-pool-0') as THREE.PointLight;
      renderer.getDepotRenderer().update(1.0, depot4Pos);
      expect(floodPool0.intensity).toBe(0);

      renderer.getDepotRenderer().update(0.0, depot4Pos);
      expect(floodPool0.intensity).toBeGreaterThan(30);
    } finally {
      renderer.dispose();
    }
  });
});
