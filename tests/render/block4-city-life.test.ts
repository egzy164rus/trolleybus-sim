/**
 * Блок4 (оживление города): трафик по коридорам core и пешеходы на тротуарах.
 * Чистая логика в Node: THREE строит InstancedMesh без WebGL.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { NewMapTrafficSystem } from '../../src/render/world/newmap-traffic';
import { PedestrianSystem } from '../../src/render/world/pedestrian-system';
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
