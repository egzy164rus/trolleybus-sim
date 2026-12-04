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

describe('Phase 16: ЗиУ-682 default, Гармошка, Liveries, Dynamic Environment, Input Smoothing & Passengers HUD', () => {
  it('defaults to ziu9 + classic livery and builds articulated ZIU-683 with Torus bellows + liveries', async () => {
    expect(simSettings.vehicle?.model).toBe('ziu9');
    expect(simSettings.vehicle?.livery).toBe('classic');
    expect(simSettings.environment?.dynamicWeather).toBe(true);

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
      const articulated = prepareLoadedVehicleScene(gltf.scene, ziu9, disposer, {
        articulated: true
      });
      articulated.group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(articulated.group);
      const size = new THREE.Vector3();
      box.getSize(size);

      // Длина гармошки больше стандартного ЗиУ-682 на ~3.4 м
      expect(size.z).toBeGreaterThan(ziu9.dimensions.length + 2.8);

      // Есть процедурная секция гармошки из TorusGeometry колец
      const bellows = articulated.group.getObjectByName('articulated-bellows-section');
      expect(bellows).toBeDefined();
      const ring0 = articulated.group.getObjectByName('articulated-bellows-ring-0') as
        | THREE.Mesh
        | undefined;
      expect(ring0).toBeDefined();
      expect(ring0!.geometry).toBeInstanceOf(THREE.TorusGeometry);

      // Сохранены все рабочие узлы: 5 створок дверей, руль, фары, 4 основные + 2 прицепные оси
      expect(articulated.doors).toHaveLength(5);
      expect(articulated.steeringWheel).not.toBeNull();
      expect(articulated.headlightPositions).not.toBeNull();
      expect(articulated.wheels).toHaveLength(4);
      expect(articulated.extraSpinGroups).toHaveLength(2);

      // Материалы ливреи найдены по #a8091e / #36796f / .011 и перекрашиваются
      expect(articulated.liveryMaterials).toBeDefined();
      expect(articulated.liveryMaterials!.bodyMain.length).toBeGreaterThan(0);
      expect(articulated.liveryMaterials!.skirtAccent.length).toBeGreaterThan(0);
    } finally {
      disposer.disposeAll();
    }
  });

  it('switches model ziu9 <-> articulated and cycles liveries without exposing Sinara in toggle', () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      expect(renderer.getVehicleModelType()).toBe('ziu9');
      expect(renderer.toggleVehicleModel()).toBe('articulated');
      expect(renderer.toggleVehicleModel()).toBe('ziu9');

      expect(renderer.getVehicleLivery()).toBe('classic');
      expect(renderer.cycleVehicleLivery()).toBe('modern');
      expect(renderer.cycleVehicleLivery()).toBe('eco');
      expect(renderer.cycleVehicleLivery()).toBe('classic');
      expect(LIVERY_PALETTE.modern.bodyMainHex).toBe(0x1d4ed8);
      expect(LIVERY_PALETTE.eco.bodyMainHex).toBe(0x15803d);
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

  it('displays Пассажиры: X/50 and Рейт: % in HUD and includes livery/day-night/weather toggles in ?debug=1', () => {
    const core = new SimulationCore(ziu9, simSettings);
    core.step(IDLE_CMD);
    const { curr } = core.getSnapshots();
    core.dispose();

    const dom = makeMinimalDom();
    let model: 'ziu9' | 'articulated' = 'ziu9';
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
          model = model === 'ziu9' ? 'articulated' : 'ziu9';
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
        }
      },
      { debugHudEnabled: isDebugHudQueryEnabled('?debug=1') }
    );

    try {
      hud.update(curr, 'chase');
      const passEl = dom.created.find((e) => e.dataset.hudMetric === 'passengers');
      const rateEl = dom.created.find((e) => e.dataset.hudMetric === 'rating');
      expect(passEl?.textContent).toBe('Пассажиры: 0/50');
      expect(rateEl?.textContent).toBe('Рейт: 100%');

      const modelBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-model');
      const liveryBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-livery');
      const dayBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-day-night');
      const weatherBtn = dom.created.find((e) => e.dataset.hudControl === 'toggle-weather');
      const soundBtn = dom.created.find((e) => e.dataset.hudControl === 'test-sound');

      expect(modelBtn?.textContent).toBe('Модель: ЗиУ-682');
      modelBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(modelBtn!.textContent).toBe('Модель: Гармошка');

      liveryBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(liveryBtn!.textContent).toBe('Скин: Модерн');

      dayBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(dayBtn!.textContent).toBe('Время: Ночь');

      weatherBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(weatherBtn!.textContent).toBe('Погода: Дождь');

      expect(soundBtn).toBeDefined();
    } finally {
      hud.dispose();
      dom.restore();
    }
  });
});
