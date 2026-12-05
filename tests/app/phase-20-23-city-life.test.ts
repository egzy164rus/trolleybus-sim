import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import RAPIER from '@dimforge/rapier3d-compat';
import { beforeAll, describe, expect, it } from 'vitest';
import { DebugHud } from '../../src/app/hud/debug-hud';
import { MinimapOverlay } from '../../src/app/hud/minimap-overlay';
import {
  validateCityMapConfig,
  validateRouteConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '../../src/config';
import {
  AITrafficSystem,
  computeWetRoadGrip,
  evaluateTrafficLightColor,
  FINE_RED_LIGHT_RUB,
  FINE_STOP_REQUEST_IGNORED_RUB,
  FINE_TRAFFIC_COLLISION_RUB,
  SCHEDULE_LATE_FINE_RUB,
  SCHEDULE_ON_TIME_BONUS_RUB,
  ScheduleSystem,
  ShiftEconomySystem,
  type SimControlCommand,
  SimulationCore,
  TRAFFIC_LIGHT_CYCLE_SEC,
  TRAFFIC_LIGHT_GREEN_SEC,
  TRAFFIC_LIGHT_RED_SEC,
  TRAFFIC_LIGHT_YELLOW_SEC,
  TrafficLightSystem
} from '../../src/core';
import {
  PassengerRenderer,
  TrafficLightRenderer,
  TrafficVehicleRenderer,
  TrolleybusRenderer,
  WheelSplashSystem
} from '../../src/render';
import { RenderDisposer } from '../../src/render/memory/disposer';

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
const routeCfg = validateRouteConfig(
  JSON.parse(readFileSync(join(root, 'configs/routes/route-1.json'), 'utf8')),
  stopsCfg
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

function makeMinimalDomWithCanvas() {
  const created: Array<Record<string, unknown>> = [];
  const canvasCalls: string[] = [];

  const makeMockCtx = () => ({
    clearRect: () => canvasCalls.push('clearRect'),
    fillRect: () => canvasCalls.push('fillRect'),
    strokeRect: () => canvasCalls.push('strokeRect'),
    fillText: () => {},
    beginPath: () => canvasCalls.push('beginPath'),
    moveTo: () => {},
    lineTo: () => {},
    arc: () => canvasCalls.push('arc'),
    stroke: () => canvasCalls.push('stroke'),
    fill: () => canvasCalls.push('fill'),
    closePath: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter'
  });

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
      width: 300,
      height: 300,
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
      getContext: () => (tag.toLowerCase() === 'canvas' ? makeMockCtx() : null),
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        const arr = listeners.get(t) ?? [];
        arr.push(fn);
        listeners.set(t, arr);
      },
      removeEventListener: () => {},
      dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => {
        const arr = listeners.get(ev.type) ?? [];
        for (const fn of arr) fn(ev);
      },
      querySelector: () => null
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
    canvasCalls,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phases 20-23: Living city, traffic lights, schedule, AI traffic, rain physics, minimap & free roam', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  it('Phase 20: renders InstancedMesh passengers at stops and handles stop-request lamp & ignore fine', () => {
    const disposer = new RenderDisposer();
    const passRenderer = new PassengerRenderer(disposer);
    passRenderer.initFromStops(stopsCfg);

    expect(passRenderer.getInstanceCount()).toBeGreaterThan(0);
    expect(passRenderer.group.visible).toBe(true);
    passRenderer.setFreeRoam(true);
    expect(passRenderer.group.visible).toBe(false);
    passRenderer.setFreeRoam(false);
    expect(passRenderer.group.visible).toBe(true);
    disposer.disposeAll();

    const core = new SimulationCore(ziu9, simSettings, undefined, 0, stopsCfg, routeCfg);
    core.triggerStopRequest();
    expect(core.isStopRequested()).toBe(true);
    core.setFreeRoam(true);
    expect(core.isStopRequested()).toBe(false);
    core.dispose();

    const econ = new ShiftEconomySystem(200);
    econ.recordStopRequestIgnored();
    expect(econ.getSnapshot().finesRub).toBe(FINE_STOP_REQUEST_IGNORED_RUB);
    expect(econ.getSnapshot().driverRating).toBeLessThan(100);
  });

  it('Phase 21: cycles traffic lights 15s green -> 3s yellow -> 15s red, fines red-light violations > 5 km/h, and scores schedule', () => {
    expect(TRAFFIC_LIGHT_GREEN_SEC).toBe(15);
    expect(TRAFFIC_LIGHT_YELLOW_SEC).toBe(3);
    expect(TRAFFIC_LIGHT_RED_SEC).toBe(15);
    expect(TRAFFIC_LIGHT_CYCLE_SEC).toBe(33);

    expect(evaluateTrafficLightColor(0, 0, 'ns')).toBe('green');
    expect(evaluateTrafficLightColor(15.5, 0, 'ns')).toBe('yellow');
    expect(evaluateTrafficLightColor(18.5, 0, 'ns')).toBe('red');
    expect(evaluateTrafficLightColor(0, 0, 'ew')).toBe('red');

    const tl = new TrafficLightSystem(cityMapCfg);
    const posts = tl.getPosts();
    expect(posts.length).toBeGreaterThan(4);

    // Найдём любой светофор и переведём время на его красную фазу
    const testPost = posts[0]!;
    let redTime = 0;
    for (let t = 0; t < TRAFFIC_LIGHT_CYCLE_SEC; t += 1) {
      if (evaluateTrafficLightColor(t, testPost.phaseOffsetSec, testPost.axis) === 'red') {
        redTime = t + 0.5;
        break;
      }
    }

    // Шаг до красной фазы перед стоп-линией, затем пересечение на скорости 10 м/с (36 км/ч > 5 км/ч)
    const preX = testPost.stopLineX - testPost.approachDirX * 1.0;
    const preZ = testPost.stopLineZ - testPost.approachDirZ * 1.0;
    const postX = testPost.stopLineX + testPost.approachDirX * 1.0;
    const postZ = testPost.stopLineZ + testPost.approachDirZ * 1.0;
    const fwd = { x: testPost.approachDirX, y: 0, z: testPost.approachDirZ };

    tl.step(redTime, { x: preX, y: 0, z: preZ }, fwd, 10, false);
    const violation = tl.step(0.2, { x: postX, y: 0, z: postZ }, fwd, 10, false);
    expect(violation).not.toBeNull();
    expect(violation!.postId).toBe(testPost.id);

    const econ = new ShiftEconomySystem(0);
    econ.recordRedLightViolation();
    expect(econ.getSnapshot().finesRub).toBe(FINE_RED_LIGHT_RUB);
    expect(econ.getSnapshot().redLightFinesCount).toBe(1);

    // 3D-рендер светофоров (столб + 3 линзы)
    const disposer = new RenderDisposer();
    const tlRender = new TrafficLightRenderer(disposer);
    tlRender.initPosts(posts);
    tlRender.update(tl);
    expect(tlRender.group.visible).toBe(true);
    expect(tlRender.group.children.length).toBe(4);
    disposer.disposeAll();

    // Расписание: ±1 мин -> +10 ₽, >3 мин -> штраф -30 ₽
    const schedule = new ScheduleSystem();
    const onTime = schedule.evaluateStopArrival('stop_1', 110, 120);
    expect(onTime?.bonusRub).toBe(SCHEDULE_ON_TIME_BONUS_RUB);
    expect(onTime?.fineRub).toBe(0);

    const late = schedule.evaluateStopArrival('stop_2', 400, 180);
    expect(late?.bonusRub).toBe(0);
    expect(late?.fineRub).toBe(SCHEDULE_LATE_FINE_RUB);
  });

  it('Phase 22: runs AI traffic yielding/stopping at red lights, handles collisions, and simulates wet-road aquaplaning + splashes', () => {
    const tl = new TrafficLightSystem(cityMapCfg);
    const traffic = new AITrafficSystem(cityMapCfg);
    expect(traffic.getVehicles().length).toBeGreaterThanOrEqual(12);

    // Столкновение с AI-машиной
    const targetCar = traffic.getVehicles()[0]!;
    const collision = traffic.step(0.05, tl, { x: targetCar.x, y: 0, z: targetCar.z }, 8);
    expect(collision).not.toBeNull();

    const econ = new ShiftEconomySystem(0);
    econ.recordTrafficCollision();
    expect(econ.getSnapshot().finesRub).toBe(FINE_TRAFFIC_COLLISION_RUB);

    const disposer = new RenderDisposer();
    const tvRender = new TrafficVehicleRenderer(disposer);
    tvRender.update(traffic.getVehicles());
    expect(tvRender.group.visible).toBe(true);

    const splash = new WheelSplashSystem(disposer);
    splash.update(
      0.016,
      1.0,
      [
        {
          id: 'fl',
          side: 'left',
          axle: 'front',
          worldPosition: { x: 0, y: 0.4, z: 0 },
          steerAngleRad: 0,
          spinAngleRad: 0,
          suspensionCompressionM: 0,
          isGrounded: true
        }
      ],
      10
    );
    expect(splash.points.visible).toBe(true);
    disposer.disposeAll();

    // Физика мокрой дороги / аквапланирование
    const dry = computeWetRoadGrip(0, 15, 0.8);
    const wet = computeWetRoadGrip(1.0, 15, 0.8);
    expect(dry.gripMultiplier).toBe(1);
    expect(dry.isAquaplaning).toBe(false);
    expect(wet.gripMultiplier).toBeLessThan(0.5);
    expect(wet.brakeEfficiencyScale).toBeLessThan(0.7);
    expect(wet.isAquaplaning).toBe(true);

    // Сравниваем тормозной путь на сухом и мокром покрытии в Rapier SimulationCore
    const runBrakingTest = (rain: number): number => {
      const core = new SimulationCore(ziu9, simSettings);
      core.setRainIntensity(rain);
      for (let i = 0; i < 240; i++) {
        core.step({ ...IDLE_CMD, throttle: 1 });
      }
      const startBrakeZ = core.getSnapshots().curr.vehicle.position.z;
      for (let i = 0; i < 180; i++) {
        core.step({ ...IDLE_CMD, brake: 1 });
      }
      const endBrakeZ = core.getSnapshots().curr.vehicle.position.z;
      core.dispose();
      return Math.abs(endBrakeZ - startBrakeZ);
    };

    const dryStopDist = runBrakingTest(0);
    const wetStopDist = runBrakingTest(1.0);
    expect(wetStopDist).toBeGreaterThan(dryStopDist * 1.15);
  });

  it('Phase 23: opens 2D minimap overlay and disables schedule/passengers/fines in Free Roam mode', () => {
    const dom = makeMinimalDomWithCanvas();
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    const core = new SimulationCore(ziu9, simSettings, undefined, 0, stopsCfg, routeCfg);
    core.step(IDLE_CMD);
    const { curr } = core.getSnapshots();

    let freeRoam = false;
    const minimap = new MinimapOverlay(cityMapCfg, stopsCfg);
    const econ = new ShiftEconomySystem(0);
    const schedule = new ScheduleSystem();

    const hud = new DebugHud({
      onCycleCamera: () => {},
      onToggleDoors: () => {},
      onReattachPoles: () => {},
      onResetVehicle: () => {},
      onToggleMinimap: () => {
        const opened = minimap.toggle();
        hud.setMinimapState(opened);
      },
      onToggleFreeRoam: () => {
        freeRoam = !freeRoam;
        core.setFreeRoam(freeRoam);
        econ.setFreeRoam(freeRoam);
        schedule.setEnabled(!freeRoam);
        hud.setFreeRoamState(freeRoam);
      }
    });

    try {
      const mapBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'minimap'
      );
      const freeBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'free-roam'
      );
      const stopLamp = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudIndicator === 'stop-request'
      );

      expect(mapBtn).toBeDefined();
      expect(freeBtn).toBeDefined();
      expect(stopLamp).toBeDefined();

      // Открытие карты и отрисовка дорог/остановок/стрелки троллейбуса
      expect(minimap.isOpen()).toBe(false);
      (mapBtn!.dispatchEvent as (ev: unknown) => void)({ type: 'click', stopPropagation: () => {} });
      expect(minimap.isOpen()).toBe(true);
      minimap.render({ snapshot: curr });
      expect(dom.canvasCalls).toContain('stroke');
      expect(dom.canvasCalls).toContain('arc');

      // Включение Свободной езды отключает расписание, пассажиров и штрафы
      (freeBtn!.dispatchEvent as (ev: unknown) => void)({ type: 'click', stopPropagation: () => {} });
      expect(freeRoam).toBe(true);
      expect(core.isFreeRoam()).toBe(true);
      expect(schedule.isEnabled()).toBe(false);
      econ.recordRedLightViolation();
      econ.recordTrafficCollision();
      expect(econ.getSnapshot().finesRub).toBe(0);
    } finally {
      hud.dispose();
      minimap.dispose();
      core.dispose();
      renderer.dispose();
      dom.restore();
    }
  });
});
