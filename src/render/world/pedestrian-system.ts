import * as THREE from 'three';
import type { RenderDisposer } from '../memory/disposer';

/**
 * Оживление города (Блок4): пешеходы на тротуарах новой карты.
 *
 * Пути — LineString слоя sidewalks из тайлов (bootstrap передаёт их через
 * TrolleybusRenderer.setTileSidewalkPaths; «sidewalk_buffer» под дорогой
 * не используется). Пешеходы ходят туда-обратно по своему тротуару,
 * респавнятся вокруг игрока (60–220 м) и исчезают вдали — на кадре всегда
 * лишь ближайшие, поэтому достаточно MAX_PEDESTRIANS слотов.
 *
 * Рендер — два InstancedMesh (туловище-капсула + голова-сфера): 2 draw calls.
 */
export interface SidewalkPathInput {
  readonly id: string;
  readonly points: readonly (readonly [number, number])[];
}

export const MAX_PEDESTRIANS = 96;
const SPAWN_MIN_M = 20;
const SPAWN_MAX_M = 220;
const DESPAWN_M = 260;
const MAX_PATHS = 6000;

const JACKET_COLORS = [
  0x2563eb, 0xdc2626, 0x059669, 0xd97706, 0x7c3aed, 0x0891b2, 0x475569, 0xdb2777,
  0x1f2937, 0x9ca3af, 0x65a30d, 0xb91c1c
];

interface Walker {
  path: number;
  seg: number;
  /** 0..1 вдоль сегмента. */
  t: number;
  dir: 1 | -1;
  speed: number;
  phase: number;
  heightScale: number;
  needsSpawn: boolean;
}

