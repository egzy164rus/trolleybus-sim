/**
 * Блок4 (оживление города): трафик по коридорам core и пешеходы на тротуарах.
 * Чистая логика в Node: THREE строит InstancedMesh без WebGL.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { NewMapTrafficSystem } from '../../src/render/world/newmap-traffic';
import { PedestrianSystem } from '../../src/render/world/pedestrian-system';
import { buildSafeSidewalkPaths } from '../../src/render/world/sidewalk-path-collector';
import { RenderDisposer } from '../../src/render/memory/disposer';

/** Прямая улица из двух отрезков по оси X (односторонняя, 3 полосы). */
const straightOneWay = [
  { x1: 0, z1: 0, x2: 100, z2: 0, laneWidthM: 3.5, twoWay: false },
  { x1: 100, z1: 0, x2: 200, z2: 0, laneWidthM: 3.5, twoWay: false }
];

/** Расстояние от точки до горизонтальной улицы (по Z). */
function lateral(x: number, z: number): number {
  return Math.abs(z);
}

/** Проверка пересечения видимых кузовов (модель легковушки 4.3 × 1.82 м). */
function carBodiesOverlap(
  a: { x: number; z: number; yawRad: number },
  b: { x: number; z: number; yawRad: number }
): boolean {
  const aFx = Math.sin(a.yawRad);
  const aFz = Math.cos(a.yawRad);
  const aRx = Math.cos(a.yawRad);
  const aRz = -Math.sin(a.yawRad);
  const bFx = Math.sin(b.yawRad);
  const bFz = Math.cos(b.yawRad);
  const bRx = Math.cos(b.yawRad);
  const bRz = -Math.sin(b.yawRad);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let distance = Math.abs(dx * aFx + dz * aFz);
  let radiusA = 2.15 + 0.91 * Math.abs(aRx * aFx + aRz * aFz);
  let radiusB =
    2.15 * Math.abs(bFx * aFx + bFz * aFz) +
    0.91 * Math.abs(bRx * aFx + bRz * aFz);
  if (distance >= radiusA + radiusB) return false;

  distance = Math.abs(dx * aRx + dz * aRz);
  radiusA = 0.91;
  radiusB =
    2.15 * Math.abs(bFx * aRx + bFz * aRz) +
    0.91 * Math.abs(bRx * aRx + bRz * aRz);
  if (distance >= radiusA + radiusB) return false;

  distance = Math.abs(dx * bFx + dz * bFz);
  radiusA =
    2.15 * Math.abs(aFx * bFx + aFz * bFz) +
    0.91 * Math.abs(aRx * bFx + aRz * bFz);
  radiusB = 2.15;
  if (distance >= radiusA + radiusB) return false;

  distance = Math.abs(dx * bRx + dz * bRz);
  radiusA =
    2.15 * Math.abs(aFx * bRx + aFz * bRz) +
    0.91 * Math.abs(aRx * bRx + aRz * bRz);
  radiusB = 0.91;
  return distance < radiusA + radiusB;
}

