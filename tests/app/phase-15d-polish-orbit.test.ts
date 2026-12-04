import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DebugHud, isDebugHudQueryEnabled } from '@app/hud/debug-hud';
import { validateSimSettingsConfig, validateTrolleybusConfig } from '@config/index';
import { type SimControlCommand, SimulationCore } from '@core/index';
import {
  CAMERA_AUTO_RETURN_DELAY_S,
  CAMERA_MAX_DISTANCE_M,
  CAMERA_MAX_PITCH_RAD,
  CAMERA_MIN_DISTANCE_M,
  CAMERA_MIN_PITCH_RAD,
  CameraController,
  isUiControlEventTarget,
  TrolleybusRenderer
} from '@render/index';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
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

interface MockElement {
  tagName: string;
  id: string;
  textContent: string;
  innerHTML: string;
  title: string;
  type: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: MockElement[];
  parentElement: MockElement | null;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => void;
    contains: (cls: string) => boolean;
  };
  listeners: Map<string, Array<(e: unknown) => void>>;
  append: (...nodes: MockElement[]) => void;
  appendChild: (node: MockElement) => MockElement;
  remove: () => void;
  setAttribute: (_k: string, _v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (type: string, fn: (e: unknown) => void) => void;
  removeEventListener: (type: string, fn: (e: unknown) => void) => void;
  dispatchEvent: (e: { type: string; [k: string]: unknown }) => void;
  getContext: () => null;
  querySelector: (sel: string) => MockElement | null;
  closest: (sel: string) => MockElement | null;
}

function createMockDom(): {
  body: MockElement;
  findByDataset: (key: string, value: string) => MockElement[];
  collectText: (node: MockElement) => string;
  restore: () => void;
} {
  const makeEl = (tag: string): MockElement => {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    const el: MockElement = {
      tagName: tag.toUpperCase(),
      id: '',
      textContent: '',
      innerHTML: '',
      title: '',
      type: '',
      dataset: {},
      style: {},
      children: [],
      parentElement: null,
      classList: {
        add: (...cls) => cls.forEach((c) => classes.add(c)),
        remove: (...cls) => cls.forEach((c) => classes.delete(c)),
        toggle: (cls, force) => {
          if (force === undefined) {
            if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          } else if (force) classes.add(cls);
          else classes.delete(cls);
        },
        contains: (cls) => classes.has(cls)
      },
      listeners: new Map(),
      append: (...nodes) => {
        for (const n of nodes) el.appendChild(n);
      },
      appendChild: (node) => {
        node.parentElement = el;
        el.children.push(node);
        return node;
      },
      remove: () => {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter((c) => c !== el);
          el.parentElement = null;
        }
      },
      setAttribute: (k, v) => {
        attrs.set(k, v);
      },
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (type, fn) => {
        const list = el.listeners.get(type) ?? [];
        list.push(fn);
        el.listeners.set(type, list);
      },
      removeEventListener: (type, fn) => {
        const list = el.listeners.get(type) ?? [];
        el.listeners.set(
          type,
          list.filter((f) => f !== fn)
        );
      },
      dispatchEvent: (ev) => {
        const list = el.listeners.get(ev.type) ?? [];
        for (const fn of list) fn(ev);
      },
      getContext: () => null,
      querySelector: (sel) => {
        const tagLower = sel.toLowerCase();
        for (const child of el.children) {
          if (child.tagName.toLowerCase() === tagLower) return child;
          const nested = child.querySelector(sel);
          if (nested) return nested;
        }
        return null;
      },
      closest: (sel) => {
        const parts = sel.split(',').map((s) => s.trim());
        let cur: MockElement | null = el;
        while (cur) {
          for (const p of parts) {
            if (p === 'button' && cur.tagName === 'BUTTON') return cur;
            if (p === '[data-ui-control="true"]' && cur.dataset.uiControl === 'true') {
              return cur;
            }
          }
          cur = cur.parentElement;
        }
        return null;
      }
    };
    return el;
  };

  const body = makeEl('body');
  const head = makeEl('head');
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;

  const mockWindow = {
    listeners: new Map<string, Array<(e: unknown) => void>>(),
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      const list = mockWindow.listeners.get(type) ?? [];
      list.push(fn);
      mockWindow.listeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      const list = mockWindow.listeners.get(type) ?? [];
      mockWindow.listeners.set(
        type,
        list.filter((f) => f !== fn)
      );
    },
    dispatchEvent: (ev: { type: string; [k: string]: unknown }) => {
      const list = mockWindow.listeners.get(ev.type) ?? [];
      for (const fn of list) fn(ev);
    }
  };

  (globalThis as { document?: unknown }).document = {
    body,
    head,
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => {
      const search = (node: MockElement): MockElement | null => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = search(c);
          if (hit) return hit;
        }
        return null;
      };
      return search(head) ?? search(body);
    }
  };
  (globalThis as { window?: unknown }).window = mockWindow;

  const findByDataset = (key: string, value: string): MockElement[] => {
    const out: MockElement[] = [];
    const walk = (node: MockElement): void => {
      if (node.dataset[key] === value) out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(body);
    return out;
  };

  const collectText = (node: MockElement): string => {
    let txt = node.textContent;
    for (const c of node.children) {
      txt += ' ' + collectText(c);
    }
    return txt;
  };

  return {
    body,
    findByDataset,
    collectText,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
      (globalThis as { window?: unknown }).window = prevWin;
    }
  };
}

