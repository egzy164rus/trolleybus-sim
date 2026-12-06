import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DebugHud, isInspectModeQueryEnabled } from '../../src/app/hud/debug-hud';
import {
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '../../src/config';
import {
  buildStaticCityData,
  pointToSegmentDistSq,
  SimulationCore
} from '../../src/core';
import { RAPIER_GROUND_HALF_EXTENT_M } from '../../src/core/physics/rapier-vehicle';
import { TrolleybusRenderer } from '../../src/render';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { createGroundMesh } from '../../src/render/world/ground-mesh';
import type { SimControlCommand, StaticCityJson } from '../../src/shared';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const staticCityRaw = JSON.parse(
  readFileSync(join(root, 'configs/static-city.json'), 'utf8')
) as StaticCityJson;

const IDLE_CMD: SimControlCommand = {
  throttle: 0,
  brake: 0,
  steerNorm: 0,
  handbrake: false,
  reverseGear: false,
  reattachPoles: false,
  lowerPoles: false,
  doorCommand: 'none'
};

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
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phase 27: Chelyaba 2 map replacement & ?inspect=1 Map Inspector mode', () => {
  it('loads Chelyaba 2 corridors, poles, vehicle_paths wire graph, and ensures 0 building-road overlaps', () => {
    const built = buildStaticCityData(staticCityRaw);

    expect(built.world.roads.length).toBeGreaterThanOrEqual(1967);
    // 1025 опор в JSON; одна опора на пересечении может быть отброшена,
    // если после выталкивания с асфальта она оказалась на чужой дороге.
    expect(built.world.poles.length).toBeGreaterThanOrEqual(1020);
    expect(built.world.poles.length).toBeLessThanOrEqual(1025);
    expect(built.world.wires.length).toBeGreaterThan(2000);
    expect(built.world.wires[0]!.wireSpacingM).toBeCloseTo(0.96, 3);
    expect(built.world.wires[0]!.yM).toBeCloseTo(6.0, 3);
    expect(built.wireGraph.nodes[0]!.suspensionHeightM).toBeCloseTo(6.0, 3);
    expect(built.catenary.segments.length).toBeGreaterThan(2000);
    expect(built.wireGraph.edges.length).toBe(built.world.wires.length);
    expect(built.catenary.switches.length).toBeGreaterThan(0);

    // Проверим каждую дорогу и каждое здание по центру и 4 углам
    const cell = 50;
    const roadGrid = new Map<string, typeof built.world.roads[number][]>();
    for (const r of built.world.roads) {
      const pad = 40;
      const minGx = Math.floor((Math.min(r.x1, r.x2) - pad) / cell);
      const maxGx = Math.floor((Math.max(r.x1, r.x2) + pad) / cell);
      const minGz = Math.floor((Math.min(r.z1, r.z2) - pad) / cell);
      const maxGz = Math.floor((Math.max(r.z1, r.z2) + pad) / cell);
      for (let gx = minGx; gx <= maxGx; gx++) {
        for (let gz = minGz; gz <= maxGz; gz++) {
          const gk = `${gx},${gz}`;
          let arr = roadGrid.get(gk);
          if (!arr) {
            arr = [];
            roadGrid.set(gk, arr);
          }
          arr.push(r);
        }
      }
    }

    let overlappingCount = 0;
    for (const b of built.world.buildings) {
      const cos = Math.cos(b.yawRad);
      const sin = Math.sin(b.yawRad);
      const hw = b.widthM * 0.5;
      const hd = b.depthM * 0.5;
      const pts: Array<[number, number]> = [
        [b.x, b.z],
        [b.x + cos * hw + sin * hd, b.z - sin * hw + cos * hd],
        [b.x - cos * hw + sin * hd, b.z + sin * hw + cos * hd],
        [b.x + cos * hw - sin * hd, b.z - sin * hw - cos * hd],
        [b.x - cos * hw - sin * hd, b.z + sin * hw - cos * hd]
      ];
      let overlaps = false;
      for (const [px, pz] of pts) {
        const gx = Math.floor(px / cell);
        const gz = Math.floor(pz / cell);
        for (let ox = -1; ox <= 1 && !overlaps; ox++) {
          for (let oz = -1; oz <= 1 && !overlaps; oz++) {
            const list = roadGrid.get(`${gx + ox},${gz + oz}`);
            if (!list) continue;
            for (const r of list) {
              const minAllowedSq = Math.pow(r.widthM * 0.5, 2);
              if (pointToSegmentDistSq(px, pz, r.x1, r.z1, r.x2, r.z2) < minAllowedSq) {
                overlaps = true;
                break;
              }
            }
          }
        }
        if (overlaps) break;
      }
      if (overlaps) overlappingCount++;
    }

    expect(built.world.buildings.length).toBeGreaterThan(4500);
    expect(overlappingCount).toBe(0);
  });

  it('parses ?inspect=1, strips HUD to camera/top-down/poles controls only, locks clear day, and disables wear/passengers while keeping drive & pole physics', () => {
    expect(isInspectModeQueryEnabled('?inspect=1')).toBe(true);
    expect(isInspectModeQueryEnabled('?debug=1')).toBe(false);
    expect(isInspectModeQueryEnabled('')).toBe(false);

    const built = buildStaticCityData(staticCityRaw);
    const route7 = built.routes['7_forward']!;
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    const core = new SimulationCore(
      ziu9,
      simSettings,
      built.catenary,
      0,
      built.stops,
      route7,
      {
        x: built.startPose.x,
        z: built.startPose.z,
        yawRad: built.startPose.yawRad,
        polesStowed: false,
        initialDoorsOpen: false
      }
    );
    core.setInspectMode(true);
    renderer.getEnvironmentSystem().setLockedClearDay(true);

    const dom = makeMinimalDom();
    let camClicks = 0;
    let topDownClicks = 0;
    let polesClicks = 0;
    const hud = new DebugHud(
      {
        onCycleCamera: () => {
          camClicks++;
          renderer.cycleCameraMode();
        },
        onTopDownCamera: () => {
          topDownClicks++;
          renderer.setCameraMode('top-down');
        },
        onToggleDoors: () => {},
        onReattachPoles: () => {
          polesClicks++;
        },
        onResetVehicle: () => {}
      },
      { inspectMode: true }
    );

    try {
      // Верхняя панель скрыта, панель инспектора содержит ровно 3 кнопки (Камера, Вид сверху, Штанги)
      const topRow = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudTopRow === 'true'
      );
      expect((topRow?.style as Record<string, string>).display).toBe('none');

      const inspectBar = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'inspect-bar'
      );
      expect(inspectBar).toBeTruthy();
      expect((inspectBar!.children as Array<unknown>).length).toBe(3);

      const camBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'inspect-camera'
      )!;
      const topBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'inspect-top-down'
      )!;
      const polesBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'inspect-poles'
      )!;

      (camBtn.dispatchEvent as (e: unknown) => void)({ type: 'click', stopPropagation: () => {} });
      (topBtn.dispatchEvent as (e: unknown) => void)({ type: 'click', stopPropagation: () => {} });
      (polesBtn.dispatchEvent as (e: unknown) => void)({ type: 'click', stopPropagation: () => {} });
      expect(camClicks).toBe(1);
      expect(topDownClicks).toBe(1);
      expect(polesClicks).toBe(1);

      // Предупреждения и баннеры схода отключены в режиме Инспектор
      hud.notifyAlert('Штраф!', 3000);
      hud.notifyDewired('left', 'excessive_lateral_angle');
      const visibleBanners = dom.created.filter(
        (e) =>
          (e.className as string) === 'hud-glass-panel' &&
          (e.style as Record<string, string>).display === 'block'
      );
      expect(visibleBanners.length).toBe(0);

      // Ясный день заблокирован в EnvironmentSystem
      const env = renderer.getEnvironmentSystem();
      env.update(60, renderer.getCamera().position);
      expect(env.getTimeOfDay01()).toBe(0.5);
      expect(env.getRainIntensity()).toBe(0);
      expect(env.isNight()).toBe(false);

      // Едем вперёд с тягой: физика движения и штанги работают, а износ и пассажиры остаются нулевыми
      let snap = core.step({ ...IDLE_CMD, throttle: 1 }).curr;
      for (let i = 0; i < 120; i++) {
        snap = core.step({ ...IDLE_CMD, throttle: 1 }).curr;
      }
      expect(snap.vehicle.forwardSpeedMps).toBeGreaterThan(1.5);
      expect(snap.poles[0]!.contactState).toBe('on_wire');
      expect(snap.poles[1]!.contactState).toBe('on_wire');
      expect(snap.stopState.passengersOnBoard).toBe(0);
      expect(snap.stopState.ratingScore).toBe(100);

      const wear = core.getWearSystem().getSnapshot();
      expect(wear.bearingsWearPct).toBe(0);
      expect(wear.brakePadsWearPct).toBe(0);
      expect(wear.poleInsertsWearPct).toBe(0);
    } finally {
      hud.dispose();
      core.dispose();
      renderer.dispose();
      dom.restore();
    }
  });

  it('covers every vehicle_paths point with the physics ground (no fall-through on any route)', () => {
    let maxAbsX = 0;
    let maxAbsZ = 0;
    let pointCount = 0;
    for (const vp of Object.values(staticCityRaw.vehicle_paths ?? {})) {
      for (const block of vp.blocks) {
        for (const [x, z] of block) {
          maxAbsX = Math.max(maxAbsX, Math.abs(x));
          maxAbsZ = Math.max(maxAbsZ, Math.abs(z));
          pointCount++;
        }
      }
    }
    expect(pointCount).toBeGreaterThan(1000);
    expect(maxAbsX).toBeLessThan(RAPIER_GROUND_HALF_EXTENT_M);
    expect(maxAbsZ).toBeLessThan(RAPIER_GROUND_HALF_EXTENT_M);
    // Старый пол ±5000 м не покрывал ~40% маршрутов — именно троллейбус
    // проваливался сквозь текстуры дороги за краем коллайдера.
    expect(Math.max(maxAbsX, maxAbsZ)).toBeGreaterThan(5000);
  });

  it('ground plane is large enough that roads never float over the void in fog range', () => {
    const disposer = new RenderDisposer();
    try {
      const group = createGroundMesh(0, disposer, false);
      const plane = group.getObjectByName('ground-plane');
      expect(plane).toBeInstanceOf(THREE.Mesh);
      const width = ((plane as THREE.Mesh).geometry as THREE.PlaneGeometry).parameters.width;
      // Камера top-down: far = 2400 м; плоскость ±3200 м от origin (origin в пределах 400 м
      // от троллейбуса) надёжно перекрывает всю видимую зону.
      expect(width).toBeGreaterThanOrEqual(5000);
      const material = (plane as THREE.Mesh).material as THREE.MeshStandardMaterial;
      if (material.map) {
        // 1 тайл текстуры = 10 м независимо от размера плоскости.
        expect(material.map.repeat.x).toBeCloseTo(width / 10, 6);
      }
    } finally {
      disposer.disposeAll();
    }
  });
});