describe('Блок4: NewMapTrafficSystem', () => {
  it('односторонний коридор: 2 общие полосы, транзитная (правая) не занята', () => {
    const t = new NewMapTrafficSystem();
    t.setCorridors(straightOneWay);
    expect(t.isActive()).toBe(true);
    expect(t.getCorridorCount()).toBe(2);
    expect(t.getLaneCount()).toBe(4); // 2 коридора × (центральная + левая)
  });

  it('двусторонний коридор: 4 полосы с обратными парами', () => {
    const t = new NewMapTrafficSystem();
    t.setCorridors([{ x1: 0, z1: 0, x2: 100, z2: 0, twoWay: true }]);
    expect(t.getLaneCount()).toBe(4);
    // Движение вперёд: смещение вправо (+Z); назад — тоже вправо своего хода (−Z).
    const views = t.update(0.016, 50, 100); // фокус в 100 м от улицы
    expect(views.length).toBeGreaterThan(0);
    for (const v of views) {
      const lat = lateral(v.x, v.z);
      expect([1.75, 5.25]).toContain(lat);
      expect(Number.isFinite(v.yawRad)).toBe(true);
    }
  });

  it('машины едут, не покидают улицу и не «взрываются» за 3000 шагов', () => {
    const t = new NewMapTrafficSystem();
    t.setCorridors(straightOneWay);
    let maxAbsZ = 0;
    let seen = 0;
    for (let i = 0; i < 3000; i++) {
      const views = t.update(0.05, 100 + (i % 50), 0);
      seen = Math.max(seen, views.length);
      for (const v of views) {
        expect(Number.isFinite(v.x) && Number.isFinite(v.z)).toBe(true);
        // Боковое смещение: −3.5 (левая) или 0 (центр); |z| ≤ 3.5 + допуск.
        maxAbsZ = Math.max(maxAbsZ, Math.abs(v.z));
        // Машины остаются в пределах улицы ±60 м (респавн вокруг фокуса).
        expect(v.x).toBeGreaterThan(-70);
        expect(v.x).toBeLessThan(270);
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(maxAbsZ).toBeLessThanOrEqual(4.5);
  });

  it('без коридоров система неактивна и возвращает пустой снимок', () => {
    const t = new NewMapTrafficSystem();
    expect(t.isActive()).toBe(false);
    expect(t.update(0.016, 0, 0).length).toBe(0);
  });

  it('машины не накладываются на перекрёстках и при слиянии полос', () => {
    const t = new NewMapTrafficSystem();
    t.setCorridors([
      { x1: -200, z1: 0, x2: 0, z2: 0, laneWidthM: 3.5, twoWay: true },
      { x1: 0, z1: 0, x2: 200, z2: 0, laneWidthM: 3.5, twoWay: true },
      { x1: 0, z1: -200, x2: 0, z2: 0, laneWidthM: 3.5, twoWay: true },
      { x1: 0, z1: 0, x2: 0, z2: 200, laneWidthM: 3.5, twoWay: true }
    ]);
    let populatedFrames = 0;
    for (let frame = 0; frame < 3000; frame++) {
      const views = t.update(0.05, 0, 0);
      if (views.length > 0) populatedFrames++;
      for (let i = 0; i < views.length; i++) {
        for (let j = i + 1; j < views.length; j++) {
          if (carBodiesOverlap(views[i]!, views[j]!)) {
            throw new Error(`Наложение машин на шаге ${frame}: ${i} и ${j}`);
          }
        }
      }
    }
    expect(populatedFrames).toBeGreaterThan(1000);
  });

  it('машины держат дистанцию в одной полосе', () => {
    const t = new NewMapTrafficSystem();
    // Один длинный коридор — все машины в двух полосах, проверяем зазоры.
    t.setCorridors([{ x1: 0, z1: 0, x2: 400, z2: 0, twoWay: false }]);
    for (let i = 0; i < 600; i++) t.update(0.05, 200, 0);
    const views = t.update(0.05, 200, 0);
    const byLane = new Map<number, number[]>();
    for (const v of views) {
      const key = Math.round(v.z * 2) / 2;
      const arr = byLane.get(key) ?? [];
      arr.push(v.x);
      byLane.set(key, arr);
    }
    for (const xs of byLane.values()) {
      xs.sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i++) {
        // Одинаковый порядок машин в полосе сохраняется: зазор ≥ 3 м.
        expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('Блок4: SidewalkPathCollector', () => {
  it('пешеходы остаются на тротуаре и не пересекают проезжую часть', () => {
    const roads = [
      { id: 'main', highway: 'residential', widthM: 8, points: [[-40, 0], [40, 0]] as const },
      { id: 'cross', highway: 'residential', widthM: 8, points: [[0, -40], [0, 40]] as const },
      { id: 'foot-crossing', highway: 'footway', widthM: 2, points: [[-30, -20], [-30, 20]] as const }
    ];
    const paths = buildSafeSidewalkPaths(roads, [-50, -50, 50, 50]);
    const crossingFragments = paths.filter((path) => path.id.startsWith('foot-crossing:'));
    expect(crossingFragments.length).toBeGreaterThanOrEqual(2);

    const driveable = roads.filter((road) => road.highway !== 'footway');
    for (const path of paths) {
      for (let i = 1; i < path.points.length; i++) {
        const a = path.points[i - 1]!;
        const b = path.points[i]!;
        const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const samples = Math.max(1, Math.ceil(distance * 2));
        for (let sample = 0; sample <= samples; sample++) {
          const t = sample / samples;
          const x = a[0] + (b[0] - a[0]) * t;
          const z = a[1] + (b[1] - a[1]) * t;
          for (const road of driveable) {
            const [[x1, z1], [x2, z2]] = road.points;
            const dx = x2 - x1;
            const dz = z2 - z1;
            const lengthSquared = dx * dx + dz * dz;
            const projection = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / lengthSquared));
            const roadDistance = Math.hypot(x - (x1 + dx * projection), z - (z1 + dz * projection));
            expect(roadDistance).toBeGreaterThanOrEqual(road.widthM / 2 + 0.75 - 1e-6);
          }
        }
      }
    }
  });
});

describe('Блок4: PedestrianSystem', () => {
  it('тротуары добавляются без дублей, пешеходы появляются рядом с фокусом', () => {
    const d = new RenderDisposer();
    const p = new PedestrianSystem(d);
    p.addSidewalkPaths([
      { id: 's1', points: [[0, 10], [100, 10]] },
      { id: 's1', points: [[0, 10], [100, 10]] },
      { id: 'bad', points: [[0, 0]] }
    ]);
    expect(p.getPathCount()).toBe(1);

    p.update(0.016, 50, 0);
    const body = p.group.children[0] as THREE.InstancedMesh;
    const head = p.group.children[1] as THREE.InstancedMesh;
    expect(body.count).toBeGreaterThan(0);
    expect(head.count).toBe(body.count);
    expect(p.group.visible).toBe(true);

    const m = new THREE.Matrix4();
    for (let i = 0; i < body.count; i++) {
      body.getMatrixAt(i, m);
      const pos = new THREE.Vector3().setFromMatrixPosition(m);
      expect(Number.isFinite(pos.x) && Number.isFinite(pos.z)).toBe(true);
      // На тротуаре (z = 10) и в пределах 20–220 м от фокуса.
      expect(pos.z).toBeCloseTo(10, 5);
      const dist = Math.hypot(pos.x - 50, pos.z);
      expect(dist).toBeGreaterThanOrEqual(19.9);
      expect(dist).toBeLessThanOrEqual(221);
    }
    p.update(0.5, 5000, 5000); // фокус далеко — все исчезают
    expect(body.count).toBe(0);
    expect(p.group.visible).toBe(false);
    d.disposeAll();
  });
});
