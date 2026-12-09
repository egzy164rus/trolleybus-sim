import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { DebugHud, isDebugHudQueryEnabled } from '../../src/app/hud/debug-hud';
import { validateSimSettingsConfig, validateTrolleybusConfig } from '../../src/config';
import { type SimControlCommand, SimulationCore } from '../../src/core';
import { InputSmoother, type RawPlayerInput, smoothRawAxes } from '../../src/input';
import { LIVERY_PALETTE, TrolleybusRenderer } from '../../src/render';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { prepareLoadedVehicleScene } from '../../src/render/vehicle/model-loader';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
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
    add: () => void;
    remove: () => void;
    toggle: () => boolean;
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
        add: () => {},
        remove: () => {},
        toggle: () => false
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
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phase 16 / 16.1: ЗиУ-682 default, customModelUrl GLB, Slow Env & Weather, Smooth Controls & Passengers HUD', () => {
  it('defaults to ziu9 + classic livery + timeScale 0.0018, preserves ZIU-682 GLB nodes, and loads external GLB with wheel/door binding', async () => {
    expect(simSettings.vehicle?.model).toBe('ziu9');
    expect(simSettings.vehicle?.livery).toBe('classic');
    expect(simSettings.environment?.dynamicWeather).toBe(true);
    expect(simSettings.environment?.timeScale).toBe(0.0018);

    const validatedCustom = validateSimSettingsConfig({
      ...simSettings,
      vehicle: {
        model: 'ziu9',
        livery: 'classic',
        customModelUrl: './models/custom-bus.glb'
      }
    });
    expect(validatedCustom.vehicle?.customModelUrl).toBe('./models/custom-bus.glb');

    const g = globalThis as unknown as {
      self?: unknown;
      createImageBitmap?: () => Promise<{ width: number; height: number; close: () => void }>;
    };
    g.self ??= globalThis;
    g.createImageBitmap ??= async () => ({ width: 1, height: 1, close: () => {} });

    const glbBuf = readFileSync(join(root, 'public/models/trolleybus.glb'));
    const arrayBuf = glbBuf.buffer.slice(
      glbBuf.byteOffset,
      glbBuf.byteOffset + glbBuf.byteLength
    );
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolveParse, rejectParse) => {
      loader.parse(arrayBuf, '', resolveParse, rejectParse);
    });

    const disposer = new RenderDisposer();
    try {
      const ziuLoaded = prepareLoadedVehicleScene(gltf.scene, ziu9, disposer);
      ziuLoaded.group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(ziuLoaded.group);
      const size = new THREE.Vector3();
      box.getSize(size);

      // Стандартный ЗиУ-682 (никакой процедурной «Гармошки»!)
      expect(size.z).toBeCloseTo(ziu9.dimensions.length, 0);
      expect(ziuLoaded.group.getObjectByName('articulated-bellows-section')).toBeUndefined();
      expect(ziuLoaded.doors).toHaveLength(5);
      expect(ziuLoaded.steeringWheel).not.toBeNull();
      expect(ziuLoaded.headlightPositions).not.toBeNull();
      expect(ziuLoaded.wheels).toHaveLength(4);
      expect(ziuLoaded.meshNames.length).toBeGreaterThan(5);

      // Материалы ливреи найдены по #a8091e / #36796f / .011 и перекрашиваются
      expect(ziuLoaded.liveryMaterials).toBeDefined();
      expect(ziuLoaded.liveryMaterials!.bodyMain.length).toBeGreaterThan(0);
      expect(ziuLoaded.liveryMaterials!.skirtAccent.length).toBeGreaterThan(0);

      // Синтетическая внешняя GLB-сцена (вытянутая вдоль +X, на произвольной высоте): автоориентация, масштаб, Y=0, колёса и дверь
      const extScene = new THREE.Group();
      const bodyGeo = new THREE.BoxGeometry(10, 2.5, 2.2);
      const bodyMesh = new THREE.Mesh(bodyGeo, new THREE.MeshStandardMaterial({ color: 0x3b82f6 }));
      bodyMesh.name = 'bus_body_shell';
      bodyMesh.position.set(0, 2.0, 0);
      extScene.add(bodyMesh);

      const wheelGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12);
      const wheelSpecs: Array<[string, number, number]> = [
        ['wheel_front_left', -3.0, -1.0],
        ['wheel_front_right', -3.0, 1.0],
        ['wheel_rear_left', 2.8, -1.0],
        ['wheel_rear_right', 2.8, 1.0]
      ];
      for (const [wName, wx, wz] of wheelSpecs) {
        const wm = new THREE.Mesh(wheelGeo, new THREE.MeshStandardMaterial({ color: 0x111827 }));
        wm.name = wName;
        wm.position.set(wx, 0.9, wz);
        extScene.add(wm);
      }
      const doorMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 1.8, 0.08),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0 })
      );
      doorMesh.name = 'door_front_leaf';
      doorMesh.position.set(-4.0, 1.7, 1.08);
      extScene.add(doorMesh);

      const extLoaded = prepareLoadedVehicleScene(extScene, ziu9, disposer);
      extLoaded.group.updateMatrixWorld(true);
      const extBox = new THREE.Box3().setFromObject(extLoaded.group);
      expect(extBox.min.y).toBeCloseTo(0, 2);
      expect(extLoaded.wheels).toHaveLength(4);
      expect(extLoaded.doors.length).toBeGreaterThanOrEqual(1);
      expect(extLoaded.meshNames).toContain('bus_body_shell');
      expect(extLoaded.meshNames).toContain('wheel_front_left');
      expect(extLoaded.meshNames).toContain('door_front_leaf');

      // Реальная модель БТЗ-5276-04 (btz-5276-04.glb): 4 колеса, Y=0, удалены статические штанги RR.0
      const btzBuf = readFileSync(join(root, 'public/models/btz-5276-04.glb'));
      const btzGltf = await new Promise<{ scene: THREE.Group }>((resolveParse, rejectParse) => {
        loader.parse(
          btzBuf.buffer.slice(btzBuf.byteOffset, btzBuf.byteOffset + btzBuf.byteLength),
          '',
          resolveParse,
          rejectParse
        );
      });
      const btzLoaded = prepareLoadedVehicleScene(btzGltf.scene, ziu9, disposer);
      btzLoaded.group.updateMatrixWorld(true);
      const btzBox = new THREE.Box3().setFromObject(btzLoaded.group);
      expect(btzBox.min.y).toBeCloseTo(0, 2);
      expect(btzLoaded.wheels).toHaveLength(4);
      expect(btzLoaded.steeringWheel).toBeNull();

      // Реальная модель ЗиУ-682Г (ziu682-blue.glb): 4 колеса, 3 проёма дверей, руль Rul_Black_0, фары и поворотники
      const blueBuf = readFileSync(join(root, 'public/models/ziu682-blue.glb'));
      const blueGltf = await new Promise<{ scene: THREE.Group }>((resolveParse, rejectParse) => {
        loader.parse(
          blueBuf.buffer.slice(blueBuf.byteOffset, blueBuf.byteOffset + blueBuf.byteLength),
          '',
          resolveParse,
          rejectParse
        );
      });
      const blueLoaded = prepareLoadedVehicleScene(blueGltf.scene, ziu9, disposer);
      blueLoaded.group.updateMatrixWorld(true);
      const blueBox = new THREE.Box3().setFromObject(blueLoaded.group);
      expect(blueBox.min.y).toBeCloseTo(0, 2);
      expect(blueLoaded.wheels).toHaveLength(4);
      expect(blueLoaded.doors.length).toBeGreaterThanOrEqual(6);
      expect(new Set(blueLoaded.doors.map((d) => d.index)).size).toBe(3);
      expect(blueLoaded.steeringWheel).not.toBeNull();
      expect(blueLoaded.headlightMeshes).toHaveLength(2);
      expect(blueLoaded.turnLeftMeshes.length).toBeGreaterThan(0);
      expect(blueLoaded.turnRightMeshes.length).toBeGreaterThan(0);
    } finally {
      disposer.disposeAll();
    }
  });

  it('cycles park models ziu9 -> ziu682_blue -> btz5276 -> …(10 моделей)… -> ziu9, cycles liveries, and runs slow day-night + rare weather', () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      expect(renderer.getVehicleModelType()).toBe('ziu9');
      expect(renderer.toggleVehicleModel()).toBe('ziu682_blue');
      expect(renderer.toggleVehicleModel()).toBe('btz5276');
      expect(renderer.toggleVehicleModel()).toBe('ziu682');
      expect(renderer.toggleVehicleModel()).toBe('trolza5265');
      expect(renderer.toggleVehicleModel()).toBe('trollino12');
      expect(renderer.toggleVehicleModel()).toBe('sinara_v2');
      expect(renderer.toggleVehicleModel()).toBe('cityliner');
      expect(renderer.toggleVehicleModel()).toBe('ikarus260t');
      expect(renderer.toggleVehicleModel()).toBe('ikarus280t');
      expect(renderer.toggleVehicleModel()).toBe('ziu9');
      expect(renderer.getVehicleLivery()).toBe('classic');
      expect(renderer.cycleVehicleLivery()).toBe('modern');
      expect(renderer.cycleVehicleLivery()).toBe('eco');
      expect(renderer.cycleVehicleLivery()).toBe('classic');
      expect(LIVERY_PALETTE.modern.bodyMainHex).toBe(0x1d4ed8);
      expect(LIVERY_PALETTE.eco.bodyMainHex).toBe(0x15803d);

      // Проверяем цикл времени суток: 1 мин реального = 1 час игрового →
      // полный цикл 1440 с; за 60 с симуляции ~4.2% цикла.
      const env = renderer.getEnvironmentSystem();
      const t0 = env.getTimeOfDay01();
      const focus = new THREE.Vector3(0, 0, 0);
      for (let i = 0; i < 600; i++) {
        env.update(0.1, focus);
      }
      const deltaT = (env.getTimeOfDay01() - t0 + 1) % 1;
      expect(deltaT).toBeGreaterThan(0.03);
      expect(deltaT).toBeLessThan(0.06);
      // Погода в первые 60 с всё ещё ясная (смена раз в 7 минут)
      expect(env.getRainIntensity()).toBe(0);
    } finally {
      renderer.dispose();
    }
  });

  it('transitions day/night lighting, auto-enables headlights at night, and wets road + activates rain particles', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      const env = renderer.getEnvironmentSystem();

      // Стартуем днём
      renderer.setHeadlightsEnabled(false);
      renderer.update(prev, curr, 1.0);
      expect(env.isNight()).toBe(false);
      const daySunIntensity = renderer.getSunLight().intensity;
      expect(daySunIntensity).toBeGreaterThan(1.2);
      expect(env.getRoadRoughness()).toBeGreaterThan(0.85);
      expect(env.isRainVisible()).toBe(false);

      // Переходим в ночь -> солнце притухает, фары автоматически включаются
      env.setDayNightMode('night');
      const nightSnap = { ...curr, simTimeSec: curr.simTimeSec + 0.05 };
      renderer.update(curr, nightSnap, 1.0);
      expect(env.isNight()).toBe(true);
      expect(renderer.getSunLight().intensity).toBeLessThan(0.6);
      expect(renderer.isHeadlightsEnabled()).toBe(true);

      // Включаем дождь и прокручиваем 3 с -> roughness дорог падает, появляются частицы дождя
      env.setWeatherMode('rain');
      let t = nightSnap.simTimeSec;
      for (let i = 0; i < 40; i++) {
        const sPrev = { ...nightSnap, simTimeSec: t };
        t += 0.08;
        const sCurr = { ...nightSnap, simTimeSec: t };
        renderer.update(sPrev, sCurr, 1.0);
      }
      expect(env.getRainIntensity()).toBeGreaterThan(0.7);
      expect(env.getRoadRoughness()).toBeLessThan(0.45);
      expect(env.isRainVisible()).toBe(true);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('smooths throttle, brake, and steering return gradually instead of instant step jumps', () => {
    // Плавное нажатие газа
    const pressed = smoothRawAxes({ steer: 0, throttle: 0, brake: 0 }, { steer: -1, throttle: 1, brake: 0 }, 0.05);
    expect(pressed.throttle).toBeGreaterThan(0.05);
    expect(pressed.throttle).toBeLessThan(0.5);
    expect(pressed.steer).toBeLessThan(0);
    expect(pressed.steer).toBeGreaterThan(-0.5);

    // Плавный самовозврат руля в центр после отпускания
    const smoother = new InputSmoother();
    const pressTarget: RawPlayerInput = {
      steer: -1,
      throttle: 1,
      brake: 0,
      reverseGear: false,
      handbrake: false,
      doorCommand: 'none',
      reattachPoles: false,
      lowerPoles: false
    };
    for (let i = 0; i < 60; i++) {
      smoother.step(pressTarget, 1 / 60);
    }
    expect(smoother.getState().steer).toBeLessThan(-0.8);

    const releaseTarget: RawPlayerInput = { ...pressTarget, steer: 0, throttle: 0 };
    const afterOneTick = smoother.step(releaseTarget, 1 / 60);
    expect(afterOneTick.steer).toBeLessThan(-0.5);
    expect(afterOneTick.steer).toBeGreaterThan(-1);

    for (let i = 0; i < 120; i++) {
      smoother.step(releaseTarget, 1 / 60);
    }
    expect(smoother.getState().steer).toBe(0);
    expect(smoother.getState().throttle).toBe(0);
  });

  it('displays Пассажиры: X/50 and Рейт: % in HUD and includes livery/day-night/weather/inspect-meshes in ?debug=1', () => {
    const core = new SimulationCore(ziu9, simSettings);
    core.step(IDLE_CMD);
    const { curr } = core.getSnapshots();
    core.dispose();

    const dom = makeMinimalDom();
    let model: 'ziu9' | 'ziu682_blue' | 'btz5276' = 'ziu9';
    let livery: 'classic' | 'modern' | 'eco' = 'classic';
    let dayNight: 'day' | 'night' = 'day';
    let weather: 'clear' | 'rain' = 'clear';

    const hud = new DebugHud(
      {
        onCycleCamera: () => {},
        onToggleDoors: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {},
        onToggleModel: () => {
          model = model === 'ziu9' ? 'ziu682_blue' : model === 'ziu682_blue' ? 'btz5276' : 'ziu9';
          return model;
        },
        onToggleLivery: () => {
          livery = livery === 'classic' ? 'modern' : 'eco';
          return livery;
        },
        onToggleDayNight: () => {
          dayNight = dayNight === 'day' ? 'night' : 'day';
          return dayNight;
        },
        onToggleWeather: () => {
          weather = weather === 'clear' ? 'rain' : 'clear';
          return weather;
        },
        onInspectMeshes: () => ['Object_4 [.007]', 'Object_5 [.009]', 'Object_6']
      },
      { debugHudEnabled: isDebugHudQueryEnabled('?debug=1') }
    );

    try {
      hud.update(curr, 'chase');
      const passEl = dom.created.find((e) => e.dataset.hudMetric === 'passengers');
      const rateEl = dom.created.find((e) => e.dataset.hudMetric === 'rating');
      expect(passEl?.textContent).toBe('Пассажиры: 0/50');
      expect(rateEl?.textContent).toBe('Рейт: 100%');

      const cycleModelBtn = dom.created.find((e) => e.dataset.hudControl === 'cycle-model');
      const liveryBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-livery');
      const dayBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-day-night');
      const weatherBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-weather');
      const inspectBtn = dom.created.find((e) => e.dataset.hudControl === 'inspect-meshes');
      const soundBtn = dom.created.find((e) => e.dataset.hudControl === 'test-sound');

      expect(cycleModelBtn).toBeDefined();
      cycleModelBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(cycleModelBtn!.querySelector('span')?.textContent).toBe('ЗиУ-682Г');
      cycleModelBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(cycleModelBtn!.querySelector('span')?.textContent).toBe('БТЗ-5276');

      liveryBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(liveryBtn!.textContent).toBe('Скин: Модерн');

      dayBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(dayBtn!.textContent).toBe('Время: Ночь');

      weatherBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(weatherBtn!.textContent).toBe('Погода: Дождь');

      inspectBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      const inspectorPanel = dom.created.find((e) => e.dataset.roadsideBudgetPanel === 'true');
      expect(inspectorPanel?.textContent).toContain('Object_4 [.007]');

      expect(soundBtn).toBeDefined();
    } finally {
      hud.dispose();
      dom.restore();
    }
  });
});
