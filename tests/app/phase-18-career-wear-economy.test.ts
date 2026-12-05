import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { DebugHud } from '../../src/app/hud/debug-hud';
import { GARAGE_UPGRADES, GarageOverlay } from '../../src/app/hud/garage-overlay';
import { ShiftSummaryOverlay } from '../../src/app/hud/shift-summary';
import { TouchControls } from '../../src/app/input/touch-controls';
import {
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '../../src/config';
import {
  computeShiftNetEarningsRub,
  FINE_DOOR_VIOLATION_RUB,
  FINE_POLE_DEWIRE_RUB,
  ShiftEconomySystem,
  type SimControlCommand,
  SimulationCore,
  WearSystem
} from '../../src/core';
import { computeWearDiagnosticLevels, WearAudioPlayer } from '../../src/render';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const testWire = validateCatenaryConfig(
  JSON.parse(readFileSync(join(root, 'configs/catenary/test-wire.json'), 'utf8'))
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
      disabled: false,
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
          if (c.tagName.toLowerCase() === sel.toLowerCase()) return c;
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

describe('Phase 18: Career, WearSystem, Acoustic Diagnostics, Economy & Garage', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('18.1: WearSystem accumulates wear from time, harsh braking & pole dewire, and slows down worn bearings', () => {
    const wear = new WearSystem();
    for (let i = 0; i < 60; i++) {
      wear.step({
        dtSec: 0.5,
        forwardSpeedMps: 12,
        brakePedal: 0.9,
        longitudinalAccelMps2: -3.2,
        hasTractionPower: true,
        poleDewiredCountDelta: i === 10 ? 1 : 0,
        joltCountDelta: i === 15 ? 1 : 0
      });
    }
    const snap = wear.getSnapshot();
    expect(snap.bearingsWearPct).toBeGreaterThan(2);
    expect(snap.brakePadsWearPct).toBeGreaterThan(10);
    expect(snap.poleInsertsWearPct).toBeGreaterThan(5);

    // Сравниваем физику разгона/выбега: новые подшипники vs изношенные (95%)
    const freshCore = new SimulationCore(ziu9, simSettings, testWire);
    const wornCore = new SimulationCore(ziu9, simSettings, testWire);
    wornCore.getWearSystem().setWearLevels({ bearings: 95 });

    try {
      let freshSpeed = 0;
      let wornSpeed = 0;
      for (let i = 0; i < 400; i++) {
        freshSpeed = freshCore.step({ ...IDLE_CMD, throttle: 1 }).curr.vehicle.forwardSpeedMps;
        wornSpeed = wornCore.step({ ...IDLE_CMD, throttle: 1 }).curr.vehicle.forwardSpeedMps;
      }
      // Изношенные подшипники хуже разгоняются (больше сопротивление качению)
      expect(wornSpeed).toBeLessThan(freshSpeed);

      // Накатом (throttle = 0) изношенные подшипники быстрее теряют скорость
      let freshCoast = freshSpeed;
      let wornCoast = wornSpeed;
      for (let i = 0; i < 240; i++) {
        freshCoast = freshCore.step(IDLE_CMD).curr.vehicle.forwardSpeedMps;
        wornCoast = wornCore.step(IDLE_CMD).curr.vehicle.forwardSpeedMps;
      }
      expect(wornCoast).toBeLessThan(freshCoast * 0.92);
      expect(wornSpeed - wornCoast).toBeGreaterThan(freshSpeed - freshCoast);
      expect(wornCore.getWearSystem().getModifiers().maxSpeedScale).toBeLessThan(0.7);
      expect(wornCore.getWearSystem().getModifiers().rollingResistanceForceN).toBeGreaterThan(2500);
    } finally {
      freshCore.dispose();
      wornCore.dispose();
    }
  });

  it('18.1: WearAudioPlayer triggers bearing hum (>50% & >30 km/h) and brake squeal (>60%) with soundproofing attenuation', () => {
    const belowThresholds = computeWearDiagnosticLevels({
      bearingsWearPct: 45,
      brakePadsWearPct: 55,
      speedKmh: 35,
      brakePedal: 0.8,
      soundproofingMultiplier: 1
    });
    expect(belowThresholds.bearingHumGain).toBe(0);
    expect(belowThresholds.brakeSquealGain).toBe(0);

    const slowSpeed = computeWearDiagnosticLevels({
      bearingsWearPct: 85,
      brakePadsWearPct: 50,
      speedKmh: 28,
      brakePedal: 0,
      soundproofingMultiplier: 1
    });
    expect(slowSpeed.bearingHumGain).toBe(0);

    const loud = computeWearDiagnosticLevels({
      bearingsWearPct: 85,
      brakePadsWearPct: 80,
      speedKmh: 45,
      brakePedal: 0.7,
      soundproofingMultiplier: 1
    });
    expect(loud.bearingHumGain).toBeGreaterThan(0.02);
    expect(loud.brakeSquealGain).toBeGreaterThan(0.015);

    const quiet = computeWearDiagnosticLevels({
      bearingsWearPct: 85,
      brakePadsWearPct: 80,
      speedKmh: 45,
      brakePedal: 0.7,
      soundproofingMultiplier: 0.25
    });
    expect(quiet.bearingHumGain).toBeCloseTo(loud.bearingHumGain * 0.25, 6);
    expect(quiet.brakeSquealGain).toBeCloseTo(loud.brakeSquealGain * 0.25, 6);

    const player = new WearAudioPlayer({ enabled: true, createAudioContext: () => null });
    const levels = player.update({
      bearingsWearPct: 80,
      brakePadsWearPct: 75,
      speedKmh: 42,
      brakePedal: 0.5,
      soundproofingMultiplier: 1
    });
    expect(levels.bearingHumGain).toBeGreaterThan(0);
    expect(levels.brakeSquealGain).toBeGreaterThan(0);
    player.dispose();
  });

  it('18.2: ShiftEconomySystem computes (passengers*5) - fines - (energy*0.5) and integrates into HUD and ShiftSummaryOverlay', () => {
    expect(computeShiftNetEarningsRub(20, 50, 12)).toBe(44);

    const econ = new ShiftEconomySystem(0);
    econ.startNewShift(0);
    econ.step({
      dtSec: 36,
      totalPassengersServed: 25,
      forwardSpeedMps: 10,
      motorTorqueNm: 500,
      hasTractionPower: true,
      wheelRadiusM: 0.5,
      gearRatio: 8,
      events: [
        { type: 'pole_dewired', simTimeSec: 10, side: 'left', reason: 'wire_gap' },
        { type: 'door_traction_penalty', simTimeSec: 20 }
      ]
    });

    const snap = econ.getSnapshot();
    expect(snap.passengersServed).toBe(25);
    expect(snap.passengerRevenueRub).toBe(125);
    expect(snap.finesRub).toBe(FINE_POLE_DEWIRE_RUB + FINE_DOOR_VIOLATION_RUB);
    expect(snap.energyConsumedKwh).toBeGreaterThan(0);
    expect(snap.netShiftEarningsRub).toBeCloseTo(
      125 - snap.finesRub - snap.energyConsumedKwh * 0.5,
      1
    );

    const finished = econ.finishShift();
    expect(finished.shiftActive).toBe(false);
    expect(finished.walletBalanceRub).toBeCloseTo(finished.netShiftEarningsRub, 2);

    const dom = makeMinimalDom();
    const hud = new DebugHud({
      onCycleCamera: () => {},
      onToggleDoors: () => {},
      onReattachPoles: () => {},
      onResetVehicle: () => {}
    });
    const summary = new ShiftSummaryOverlay({
      onOpenGarage: () => {},
      onStartNewShift: () => {}
    });

    try {
      hud.setMoneyState(finished.walletBalanceRub);
      const moneyEl = dom.created.find((e) => e.dataset.hudMetric === 'money');
      expect(moneyEl?.textContent).toContain('₽');

      summary.show(finished);
      expect(summary.isVisible()).toBe(true);
    } finally {
      summary.dispose();
      hud.dispose();
      dom.restore();
    }
  });

  it('18.3: GarageOverlay sells PoleInserts, PowerSteering & Soundproofing and updates vehicle physics & steering return', () => {
    const dom = makeMinimalDom();
    const econ = new ShiftEconomySystem(200);
    const wear = new WearSystem();
    wear.setWearLevels({ bearings: 50, brakePads: 60, poleInserts: 70 });

    const touch = new TouchControls({
      onToggleDoors: () => {},
      onToggleHandbrake: () => {},
      onToggleReverse: () => {},
      onReattachPoles: () => {},
      onHorn: () => {}
    });

    const garage = new GarageOverlay({
      onBuyUpgrade: (id, price) => {
        if (!econ.spendFromWallet(price)) return false;
        wear.applyUpgrade(id);
        touch.setSteeringReturnBoost(wear.hasUpgrade('powerSteering'));
        garage.sync(econ.getSnapshot(), wear.getSnapshot());
        return true;
      },
      onRepair: (comp, price) => {
        if (!econ.spendFromWallet(price)) return false;
        wear.repair(comp);
        garage.sync(econ.getSnapshot(), wear.getSnapshot());
        return true;
      }
    });

    try {
      garage.show(econ.getSnapshot(), wear.getSnapshot());
      expect(garage.isVisible()).toBe(true);

      const beforeMods = wear.getModifiers();
      expect(beforeMods.steeringSpeedMultiplier).toBe(1);
      expect(beforeMods.wearAudioMultiplier).toBe(1);

      // Покупаем все 3 улучшения по очереди
      const totalUpgradeCost = GARAGE_UPGRADES.reduce((sum, u) => sum + u.priceRub, 0);
      for (const item of GARAGE_UPGRADES) {
        const btn = dom.created.find((e) => e.attributes['data-garage-buy'] === item.id)!;
        expect(btn.disabled).toBe(false);
        btn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
        expect(btn.textContent).toContain('Куплено');
      }

      expect(econ.getWalletBalanceRub()).toBe(200 - totalUpgradeCost);

      const afterMods = wear.getModifiers();
      expect(wear.getSnapshot().poleInsertsWearPct).toBe(0);
      expect(afterMods.poleLateralToleranceMultiplier).toBeCloseTo(1.28, 2);
      expect(afterMods.steeringSpeedMultiplier).toBeGreaterThan(1.5);
      expect(afterMods.wearAudioMultiplier).toBe(0.25);
      expect(touch.getWheelReturnTransition()).toContain('95ms');

      // Проверка отладочной кнопки «Max Износ» в ?debug=1
      let maxWearTriggered = false;
      const debugHud = new DebugHud(
        {
          onCycleCamera: () => {},
          onToggleDoors: () => {},
          onReattachPoles: () => {},
          onResetVehicle: () => {},
          onMaxWear: () => {
            maxWearTriggered = true;
            wear.setWearLevels({ bearings: 100, brakePads: 100 });
          }
        },
        { debugHudEnabled: true }
      );
      const maxWearBtn = dom.created.find((e) => e.dataset.hudControl === 'max-wear');
      expect(maxWearBtn).toBeDefined();
      expect(maxWearBtn?.textContent).toBe('Max Износ');
      maxWearBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(maxWearTriggered).toBe(true);
      expect(wear.getSnapshot().bearingsWearPct).toBe(100);
      expect(wear.getSnapshot().brakePadsWearPct).toBe(100);
      debugHud.dispose();
    } finally {
      garage.dispose();
      touch.dispose();
      dom.restore();
    }
  });
});