/** Детерминированный ГПСЧ — толпа одинаков при каждом запуске. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class PedestrianSystem {
  public readonly group = new THREE.Group();
  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly headMesh: THREE.InstancedMesh;
  private readonly walkers: Walker[] = [];
  private readonly paths: Array<{ id: string; pts: Array<[number, number]>; segLen: number[] }> = [];
  private readonly pathIds = new Set<string>();
  private readonly rnd = mulberry32(0x9ed3571);
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  public constructor(disposer: RenderDisposer) {
    this.group.name = 'pedestrians-group';
    this.group.visible = false;

    const bodyGeo = disposer.track(new THREE.CapsuleGeometry(0.18, 0.72, 4, 8));
    const headGeo = disposer.track(new THREE.SphereGeometry(0.15, 8, 6));
    const bodyMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.05 })
    );
    const headMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0xf1c29b, roughness: 0.65, metalness: 0.02 })
    );
    this.bodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, MAX_PEDESTRIANS);
    this.bodyMesh.name = 'pedestrians-bodies';
    this.bodyMesh.count = 0;
    this.bodyMesh.frustumCulled = false;
    this.headMesh = new THREE.InstancedMesh(headGeo, headMat, MAX_PEDESTRIANS);
    this.headMesh.name = 'pedestrians-heads';
    this.headMesh.count = 0;
    this.headMesh.frustumCulled = false;
    this.group.add(this.bodyMesh, this.headMesh);

    // Цвета курток — один раз на все слоты (instanceColor создаётся здесь).
    for (let i = 0; i < MAX_PEDESTRIANS; i++) {
      this.tmpColor.setHex(JACKET_COLORS[i % JACKET_COLORS.length]!);
      this.bodyMesh.setColorAt(i, this.tmpColor);
    }
    if (this.bodyMesh.instanceColor) this.bodyMesh.instanceColor.needsUpdate = true;

    for (let i = 0; i < MAX_PEDESTRIANS; i++) {
      this.walkers.push({
        path: -1,
        seg: 0,
        t: 0,
        dir: 1,
        speed: 1.2,
        phase: this.rnd() * Math.PI * 2,
        heightScale: 0.92 + this.rnd() * 0.12,
        needsSpawn: true
      });
    }
  }

  public getPathCount(): number {
    return this.paths.length;
  }

  /** Добавляет тротуары из тайла (повторные тайлы игнорируются по id). */
  public addSidewalkPaths(entries: readonly SidewalkPathInput[]): void {
    for (const e of entries) {
      if (this.pathIds.has(e.id) || e.points.length < 2) continue;
      const pts: Array<[number, number]> = [];
      for (const p of e.points) {
        const x = p[0];
        const z = p[1];
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        const last = pts[pts.length - 1];
        if (last && Math.hypot(last[0] - x, last[1] - z) < 0.5) continue;
        pts.push([x, z]);
      }
      if (pts.length < 2) continue;
      const segLen: number[] = [];
      for (let i = 0; i + 1 < pts.length; i++) {
        segLen.push(Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]));
      }
      this.pathIds.add(e.id);
      this.paths.push({ id: e.id, pts, segLen });
      if (this.paths.length > MAX_PATHS) {
        const removed = this.paths.shift();
        if (removed) this.pathIds.delete(removed.id);
      }
    }
  }

  private trySpawn(w: Walker, fx: number, fz: number): boolean {
    if (this.paths.length === 0) return false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const pi = Math.floor(this.rnd() * this.paths.length);
      const path = this.paths[pi]!;
      const seg = Math.floor(this.rnd() * path.segLen.length);
      const a = path.pts[seg]!;
      const b = path.pts[seg + 1]!;
      const t = this.rnd();
      const x = a[0] + (b[0] - a[0]) * t;
      const z = a[1] + (b[1] - a[1]) * t;
      const d = Math.hypot(x - fx, z - fz);
      if (d < SPAWN_MIN_M || d > SPAWN_MAX_M) continue;
      w.path = pi;
      w.seg = seg;
      w.t = t;
      w.dir = this.rnd() > 0.5 ? 1 : -1;
      w.speed = 1.1 + this.rnd() * 0.6;
      w.needsSpawn = false;
      return true;
    }
    return false;
  }

  /** Шаг симуляции + синхронизация InstancedMesh. */
  public update(dtSec: number, focusX: number, focusZ: number): void {
    const dt = Math.max(0, Math.min(0.1, dtSec));
    let count = 0;
    for (let i = 0; i < this.walkers.length; i++) {
      const w = this.walkers[i]!;
      if (w.needsSpawn && !this.trySpawn(w, focusX, focusZ)) continue;
      const path = this.paths[w.path]!;
      const segCount = path.segLen.length;
      // Позиция до шага — для проверки дистанции.
      const a = path.pts[w.seg]!;
      const b = path.pts[w.seg + 1]!;
      let x = a[0] + (b[0] - a[0]) * w.t;
      let z = a[1] + (b[1] - a[1]) * w.t;
      if (Math.hypot(x - focusX, z - focusZ) > DESPAWN_M) {
        w.needsSpawn = true;
        continue;
      }

      // Движение по сегменту; на концах тротуара — разворот.
      const segLen = Math.max(0.01, path.segLen[w.seg]!);
      let t = w.t + (w.dir * w.speed * dt) / segLen;
      let seg = w.seg;
      if (t >= 1) {
        if (w.seg + 1 < segCount) {
          seg = w.seg + 1;
          t = 0;
        } else {
          w.dir = -1;
          t = 1;
        }
      } else if (t <= 0) {
        if (w.seg > 0) {
          seg = w.seg - 1;
          t = 1;
        } else {
          w.dir = 1;
          t = 0;
        }
      }
      w.seg = seg;
      w.t = t;
      const a2 = path.pts[w.seg]!;
      const b2 = path.pts[w.seg + 1]!;
      x = a2[0] + (b2[0] - a2[0]) * t;
      z = a2[1] + (b2[1] - a2[1]) * t;
      const yaw = Math.atan2((b2[0] - a2[0]) * w.dir, (b2[1] - a2[1]) * w.dir);
      w.phase += dt * 7.5;

      const bob = Math.abs(Math.sin(w.phase)) * 0.035;
      const scale = w.heightScale;
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(scale, scale, scale);
      this.dummy.position.set(x, 0.16 + 0.68 * scale + bob, z);
      this.dummy.updateMatrix();
      this.bodyMesh.setMatrixAt(count, this.dummy.matrix);
      this.dummy.position.set(x, 0.16 + 1.42 * scale + bob, z);
      this.dummy.updateMatrix();
      this.headMesh.setMatrixAt(count, this.dummy.matrix);
      count++;
    }
    this.bodyMesh.count = count;
    this.headMesh.count = count;
    this.group.visible = count > 0;
    if (count > 0) {
      this.bodyMesh.instanceMatrix.needsUpdate = true;
      this.headMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.group.removeFromParent();
  }
}
