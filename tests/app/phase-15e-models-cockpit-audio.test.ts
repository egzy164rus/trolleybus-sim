import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';
import {
  RouteAnnouncerSound,
  type SpeechSynthesisLike,
  type SpeechSynthesisUtteranceLike
} from '../../src/app/audio/route-announcer-sound';
import { DebugHud, isDebugHudQueryEnabled } from '../../src/app/hud/debug-hud';
import { TractionMotorSound } from '../../src/app/audio/traction-motor-sound';
import { validateSimSettingsConfig, validateTrolleybusConfig } from '../../src/config';
import { type SimControlCommand, SimulationCore } from '../../src/core';
import {
  CAMERA_COCKPIT_MAX_PITCH_RAD,
  CAMERA_COCKPIT_MAX_YAW_RAD,
  TrolleybusRenderer
} from '../../src/render';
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

describe('Phase 15.E: ЗиУ-9 GLB split, procedural Синара, model switch, cockpit swipe & iOS audio', () => {
  it('splits ZiU-9 GLB into 5 door leaves, isolates Object_6 steering wheel pivot, and splits lights by X', async () => {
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
      const prepared = prepareLoadedVehicleScene(gltf.scene, ziu9, disposer);

      // 1. 5 дверных створок (передняя 1, средняя 2, задняя 2) с противоположными slideDir
      expect(prepared.doors).toHaveLength(5);
      const midLeft = prepared.doors.find((d) => d.leafId === 'door_mid_left')!;
      const midRight = prepared.doors.find((d) => d.leafId === 'door_mid_right')!;
      const rearLeft = prepared.doors.find((d) => d.leafId === 'door_rear_left')!;
      const rearRight = prepared.doors.find((d) => d.leafId === 'door_rear_right')!;
      expect(midLeft.slideDir * midRight.slideDir).toBe(-1);
      expect(rearLeft.slideDir * rearRight.slideDir).toBe(-1);

      // 2. Рулевое колесо Object_6 выделено в pivot
      expect(prepared.steeringWheel).not.toBeNull();
      expect(prepared.steeringWheel!.axis.length()).toBeCloseTo(1, 3);

      // 3. Фары и поворотники разделены на левую/правую сторону без накладок
      expect(prepared.headlightMeshes.length).toBeGreaterThanOrEqual(2);
      expect(prepared.turnLeftMeshes.length).toBeGreaterThanOrEqual(1);
      expect(prepared.turnRightMeshes.length).toBeGreaterThanOrEqual(1);
      expect(prepared.headlightPositions).not.toBeNull();
      expect(prepared.headlightPositions!.left.x).toBeLessThan(0);
      expect(prepared.headlightPositions!.right.x).toBeGreaterThan(0);
    } finally {
      disposer.disposeAll();
    }
  });

  it('builds procedural Sinara with ExtrudeGeometry shell, 6 sliding door leaves, Torus steering wheel, and supports live switching', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const sinaraSettings = validateSimSettingsConfig({
      ...simSettings,
      vehicle: { model: 'sinara' }
    });
    const renderer = new TrolleybusRenderer(null, ziu9, sinaraSettings);

    try {
      expect(renderer.getVehicleModelType()).toBe('sinara');
      const scene = renderer.getScene();

      const bodyShell = scene.getObjectByName('sinara-body-shell') as THREE.Mesh | undefined;
      expect(bodyShell).toBeDefined();
      expect(bodyShell!.geometry).toBeInstanceOf(THREE.ExtrudeGeometry);

      expect(scene.getObjectByName('sinara-roof-edge-left')).toBeDefined();
      expect(scene.getObjectByName('sinara-roof-edge-right')).toBeDefined();
      expect(scene.getObjectByName('sinara-headlight-left')).toBeDefined();
      expect(scene.getObjectByName('sinara-headlight-right')).toBeDefined();
      expect(scene.getObjectByName('sinara-steering-wheel-pivot')).toBeDefined();

      // 6 раздвижных створок дверей
      expect(renderer.getDoorLeafCount()).toBe(6);
      const closed0 = renderer.getDoorLeafLocalZ(0);
      const closed1 = renderer.getDoorLeafLocalZ(1);

      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      const openSnap = {
        ...curr,
        doors: curr.doors.map((d) => ({ ...d, openRatio: 1 })),
        vehicle: { ...curr.vehicle, steerAngleRad: 0.35 }
      };
      renderer.update(prev, openSnap, 1.0);

      // Створки передней двойной двери разъезжаются в разные стороны по Z
      expect(renderer.getDoorLeafLocalZ(0)).toBeLessThan(closed0 - 0.3);
      expect(renderer.getDoorLeafLocalZ(1)).toBeGreaterThan(closed1 + 0.3);
      // Руль повернулся пропорционально углу поворота
      expect(Math.abs(renderer.getSteeringWheelAngleRad())).toBeGreaterThan(1.0);

      // Живое переключение моделей через setVehicleModel и toggleVehicleModel
      expect(renderer.setVehicleModel('ziu9')).toBe('ziu9');
      expect(renderer.getVehicleModelType()).toBe('ziu9');
      expect(renderer.toggleVehicleModel()).toBe('ziu682_blue');
      expect(renderer.getVehicleModelType()).toBe('ziu682_blue');
      expect(renderer.toggleVehicleModel()).toBe('btz5276');
      expect(renderer.getVehicleModelType()).toBe('btz5276');
      // Далее — модели из trolleybus_all_models; полный круг из 10 возвращается к ziu9.
      expect(renderer.toggleVehicleModel()).toBe('ziu682');
      expect(renderer.setVehicleModel('ikarus280t')).toBe('ikarus280t');
      expect(renderer.toggleVehicleModel()).toBe('ziu9');
      expect(renderer.setVehicleModel('sinara')).toBe('sinara');
      expect(renderer.getVehicleModelType()).toBe('sinara');
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('clamps cockpit swipe look-around to ±80 deg yaw and ±40 deg pitch without moving camera outside cabin', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);

    try {
      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();

      renderer.setCameraMode('cockpit');
      renderer.update(prev, curr, 1.0);
      const basePos = renderer.getCamera().position.clone();

      const rig = renderer.getCameraRig();
      rig.applyOrbitDelta(5.0, -5.0);
      rig.stepOrbit(2.0, 0);
      renderer.update(prev, curr, 1.0);

      const lookState = rig.getCockpitLookState();
      expect(lookState.yawRad).toBeLessThanOrEqual(CAMERA_COCKPIT_MAX_YAW_RAD + 1e-4);
      expect(lookState.yawRad).toBeGreaterThan(CAMERA_COCKPIT_MAX_YAW_RAD * 0.9);
      expect(lookState.pitchRad).toBeLessThanOrEqual(CAMERA_COCKPIT_MAX_PITCH_RAD + 1e-4);
      expect(lookState.pitchRad).toBeGreaterThan(CAMERA_COCKPIT_MAX_PITCH_RAD * 0.9);

      // Позиция камеры осталась в водительском кресле, не выехала наружу
      expect(renderer.getCamera().position.distanceTo(basePos)).toBeLessThan(1e-4);

      // Поворот в противоположную сторону тоже ограничивается
      rig.applyOrbitDelta(-10.0, 10.0);
      rig.stepOrbit(2.0, 0);
      const lookNeg = rig.getCockpitLookState();
      expect(lookNeg.yawRad).toBeGreaterThanOrEqual(-CAMERA_COCKPIT_MAX_YAW_RAD - 1e-4);
      expect(lookNeg.pitchRad).toBeGreaterThanOrEqual(-CAMERA_COCKPIT_MAX_PITCH_RAD - 1e-4);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('unlocks iOS speechSynthesis with empty utterance on first gesture, picks ru-RU on voiceschanged, and exposes ?debug=1 buttons', () => {
    const spoken: SpeechSynthesisUtteranceLike[] = [];
    let voices: Array<{ lang: string; name: string }> = [];
    const listeners = new Map<string, () => void>();

    const mockSynth: SpeechSynthesisLike = {
      speak: vi.fn((u) => {
        spoken.push(u);
      }),
      cancel: vi.fn(),
      getVoices: () => voices,
      addEventListener: (type, fn) => {
        listeners.set(type, fn);
      }
    };

    const sound = new RouteAnnouncerSound({
      enabled: true,
      speechSynthesis: mockSynth,
      createUtterance: (text) => ({ text, lang: 'ru-RU' }),
      chimeDelayMs: 0
    });

    // Первый жест: пустой utterance('') для разблокировки iOS Safari
    sound.unlock();
    expect(sound.isSpeechUnlocked()).toBe(true);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.text).toBe('');

    // Повторный unlock() не спамит пустые вызовы
    sound.unlock();
    expect(spoken).toHaveLength(1);

    // Асинхронная загрузка голосов iOS/браузера через voiceschanged
    voices = [
      { lang: 'en-US', name: 'Samantha' },
      { lang: 'ru-RU', name: 'Milena' }
    ];
    listeners.get('voiceschanged')?.();
    expect(sound.getSelectedVoice()?.name).toBe('Milena');

    // Тестовая озвучка по кнопке «Проверить звук»
    sound.testAnnounce();
    expect(spoken).toHaveLength(2);
    expect(spoken[1]!.text).toContain('Автоинформатор');
    expect(spoken[1]!.voice?.name).toBe('Milena');
    sound.dispose();

    // Кнопки в ?debug=1
    const dom = makeMinimalDom();
    let testedSound = false;
    const hud = new DebugHud(
      {
        onCycleCamera: () => {},
        onToggleDoors: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {},
        onInspectMeshes: () => ['sinara-body'],
        onTestSound: () => {
          testedSound = true;
        }
      },
      { debugHudEnabled: isDebugHudQueryEnabled('?debug=1') }
    );
    try {
      const inspectBtn = dom.created.find((e) => e.dataset.hudControl === 'inspect-meshes');
      const soundBtn = dom.created.find((e) => e.dataset.hudControl === 'test-sound');
      expect(inspectBtn).toBeDefined();
      expect(soundBtn).toBeDefined();

      soundBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(testedSound).toBe(true);
    } finally {
      hud.dispose();
      dom.restore();
    }
  });

  it('sound enable schedules an audible confirmation and raises the moving motor mix', () => {
    type MockParam = {
      value: number;
      setValueAtTime: ReturnType<typeof vi.fn>;
      setTargetAtTime: ReturnType<typeof vi.fn>;
      linearRampToValueAtTime: ReturnType<typeof vi.fn>;
      exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
    };
    type MockNode = {
      gain: MockParam;
      frequency: MockParam;
      detune: MockParam;
      Q: MockParam;
      type: string;
      loop: boolean;
      buffer: AudioBuffer | null;
      connect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    };
    const makeParam = (): MockParam => ({
      value: 0,
      setValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn()
    });
    const makeNode = (): MockNode => ({
      gain: makeParam(),
      frequency: makeParam(),
      detune: makeParam(),
      Q: makeParam(),
      type: '',
      loop: false,
      buffer: null,
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn()
    });
    const oscillators: MockNode[] = [];
    const gains: MockNode[] = [];
    const context = {
      state: 'running',
      sampleRate: 8000,
      currentTime: 0,
      destination: {},
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createGain: vi.fn(() => {
        const node = makeNode();
        gains.push(node);
        return node;
      }),
      createOscillator: vi.fn(() => {
        const node = makeNode();
        oscillators.push(node);
        return node;
      }),
      createBiquadFilter: vi.fn(() => makeNode()),
      createBufferSource: vi.fn(() => makeNode()),
      createBuffer: vi.fn((_channels: number, length: number) => ({
        getChannelData: () => new Float32Array(length)
      }))
    } as unknown as AudioContext;
    const motorSound = new TractionMotorSound(() => context);

    try {
      motorSound.unlock();
      motorSound.update(10, 900, 0, true);
      const masterTargets = gains[0]!.gain.setTargetAtTime.mock.calls.map((call) => call[0] as number);
      expect(Math.max(...masterTargets)).toBeGreaterThan(0.1);

      motorSound.playActivationTone();
      const tone = oscillators[oscillators.length - 1]!;
      expect(tone.frequency.setValueAtTime).toHaveBeenCalledWith(740, 0);
      expect(tone.frequency.exponentialRampToValueAtTime).toHaveBeenCalledWith(980, 0.12);
      expect(tone.start).toHaveBeenCalledWith(0);
      expect(tone.stop).toHaveBeenCalledWith(0.25);
      expect(tone.connect).toHaveBeenCalledWith(gains[gains.length - 1]);
      expect(gains[gains.length - 1]!.connect).toHaveBeenCalledWith(context.destination);
    } finally {
      motorSound.dispose();
    }
  });
});
