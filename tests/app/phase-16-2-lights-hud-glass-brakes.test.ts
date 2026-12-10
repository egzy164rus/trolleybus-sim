import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { DebugHud, isDebugHudQueryEnabled } from '../../src/app/hud/debug-hud';
import { TouchControls } from '../../src/app/input/touch-controls';
import {
  validateCityMapConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '../../src/config';
import { type SimControlCommand, SimulationCore } from '../../src/core';
import { TrolleybusRenderer } from '../../src/render';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { prepareLoadedVehicleScene } from '../../src/render/vehicle/model-loader';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const simSettingsDebugCity = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.debug-city.json'), 'utf8'))
);
const cityMapCfg = validateCityMapConfig(
  JSON.parse(readFileSync(join(root, 'configs/city-map.json'), 'utf8'))
);

const IDLE_CMD: SimControlCommand = {
  steerNorm: 0,
  throttle: 0,
  brake: 0,
  reverseGear: false,
  handbrake: false,
  doorCommand: 'none',
  reattachPoles: false,
  lowerPoles: false
};

interface MockEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  title: string;
  type: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };
  children: MockEl[];
  parentElement: MockEl | null;
  listeners: Map<string, Array<(e: unknown) => void>>;
  appendChild: (c: MockEl) => MockEl;
  append: (...cs: MockEl[]) => void;
  remove: () => void;
  setAttribute: () => void;
  getAttribute: () => null;
  addEventListener: (t: string, fn: (e: unknown) => void) => void;
  removeEventListener: () => void;
  dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => void;
  querySelector: (sel: string) => MockEl | null;
}