describe('Phase 15.D HUD, lighting, wipers, and Orbit Camera', () => {
  it('omits debug panels and pos: coordinates from DOM unless ?debug=1 is present', () => {
    expect(isDebugHudQueryEnabled('')).toBe(false);
    expect(isDebugHudQueryEnabled('?debugCity=1')).toBe(false);
    expect(isDebugHudQueryEnabled('?debug=1')).toBe(true);

    const core = new SimulationCore(ziu9, simSettings);
    let currSnap;
    try {
      core.step(IDLE_CMD);
      currSnap = structuredClone(core.getSnapshots().curr);
    } finally {
      core.dispose();
    }

    const dom = createMockDom();
    let defaultHud: DebugHud | null = null;
    let debugHud: DebugHud | null = null;

    try {
      defaultHud = new DebugHud(
        {
          onCycleCamera: () => {},
          onToggleDoors: () => {},
          onReattachPoles: () => {},
          onResetVehicle: () => {}
        },
        { debugHudEnabled: isDebugHudQueryEnabled('?debugCity=1') }
      );
      defaultHud.update(currSnap, 'chase');

      expect(defaultHud.isDebugPanelCreated()).toBe(false);
      expect(dom.findByDataset('debugPanel', 'true')).toHaveLength(0);
      expect(dom.findByDataset('roadsideBudgetPanel', 'true')).toHaveLength(0);
      expect(dom.collectText(dom.body)).not.toContain('pos:');

      debugHud = new DebugHud(
        {
          onCycleCamera: () => {},
          onToggleDoors: () => {},
          onReattachPoles: () => {},
          onResetVehicle: () => {}
        },
        { debugHudEnabled: isDebugHudQueryEnabled('?debug=1') }
      );
      expect(debugHud.isDebugPanelCreated()).toBe(true);
      expect(dom.findByDataset('debugPanel', 'true')).toHaveLength(1);
      expect(dom.findByDataset('roadsideBudgetPanel', 'true')).toHaveLength(1);
    } finally {
      defaultHud?.dispose();
      debugHud?.dispose();
      dom.restore();
    }
  });

  it('adds front headlight SpotLights, cabin PointLight, turn signals, and wipers to the scene', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);

    try {
      const scene = renderer.getScene();
      const spotLights: THREE.SpotLight[] = [];
      const pointLights: THREE.PointLight[] = [];
      scene.traverse((obj) => {
        if (obj instanceof THREE.SpotLight) spotLights.push(obj);
        if (obj instanceof THREE.PointLight) pointLights.push(obj);
      });

      expect(spotLights.length).toBeGreaterThanOrEqual(2);
      expect(pointLights.length).toBeGreaterThanOrEqual(1);
      expect(scene.getObjectByName('windshield-wiper-left')).toBeDefined();
      expect(scene.getObjectByName('windshield-wiper-right')).toBeDefined();
      // В Phase 15.E квадратные накладки поверх кузова удалены: свет и поворотники управляются через emissive самой модели.
      expect(scene.getObjectByName('turn-signal-front-left')).toBeUndefined();
      expect(scene.getObjectByName('turn-signal-rear-right')).toBeUndefined();

      expect(renderer.isHeadlightsEnabled()).toBe(true);
      expect(renderer.toggleHeadlights()).toBe(false);
      expect(spotLights.every((s) => s.intensity === 0)).toBe(true);
      expect(renderer.toggleHeadlights()).toBe(true);
      expect(spotLights.every((s) => s.intensity > 0)).toBe(true);

      renderer.setTurnSignalState('left');
      expect(renderer.getTurnSignalState()).toBe('left');
      expect(renderer.toggleWipers()).toBe(true);

      // Проверяем поворотники и фары на встроенной модели «Синара»
      expect(renderer.setVehicleModel('sinara')).toBe('sinara');
      expect(scene.getObjectByName('sinara-turn-front-left')).toBeDefined();
      expect(scene.getObjectByName('sinara-turn-rear-right')).toBeDefined();

      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      renderer.update(prev, curr, 1.0);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('changes camera.position when switching camera modes and clamps orbit limits', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);

    try {
      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();

      renderer.update(prev, curr, 1.0);
      const chasePos = renderer.getCamera().position.clone();

      expect(renderer.cycleCameraMode()).toBe('free-look');
      renderer.getCameraRig().applyOrbitDelta(0.9, 0.3);
      renderer.getCameraRig().stepOrbit(0.25, 0);
      renderer.update(prev, curr, 1.0);
      const freePos = renderer.getCamera().position.clone();
      expect(freePos.distanceTo(chasePos)).toBeGreaterThan(1.0);

      expect(renderer.cycleCameraMode()).toBe('cockpit');
      renderer.update(prev, curr, 1.0);
      const cockpitPos = renderer.getCamera().position.clone();
      expect(cockpitPos.distanceTo(chasePos)).toBeGreaterThan(4.0);

      // Проверка границ pitch [-5°, +70°] и distance [5..40 м]
      const rig = renderer.getCameraRig();
      rig.setMode('free-look');
      rig.applyOrbitDelta(0, 10);
      rig.applyZoomDelta(500);
      rig.stepOrbit(0.25, 0);
      rig.stepOrbit(0.25, 0);
      rig.stepOrbit(0.25, 0);
      expect(rig.getOrbitState().pitchRad).toBeLessThanOrEqual(CAMERA_MAX_PITCH_RAD + 1e-4);
      expect(rig.getOrbitState().distanceM).toBeLessThanOrEqual(CAMERA_MAX_DISTANCE_M + 1e-4);

      rig.applyOrbitDelta(0, -10);
      rig.applyZoomDelta(-500);
      rig.stepOrbit(0.25, 0);
      rig.stepOrbit(0.25, 0);
      rig.stepOrbit(0.25, 0);
      expect(rig.getOrbitState().pitchRad).toBeGreaterThanOrEqual(CAMERA_MIN_PITCH_RAD - 1e-4);
      expect(rig.getOrbitState().distanceM).toBeGreaterThanOrEqual(CAMERA_MIN_DISTANCE_M - 1e-4);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('ignores HUD button / pedal swipes in CameraController and orbits only on canvas swipes', () => {
    const dom = createMockDom();
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    const canvasEl = (globalThis as { document: { createElement: (t: string) => MockElement } }).document.createElement(
      'canvas'
    );
    const hudButtonEl = (globalThis as { document: { createElement: (t: string) => MockElement } }).document.createElement(
      'button'
    );
    const gasPedalEl = (globalThis as { document: { createElement: (t: string) => MockElement } }).document.createElement(
      'div'
    );
    gasPedalEl.dataset.uiControl = 'true';

    let controller: CameraController | null = null;
    try {
      expect(
        isUiControlEventTarget(
          hudButtonEl as unknown as EventTarget,
          canvasEl as unknown as HTMLElement
        )
      ).toBe(true);
      expect(
        isUiControlEventTarget(
          gasPedalEl as unknown as EventTarget,
          canvasEl as unknown as HTMLElement
        )
      ).toBe(true);
      expect(
        isUiControlEventTarget(
          canvasEl as unknown as EventTarget,
          canvasEl as unknown as HTMLElement
        )
      ).toBe(false);

      const rig = renderer.getCameraRig();
      rig.setMode('free-look');
      controller = new CameraController({
        element: canvasEl as unknown as HTMLElement,
        rig
      });

      const initialYaw = rig.getOrbitState().yawOffsetRad;
      const win = (globalThis as { window: { dispatchEvent: (e: unknown) => void } }).window;

      // Свайп, начавшийся на кнопке газа/тормоза, НЕ должен крутить камеру
      canvasEl.dispatchEvent({
        type: 'pointerdown',
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        clientX: 100,
        clientY: 100,
        target: gasPedalEl
      });
      win.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 250, clientY: 140 });
      win.dispatchEvent({ type: 'pointerup', pointerId: 1 });
      rig.stepOrbit(0.2, 0);
      expect(controller.getActivePointerCount()).toBe(0);
      expect(rig.getOrbitState().yawOffsetRad).toBeCloseTo(initialYaw, 5);

      // Свайп по свободному canvas крутит камеру
      canvasEl.dispatchEvent({
        type: 'pointerdown',
        pointerId: 2,
        pointerType: 'touch',
        button: 0,
        clientX: 100,
        clientY: 100,
        target: canvasEl
      });
      win.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 220, clientY: 120 });
      win.dispatchEvent({ type: 'pointerup', pointerId: 2 });
      rig.stepOrbit(0.2, 0);
      expect(rig.getOrbitState().yawOffsetRad).not.toBeCloseTo(initialYaw, 2);
    } finally {
      controller?.dispose();
      renderer.dispose();
      dom.restore();
    }
  });

  it('auto-returns chase camera after 3.5s only while moving > 5 km/h (keeps user angle when stationary or in free-look)', () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);

    try {
      const rig = renderer.getCameraRig();
      rig.setMode('chase');
      rig.applyOrbitDelta(1.2, 0.35);
      for (let i = 0; i < 8; i++) rig.stepOrbit(0.1, 0);
      const userYaw = rig.getOrbitState().yawOffsetRad;
      expect(userYaw).toBeGreaterThan(0.9);

      // Стоянка (0 км/ч) на протяжении 6 секунд -> угол сохраняется
      for (let i = 0; i < 60; i++) rig.stepOrbit(0.1, 0);
      expect(rig.getOrbitState().hasUserOrbit).toBe(true);
      expect(rig.getOrbitState().yawOffsetRad).toBeCloseTo(userYaw, 2);

      // В режиме free-look даже при движении 25 км/ч автовозврат отключён
      rig.setMode('free-look');
      for (let i = 0; i < 60; i++) rig.stepOrbit(0.1, 7.0);
      expect(rig.getOrbitState().yawOffsetRad).toBeCloseTo(userYaw, 2);

      // Возвращаемся в chase и едем > 5 км/ч (7 м/с = 25.2 км/ч) дольше CAMERA_AUTO_RETURN_DELAY_S (3.5с)
      rig.setMode('chase');
      const totalSteps = Math.ceil((CAMERA_AUTO_RETURN_DELAY_S + 2.0) / 0.1);
      for (let i = 0; i < totalSteps; i++) {
        rig.stepOrbit(0.1, 7.0);
      }
      expect(rig.getOrbitState().hasUserOrbit).toBe(false);
      expect(Math.abs(rig.getOrbitState().yawOffsetRad - 0.16)).toBeLessThan(0.05);
    } finally {
      renderer.dispose();
    }
  });
});
