import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { TractionMotorSound } from '../../src/app/audio/traction-motor-sound';
import { DebugHud } from '../../src/app/hud/debug-hud';
import { MirrorsOverlay } from '../../src/app/hud/mirrors-overlay';
import { PreflightChecklistHud } from '../../src/app/hud/preflight-checklist';
import { TutorialManager } from '../../src/app/tutorial/tutorial-manager';
import {
  validateCityMapConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig,
  validateWireGraphConfig
} from '../../src/config';
import {
  generateWireFromMap,
  getDepotStartPose,
  type SimControlCommand,
  SimulationCore,
  wireGraphToCatenaryConfig
} from '../../src/core';
import { TrolleybusRenderer } from '../../src/render';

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
  disabled: boolean;
  offsetParent: unknown;
  style: Record<string, string>;
  dataset: Record<string, string>;
  attributes: Record<string, string>;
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
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: (t: string, fn: (e: unknown) => void) => void;
  removeEventListener: () => void;
  dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => void;
  querySelector: (sel: string) => MockEl | null;
  getBoundingClientRect: () => { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

function makeMinimalDom() {
  const created: MockEl[] = [];

  const matchesSelector = (el: MockEl, sel: string): boolean => {
    const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel.trim());
    if (attrMatch) {
      const key = attrMatch[1]!;
      const val = attrMatch[2]!;
      if (el.attributes[key] === val) return true;
      if (key.startsWith('data-')) {
        const camel = key
          .slice(5)
          .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        return el.dataset[camel] === val;
      }
      return false;
    }
    return el.tagName.toLowerCase() === sel.toLowerCase();
  };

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
      disabled: false,
      offsetParent: {},
      style: {},
      dataset: {},
      attributes: {},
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
      setAttribute: (k: string, v: string) => {
        el.attributes[k] = v;
      },
      getAttribute: (k: string) => el.attributes[k] ?? null,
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
        for (const c of el.children) {
          if (matchesSelector(c, sel)) return c;
          const nested = c.querySelector(sel);
          if (nested) return nested;
        }
        return null;
      },
      getBoundingClientRect: () => ({
        left: 20,
        top: 100,
        right: 80,
        bottom: 140,
        width: 60,
        height: 40
      })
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
    getElementById: (id: string) => created.find((e) => e.id === id) ?? null,
    querySelector: (sel: string) => body.querySelector(sel)
  };
  return {
    created,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phase 17: Depot spawn, Pre-flight checklist, TutorialMode, Mirrors, Motor SFX & Depot switch', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('17.1: spawns inside depot_4_amz under overhead wire with stowed poles and reattaches cleanly', () => {
    const wireGraph = generateWireFromMap(cityMapCfg);
    const catenary = wireGraphToCatenaryConfig(wireGraph);
    const depotPose = getDepotStartPose(cityMapCfg, 'depot_4_amz');
    const depot = cityMapCfg.depots.find((d) => d.id === 'depot_4_amz')!;

    const distFromCenter = Math.hypot(
      depotPose.x - depot.position.x,
      depotPose.z - depot.position.z
    );
    expect(distFromCenter).toBeLessThan(depot.radius * 0.7);

    const core = new SimulationCore(
      ziu9,
      simSettings,
      catenary,
      0,
      stopsCfg,
      undefined,
      {
        x: depotPose.x,
        z: depotPose.z,
        yawRad: depotPose.yawRad,
        polesStowed: true,
        initialDoorsOpen: true
      }
    );

    try {
      const initSnap = core.getSnapshots().curr;
      expect(initSnap.poles[0]!.contactState).toBe('stowed');
      expect(initSnap.poles[1]!.contactState).toBe('stowed');
      expect(initSnap.vehicle.hasTractionPower).toBe(false);
      expect(initSnap.doors.every((d) => d.openRatio > 0.9)).toBe(true);

      // Поднимаем штанги прямо в точке спавна в депо — обе должны встать на провод
      const reattachSteps = Math.ceil(ziu9.poles.reattachDurationSec * simSettings.fixedHz) + 5;
      let snap = core.step({ ...IDLE_CMD, handbrake: true, reattachPoles: true }).curr;
      for (let i = 0; i < reattachSteps; i++) {
        snap = core.step({ ...IDLE_CMD, handbrake: true }).curr;
      }
      expect(snap.poles[0]!.contactState).toBe('on_wire');
      expect(snap.poles[1]!.contactState).toBe('on_wire');
      expect(snap.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });

  it('17.1: PreflightChecklistHud enforces sequential startup steps and unlocks throttle only on Ready', () => {
    const dom = makeMinimalDom();
    const wireGraph = generateWireFromMap(cityMapCfg);
    const catenary = wireGraphToCatenaryConfig(wireGraph);
    const depotPose = getDepotStartPose(cityMapCfg, 'depot_4_amz');

    const core = new SimulationCore(ziu9, simSettings, catenary, 0, stopsCfg, undefined, {
      x: depotPose.x,
      z: depotPose.z,
      yawRad: depotPose.yawRad,
      polesStowed: true,
      initialDoorsOpen: true
    });

    let handbrakeActive = true;
    let readyCount = 0;
    let polesTrigger = false;
    let doorsTrigger = false;

    const preflight = new PreflightChecklistHud({
      onToggleMainBreaker: () => {},
      onRaisePoles: () => {
        polesTrigger = true;
      },
      onCloseDoors: () => {
        doorsTrigger = true;
      },
      onReleaseHandbrake: () => {
        handbrakeActive = false;
      },
      onComplete: () => {
        readyCount += 1;
      }
    });

    try {
      expect(preflight.isThrottleBlocked()).toBe(true);

      const stepGv = dom.created.find((e) => e.attributes['data-preflight-step'] === 'gv')!;
      const stepPoles = dom.created.find((e) => e.attributes['data-preflight-step'] === 'poles')!;
      const stepDoors = dom.created.find((e) => e.attributes['data-preflight-step'] === 'doors')!;
      const stepHb = dom.created.find((e) => e.attributes['data-preflight-step'] === 'handbrake')!;
      const readyBtn = dom.created.find((e) => e.attributes['data-preflight-ready'] === 'true')!;

      // Попытка поднять штанги до ГВ игнорируется
      stepPoles.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(polesTrigger).toBe(false);

      // Шаг 1: ГВ
      stepGv.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(preflight.getState().mainBreakerOn).toBe(true);

      // Шаг 2: Штанги
      stepPoles.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(polesTrigger).toBe(true);
      const reattachSteps = Math.ceil(ziu9.poles.reattachDurationSec * simSettings.fixedHz) + 5;
      let snap = core.step({ ...IDLE_CMD, handbrake: true, reattachPoles: true }).curr;
      for (let i = 0; i < reattachSteps; i++) {
        snap = core.step({ ...IDLE_CMD, handbrake: true }).curr;
      }
      preflight.updateFromSnapshot(snap, handbrakeActive);
      expect(preflight.getState().polesOnWire).toBe(true);

      // Шаг 3: Двери
      stepDoors.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(doorsTrigger).toBe(true);
      snap = core.step({ ...IDLE_CMD, handbrake: true, doorCommand: 'close' }).curr;
      for (let i = 0; i < 400; i++) {
        snap = core.step({ ...IDLE_CMD, handbrake: true }).curr;
      }
      preflight.updateFromSnapshot(snap, handbrakeActive);
      expect(preflight.getState().doorsClosed).toBe(true);

      // Шаг 4: Ручной тормоз
      stepHb.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(handbrakeActive).toBe(false);
      preflight.updateFromSnapshot(snap, handbrakeActive);
      expect(preflight.allStepsDone()).toBe(true);
      expect(readyBtn.disabled).toBe(false);

      // До нажатия «Готов к выезду» газ ещё заблокирован
      expect(preflight.isThrottleBlocked()).toBe(true);

      // Нажимаем «Готов к выезду»
      readyBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(readyCount).toBe(1);
      expect(preflight.isThrottleBlocked()).toBe(false);
      expect(preflight.isVisible()).toBe(false);
    } finally {
      preflight.dispose();
      core.dispose();
      dom.restore();
    }
  });

  it('17.2: TutorialManager adds HUD button and advances through all 4 steps independently', () => {
    const dom = makeMinimalDom();
    let started = 0;
    let completed = 0;

    const tutorial = new TutorialManager({
      onStartTutorial: () => {
        started += 1;
      },
      onCompleteTutorial: () => {
        completed += 1;
      }
    });

    const hud = new DebugHud({
      onCycleCamera: () => {},
      onToggleDoors: () => {},
      onReattachPoles: () => {},
      onResetVehicle: () => {},
      onToggleTutorial: () => {
        tutorial.toggle();
      }
    });

    try {
      const tutorialBtn = dom.created.find((e) => e.dataset.hudControl === 'tutorial');
      expect(tutorialBtn).toBeDefined();

      tutorialBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(started).toBe(1);
      expect(tutorial.isActive()).toBe(true);
      expect(tutorial.getCurrentStep().id).toBe('exit_depot');

      const wireGraph = generateWireFromMap(cityMapCfg);
      const catenary = wireGraphToCatenaryConfig(wireGraph);
      const depotPose = getDepotStartPose(cityMapCfg, 'depot_4_amz');
      const core = new SimulationCore(ziu9, simSettings, catenary, 0, stopsCfg, undefined, {
        x: depotPose.x,
        z: depotPose.z,
        yawRad: depotPose.yawRad
      });
      try {
        const baseSnap = core.getSnapshots().curr;

        // Шаг 1: выезд > 28 м при штангах на проводе
        tutorial.update(baseSnap, 0.016);
        const snapExit = {
          ...baseSnap,
          vehicle: {
            ...baseSnap.vehicle,
            position: { x: baseSnap.vehicle.position.x + 32, y: 0, z: baseSnap.vehicle.position.z }
          }
        };
        tutorial.update(snapExit, 0.016);
        expect(tutorial.getCurrentStep().id).toBe('first_stop');

        // Шаг 2: скорость 0, двери открыты, посадка пассажиров
        const snapStop = {
          ...snapExit,
          vehicle: { ...snapExit.vehicle, forwardSpeedMps: 0 },
          doors: snapExit.doors.map((d) => ({ ...d, openRatio: 1 })),
          stopState: {
            ...snapExit.stopState,
            passengersOnBoard: snapExit.stopState.passengersOnBoard + 3
          }
        };
        tutorial.update(snapStop, 0.5);
        expect(tutorial.getCurrentStep().id).toBe('switch_traversal');

        // Шаг 3: успешный проезд стрелки без схода штанг
        const snapSwitch = {
          ...snapStop,
          events: [
            {
              type: 'switch_passed' as const,
              simTimeSec: 12,
              switchId: 'sw_demo',
              selectedBranch: 'main' as const,
              success: true
            }
          ]
        };
        tutorial.update(snapSwitch, 0.5);
        expect(tutorial.getCurrentStep().id).toBe('arrival');

        // Шаг 4: прибытие на конечную
        const snapArrival = {
          ...snapSwitch,
          events: [],
          route: { ...snapSwitch.route, status: 'completed' as const }
        };
        tutorial.update(snapArrival, 0.5);
        expect(tutorial.isCompleted()).toBe(true);
        expect(completed).toBe(1);
      } finally {
        core.dispose();
      }
    } finally {
      hud.dispose();
      tutorial.dispose();
      dom.restore();
    }
  });

  it('17.3: adds depot entry switches, side mirror cameras/overlay, and traction motor sound synthesis', () => {
    const wireGraph = generateWireFromMap(cityMapCfg);
    validateWireGraphConfig(wireGraph);

    // Проверяем наличие стрелок въезда в депо
    const depotEntrySwitches = wireGraph.nodes.filter(
      (n) => n.type === 'switch' && n.id.includes('depot_entry_')
    );
    expect(depotEntrySwitches.length).toBeGreaterThanOrEqual(cityMapCfg.depots.length);

    // Проверяем зеркала в рендерере без роста scene.children.length
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    const core = new SimulationCore(ziu9, simSettings);
    const dom = makeMinimalDom();
    const mirrorsOverlay = new MirrorsOverlay();
    const motorSound = new TractionMotorSound();

    try {
      const initialChildren = renderer.getSceneChildCount();
      renderer.setMirrorsEnabled(true);
      expect(renderer.isMirrorsEnabled()).toBe(true);
      expect(renderer.getSceneChildCount()).toBe(initialChildren);

      const { prev, curr } = core.getSnapshots();
      renderer.update(prev, curr, 1.0);
      const cams = renderer.getMirrorCameras();
      expect(cams.left.position.x).toBeLessThan(0);
      expect(cams.right.position.x).toBeGreaterThan(0);

      mirrorsOverlay.setVisible(true);
      mirrorsOverlay.setDoorsOpenIndicator(true);
      expect(mirrorsOverlay.isVisible()).toBe(true);

      motorSound.update(10, 800, 0, true);
      motorSound.setMuted(true);
      expect(motorSound.isMuted()).toBe(true);
    } finally {
      motorSound.dispose();
      mirrorsOverlay.dispose();
      dom.restore();
      core.dispose();
      renderer.dispose();
    }
  });
});