function makeMinimalDom() {
  const created: MockEl[] = [];

  const makeEl = (tag: string): MockEl => {
    const classes = new Set<string>();
    const el: MockEl = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      innerHTML: '',
      title: '',
      type: '',
      style: {},
      dataset: {},
      classList: {
        add: (...cls) => cls.forEach((c) => classes.add(c)),
        remove: (...cls) => cls.forEach((c) => classes.delete(c)),
        toggle: (cls, force) => {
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
        contains: (cls) => classes.has(cls)
      },
      children: [],
      parentElement: null,
      listeners: new Map<string, Array<(e: unknown) => void>>(),
      appendChild: (c: MockEl) => {
        c.parentElement = el;
        el.children.push(c);
        return c;
      },
      append: (...cs: MockEl[]) => {
        for (const c of cs) el.appendChild(c);
      },
      remove: () => {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter((c) => c !== el);
          el.parentElement = null;
        }
      },
      setAttribute: () => {},
      getAttribute: () => null,
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        const list = el.listeners.get(t) ?? [];
        list.push(fn);
        el.listeners.set(t, list);
      },
      removeEventListener: () => {},
      dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => {
        for (const fn of el.listeners.get(ev.type) ?? []) fn(ev);
      },
      querySelector: (sel: string) => {
        const low = sel.toLowerCase();
        for (const c of el.children) {
          if (c.tagName.toLowerCase() === low) return c;
          const nested = c.querySelector(sel);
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
    body,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phase 16.2: brighter headlights, night streetlights, brake lights, compact HUD & glass opacity', () => {
  it('enhances headlight SpotLights + near-fill PointLight and illuminates night streetlights only at night', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(
      null,
      ziu9,
      simSettingsDebugCity,
      undefined,
      undefined,
      undefined,
      undefined,
      cityMapCfg
    );

    try {
      const scene = renderer.getScene();
      const leftSpot = scene.getObjectByName('headlight-spot-left') as THREE.SpotLight;
      const rightSpot = scene.getObjectByName('headlight-spot-right') as THREE.SpotLight;
      const nearFill = scene.getObjectByName('headlight-near-fill') as THREE.PointLight;

      expect(leftSpot).toBeInstanceOf(THREE.SpotLight);
      expect(rightSpot).toBeInstanceOf(THREE.SpotLight);
      expect(nearFill).toBeInstanceOf(THREE.PointLight);
      expect(leftSpot.intensity).toBeGreaterThanOrEqual(60);
      expect(leftSpot.distance).toBeGreaterThanOrEqual(80);
      expect(nearFill.intensity).toBeGreaterThan(10);

      renderer.toggleHeadlights();
      expect(leftSpot.intensity).toBe(0);
      expect(nearFill.intensity).toBe(0);
      renderer.toggleHeadlights();
      expect(leftSpot.intensity).toBeGreaterThanOrEqual(60);

      // Уличные фонари вдоль городских дорог: днём выключены, ночью загораются
      const streetLights = renderer.getStreetLightSystem();
      expect(streetLights.getLightCount()).toBeGreaterThan(20);
      expect(scene.getObjectByName('street-light-poles')).toBeInstanceOf(THREE.InstancedMesh);
      expect(scene.getObjectByName('street-light-lamps')).toBeInstanceOf(THREE.InstancedMesh);

      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      renderer.update(prev, curr, 1.0);
      expect(streetLights.getNightFactor()).toBe(0);
      expect(streetLights.getLampEmissiveIntensity()).toBe(0);
      expect(streetLights.getActivePointLightIntensity()).toBe(0);

      renderer.getEnvironmentSystem().setDayNightMode('night');
      const nightSnap = { ...curr, simTimeSec: curr.simTimeSec + 0.05 };
      renderer.update(curr, nightSnap, 1.0);
      expect(streetLights.getNightFactor()).toBeGreaterThan(0.8);
      expect(streetLights.getLampEmissiveIntensity()).toBeGreaterThan(2.5);
      expect(streetLights.getActivePointLightIntensity()).toBeGreaterThan(25);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('binds brake lights across all 3 GLB models and sinara, and reduces glazing opacity to 0.15-0.25', async () => {
    const g = globalThis as unknown as {
      self?: unknown;
      createImageBitmap?: () => Promise<{ width: number; height: number; close: () => void }>;
    };
    g.self ??= globalThis;
    g.createImageBitmap ??= async () => ({ width: 2, height: 2, close: () => {} });

    const loader = new GLTFLoader();
    const disposer = new RenderDisposer();

    try {
      const files = [
        'public/models/trolleybus.glb',
        'public/models/ziu682-blue.glb',
        'public/models/btz-5276-04.glb'
      ];
      for (const relPath of files) {
        const buf = readFileSync(join(root, relPath));
        const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        const gltf = await new Promise<{ scene: THREE.Group }>((resolveParse, rejectParse) => {
          loader.parse(ab, '', resolveParse, rejectParse);
        });
        const loaded = prepareLoadedVehicleScene(gltf.scene, ziu9, disposer);

        expect(loaded.brakeLightMeshes.length).toBeGreaterThan(0);

        const glassOpacities: number[] = [];
        loaded.group.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!(m instanceof THREE.MeshStandardMaterial)) continue;
            const n = (m.name ?? '').toLowerCase();
            if (n === 'material_13' || n === 'steklo' || n === 'material_51') {
              expect(m.transparent).toBe(true);
              expect(m.depthWrite).toBe(false);
              glassOpacities.push(m.opacity);
            }
          }
        });
        expect(glassOpacities.length).toBeGreaterThan(0);
        for (const op of glassOpacities) {
          expect(op).toBeGreaterThanOrEqual(0.15);
          expect(op).toBeLessThanOrEqual(0.25);
        }
      }

      // Проверяем включение и выключение стопов в связке SimulationCore -> TrolleybusRenderer
      const core = new SimulationCore(ziu9, simSettings);
      const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
      try {
        renderer.setVehicleModel('sinara');
        core.step(IDLE_CMD);
        let pair = core.getSnapshots();
        renderer.update(pair.prev, pair.curr, 1.0);
        expect(renderer.isBrakeLightsActive()).toBe(false);

        const leftBrake = renderer.getScene().getObjectByName('sinara-brake-left') as THREE.Mesh;
        expect(leftBrake).toBeInstanceOf(THREE.Mesh);
        expect((leftBrake.material as THREE.MeshStandardMaterial).emissiveIntensity).toBe(0);

        core.step({ ...IDLE_CMD, brake: 0.85 });
        pair = core.getSnapshots();
        renderer.update(pair.prev, pair.curr, 1.0);
        expect(renderer.isBrakeLightsActive()).toBe(true);
        expect((leftBrake.material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(0xff1111);
        expect((leftBrake.material as THREE.MeshStandardMaterial).emissiveIntensity).toBeGreaterThan(2);

        core.step(IDLE_CMD);
        pair = core.getSnapshots();
        renderer.update(pair.prev, pair.curr, 1.0);
        expect(renderer.isBrakeLightsActive()).toBe(false);
        expect((leftBrake.material as THREE.MeshStandardMaterial).emissiveIntensity).toBe(0);
      } finally {
        renderer.dispose();
        core.dispose();
      }
    } finally {
      disposer.disposeAll();
    }
  });

  it('places mobile controls in upper corners and turn signals beside the pedals without duplicates', () => {
    const dom = makeMinimalDom();
    const globalWindow = globalThis as unknown as { window?: unknown };
    const previousWindow = globalWindow.window;
    globalWindow.window = {
      matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)' })
    };
    const hud = new DebugHud(
      {
        onCycleCamera: () => {},
        onToggleDoors: () => {},
        onToggleHandbrake: () => {},
        onToggleReverse: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {}
      },
      { debugHudEnabled: false }
    );
    const touch = new TouchControls({
      onToggleTurnSignalLeft: () => {},
      onToggleTurnSignalRight: () => {},
      onHorn: () => {}
    });

    try {
      const topRow = dom.created.find((el) => el.dataset.hudTopRow === 'true');
      const leftCorner = dom.created.find((el) => el.dataset.hudCorner === 'left');
      const rightCorner = dom.created.find((el) => el.dataset.hudCorner === 'right');
      expect(topRow?.dataset.hudLayout).toBe('corners');
      expect(topRow?.children).toContain(leftCorner);
      expect(leftCorner?.children.some((el) => el.dataset.hudControl === 'sound')).toBe(true);
      expect(leftCorner?.children.some((el) => el.dataset.hudControl === 'minimap')).toBe(true);
      expect(rightCorner?.children.some((el) => el.dataset.hudControl === 'handbrake')).toBe(true);
      expect(rightCorner?.children.some((el) => el.dataset.hudControl === 'reverse')).toBe(true);
      expect(rightCorner?.children.some((el) => el.dataset.hudControl === 'doors')).toBe(true);
      expect(rightCorner?.children.some((el) => el.dataset.hudControl === 'poles')).toBe(true);

      const hudTurnButtons = dom.created.filter(
        (el) => el.dataset.hudControl === 'turn-left' || el.dataset.hudControl === 'turn-right'
      );
      expect(hudTurnButtons.every((el) => el.parentElement === null)).toBe(true);
      const drivingDock = dom.created.find((el) => el.dataset.touchControl === 'driving-dock');
      expect(drivingDock?.children[0]?.dataset.touchControl).toBe('turn-left');
      expect(drivingDock?.children[1]?.dataset.touchControl).toBe('turn-right');
      expect(drivingDock?.children.some((el) => el.dataset.touchAux === 'true')).toBe(false);
    } finally {
      touch.dispose();
      hud.dispose();
      dom.restore();
      globalWindow.window = previousWindow;
    }
  });

  it('collapses secondary buttons under "Ещё", gates debug buttons to ?debug=1, and removes text labels from touch pedals/wheel', () => {
    const dom = makeMinimalDom();
    const hud = new DebugHud(
      {
        onCycleCamera: () => {},
        onToggleDoors: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {}
      },
      { debugHudEnabled: isDebugHudQueryEnabled('') }
    );

    const touch = new TouchControls({
      onToggleTurnSignalLeft: () => {},
      onToggleTurnSignalRight: () => {},
      onHorn: () => {}
    });

    try {
      expect(hud.isDebugPanelCreated()).toBe(false);

      const moreBtn = dom.created.find((e) => e.dataset.hudControl === 'more');
      const moreMenu = dom.created.find((e) => e.dataset.hudMenu === 'more');
      expect(moreBtn).toBeDefined();
      expect(moreMenu).toBeDefined();
      expect(moreMenu!.style.display).toBe('none');

      moreBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(moreMenu!.style.display).toBe('flex');

      moreBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(moreMenu!.style.display).toBe('none');

      // Вторичные кнопки находятся внутри меню «Ещё», а отладочных кнопок нет в DOM
      expect(
        moreMenu!.children.some((c) => c.dataset.hudControl === 'headlights')
      ).toBe(true);
      expect(
        moreMenu!.children.some((c) => c.dataset.hudControl === 'wipers')
      ).toBe(true);
      expect(
        moreMenu!.children.some((c) => c.dataset.hudControl === 'sound')
      ).toBe(true);
      expect(dom.created.find((e) => e.dataset.hudControl === 'toggle-livery')).toBeUndefined();
      expect(dom.created.find((e) => e.dataset.hudControl === 'toggle-weather')).toBeUndefined();

      // Тач-контролы: без лишних текстовых надписей ТОРМОЗ / ГАЗ / СИНАРА
      const allTouchText = dom.created.map((e) => e.textContent + e.innerHTML).join(' ');
      expect(allTouchText).not.toContain('ТОРМОЗ');
      expect(allTouchText).not.toContain('ГАЗ');
      expect(allTouchText).not.toContain('СИНАРА');
      touch.syncStates();
      touch.setTurnSignalState('left');
      expect(dom.created.find((e) => e.dataset.touchControl === 'turn-left')).toBeDefined();
      expect(dom.created.find((e) => e.dataset.touchControl === 'turn-right')).toBeDefined();
      expect(dom.created.find((e) => e.dataset.touchControl === 'doors')).toBeUndefined();
      expect(dom.created.find((e) => e.dataset.touchAux === 'true')).toBeUndefined();
    } finally {
      touch.dispose();
      hud.dispose();
      dom.restore();
    }
  });
});
