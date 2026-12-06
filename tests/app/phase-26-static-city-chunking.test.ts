import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DebugHud } from '../../src/app/hud/debug-hud';
import {
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '../../src/config';
import {
  buildStaticCityData,
  pointToSegmentDistSq,
  SimulationCore,
  STATIC_CITY_CHUNK_SIZE_M
} from '../../src/core';
import { TrolleybusRenderer } from '../../src/render';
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

describe('Phase 26: Static City 1:1, Chunking 200x200m, Origin Shifting & Top-Down Debug', () => {
  it('parses static-city.json at 1:1 scale, builds bidirectional roads/wires + switches, and places buildings strictly clear of asphalt', () => {
    const built = buildStaticCityData(staticCityRaw);

    // Масштаб 1:1 (~17 км по X, ~19 км по Z)
    expect(built.world.bounds.maxX).toBeGreaterThan(12000);
    expect(built.world.bounds.minZ).toBeLessThan(-8000);
    expect(built.world.chunkSizeM).toBe(200);

    // Остановки (stop + terminal), 4 маршрута (8 направлений), депо №2
    expect(built.stops.stops.length).toBe(208);
    expect(Object.keys(built.routes)).toEqual([
      '7_forward',
      '7_reverse',
      '12_forward',
      '12_reverse',
      '14_forward',
      '14_reverse',
      '17_forward',
      '17_reverse'
    ]);
    expect(built.world.depots.length).toBe(1);

    // Двусторонние провода и стрелки на развилках vehicle_paths
    expect(built.world.wires.some((w) => w.direction === 'forward')).toBe(true);
    expect(built.world.wires.some((w) => w.direction === 'reverse')).toBe(true);
    expect(built.catenary.switches.length).toBeGreaterThan(0);

    // Строгая проверка по всей карте: НИ ОДНО здание (центр и 4 угла) не налезает на дорожный коридор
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
              const dSq = pointToSegmentDistSq(px, pz, r.x1, r.z1, r.x2, r.z2);
              if (dSq < minAllowedSq) {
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
    expect(built.world.buildings.length).toBeGreaterThan(1000);
    expect(overlappingCount).toBe(0);
  });

  it('streams 200x200m chunks, disposes old chunks on travel, shifts world origin to eliminate jitter, and toggles Top-Down in ?debug=1', () => {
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
        polesStowed: true,
        initialDoorsOpen: false
      }
    );

    const dom = makeMinimalDom();
    const hud = new DebugHud(
      {
        onCycleCamera: () => renderer.cycleCameraMode(),
        onTopDownCamera: () =>
          renderer.setCameraMode(renderer.getCameraMode() === 'top-down' ? 'chase' : 'top-down'),
        onToggleDoors: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {}
      },
      { debugHudEnabled: true }
    );

    try {
      renderer.initStaticCity(built.world, 2, built.startPose.x, built.startPose.z);
      const streamer = renderer.getChunkStreamer()!;
      const originShift = renderer.getOriginShiftManager();

      // В радиусе 2 секторов одновременно ровно (2*2 + 1)^2 = 25 чанков
      expect(streamer.getChunkSizeM()).toBe(STATIC_CITY_CHUNK_SIZE_M);
      expect(streamer.getActiveChunkCount()).toBe(25);
      expect(streamer.getTotalDisposedCount()).toBe(0);

      // Поднимаем штанги у депо №2 — они должны встать на провод с 600V тягой
      const reattachSteps = Math.ceil(ziu9.poles.reattachDurationSec * simSettings.fixedHz) + 5;
      let snap = core.step({ ...IDLE_CMD, handbrake: true, reattachPoles: true }).curr;
      for (let i = 0; i < reattachSteps; i++) {
        snap = core.step({ ...IDLE_CMD, handbrake: true }).curr;
      }
      expect(snap.poles[0]!.contactState).toBe('on_wire');
      expect(snap.poles[1]!.contactState).toBe('on_wire');
      expect(snap.vehicle.hasTractionPower).toBe(true);

      // Проверяем Origin Shifting на старте (~3000, -3874): сцена сдвинута к локальному нулю!
      const pair0 = core.getSnapshots();
      renderer.update(pair0.prev, pair0.curr, 1);
      const localAtStart = renderer.getScene().getObjectByName('trolleybus-visual-root')!;
      expect(localAtStart).toBeInstanceOf(THREE.Group);
      expect(Math.abs(originShift.getOriginX() - built.startPose.x)).toBeLessThanOrEqual(200);
      expect(Math.abs(originShift.getOriginZ() - built.startPose.z)).toBeLessThanOrEqual(200);

      // Проверяем LOD: ближний чанк использует LOD0, дальний (на краю радиуса 2) — LOD1
      const startCx = Math.floor(built.startPose.x / 200);
      const startCz = Math.floor(built.startPose.z / 200);
      expect(streamer.isLod0Active(startCx, startCz)).toBe(true);
      expect(streamer.isLod1Active(startCx + 2, startCz + 2)).toBe(true);

      // Имитируем дальнюю поездку на ЧКПЗ (x = 11600, z = 7600) — старые чанки должны выгрузиться через dispose()!
      const farSnap = {
        ...pair0.curr,
        vehicle: {
          ...pair0.curr.vehicle,
          position: { x: 11600, y: 0, z: 7600 }
        }
      };
      renderer.update(farSnap, farSnap, 1);

      expect(streamer.getActiveChunkCount()).toBe(25);
      expect(streamer.getTotalDisposedCount()).toBe(25);
      expect(Math.abs(originShift.getOriginX() - 11600)).toBeLessThanOrEqual(200);
      expect(Math.abs(originShift.getOriginZ() - 7600)).toBeLessThanOrEqual(200);
      expect(streamer.getActiveChunkKeys()).toContain(`${Math.floor(11600 / 200)},${Math.floor(7600 / 200)}`);

      // Кнопка «Вид сверху» в ?debug=1
      const topDownBtn = dom.created.find(
        (e) => (e.dataset as Record<string, string>).hudControl === 'top-down'
      );
      expect(topDownBtn?.textContent).toBe('Вид сверху');
      (topDownBtn!.dispatchEvent as (e: unknown) => void)({
        type: 'click',
        stopPropagation: () => {}
      });
      expect(renderer.getCameraMode()).toBe('top-down');
      renderer.update(farSnap, farSnap, 1);
      expect(renderer.getCamera().far).toBeGreaterThan(1000);
    } finally {
      hud.dispose();
      core.dispose();
      renderer.dispose();
      dom.restore();
    }
  });
});
