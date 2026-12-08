import type { TrafficVehicleView } from '@shared/index';

/**
 * Оживление города (Блок4): автомобильный трафик новой карты.
 *
 * Источник движения — road_corridors из core.json (отрезки осей дорог с
 * шириной полосы и признаком одностороннего). Машин «нет» в данных — их
 * ведёт эта система: правостороннее движение, полосы общего пользования
 * (крайняя правая полоса на односторонних дорогах — транзитная, её занимает
 * троллейбус: замер по vehicle_paths даёт боковое смещение +3.5 м от оси),
 * выбор следующего коридора на перекрёстках с предпочтением прямого
 * направления, дистанция до впереди идущей машины, респавн вокруг игрока.
 *
 * Рендер — общий TrafficVehicleRenderer (InstancedMesh, 2 draw calls).
 * Симуляция детерминирована (mulberry32), координаты — мировые; origin-shift
 * делает группа рендера.
 */
export interface TrafficCorridorInput {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  /** Ширина полосы, м (по умолчанию 3.5). */
  readonly laneWidthM?: number;
  /** false — односторонняя (движение только x1,z1 → x2,z2). */
  readonly twoWay: boolean;
}

interface Lane {
  readonly corridor: number;
  /** Направление: +1 по отрезку, −1 против. */
  readonly dir: 1 | -1;
  /** Точка старта (мировые координаты). */
  readonly sx: number;
  readonly sz: number;
  /** Единичный вектор движения. */
  readonly dx: number;
  readonly dz: number;
  /** Боковое смещение от оси (вправо по ходу), м. */
  readonly offset: number;
  /** Точка конца (для поиска продолжения). */
  readonly ex: number;
  readonly ez: number;
  /** Длина, м. */
  readonly length: number;
  /** Обратная полоса того же коридора (для разворота в тупике), −1 если нет. */
  reverseLane: number;
}

/** Изменяемый снимок (TrafficVehicleView — readonly-поля, структура та же). */
interface MutableTrafficView {
  x: number;
  z: number;
  yawRad: number;
  colorIndex: number;
}

interface Car {
  lane: number;
  /** Пройдено от старта полосы, м. */
  s: number;
  speed: number;
  targetSpeed: number;
  colorIndex: number;
  readonly length: number;
  needsSpawn: boolean;
}

export const NEW_MAP_TRAFFIC_MAX_CARS = 48;
const SPAWN_MIN_M = 60;
const SPAWN_MAX_M = 380;
const DESPAWN_M = 460;
const CAR_ACCEL = 3.5;
const CAR_BRAKE = 7;
const GAP_MIN_M = 4.5;
const GAP_FREE_M = 14;
const GRID_CELL_M = 6;

/** Детерминированный ГПСЧ — трафик одинаков при каждом запуске. */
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

export class NewMapTrafficSystem {
  private readonly lanes: Lane[] = [];
  private readonly cars: Car[] = [];
  /** Пул объектов снимка (фиксированная длина) и выдача первых count. */
  private readonly pool: MutableTrafficView[] = [];
  private readonly out: TrafficVehicleView[] = [];
  private readonly rnd = mulberry32(0x7eaff1c);
  /** Сетка стартовых точек полос (ячейка 6 м) — продолжение на перекрёстке. */
  private readonly startGrid = new Map<string, number[]>();
  private active = false;
  private corridorCount = 0;

  public constructor() {
    for (let i = 0; i < NEW_MAP_TRAFFIC_MAX_CARS; i++) {
      this.cars.push({
        lane: -1,
        s: 0,
        speed: 0,
        targetSpeed: 10,
        colorIndex: i,
        length: 4.2 + (i % 3) * 0.25,
        needsSpawn: true
      });
      this.pool.push({ x: 0, z: 0, yawRad: 0, colorIndex: i });
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public getLaneCount(): number {
    return this.lanes.length;
  }

  public getCorridorCount(): number {
    return this.corridorCount;
  }

  public setCorridors(corridors: readonly TrafficCorridorInput[]): void {
    this.lanes.length = 0;
    this.startGrid.clear();
    this.corridorCount = corridors.length;
    for (let ci = 0; ci < corridors.length; ci++) {
      const c = corridors[ci]!;
      const len = Math.hypot(c.x2 - c.x1, c.z2 - c.z1);
      if (!(len > 2) || !Number.isFinite(len)) continue;
      const w = c.laneWidthM && c.laneWidthM > 2 ? c.laneWidthM : 3.5;
      const ux = (c.x2 - c.x1) / len;
      const uz = (c.z2 - c.z1) / len;
      // Полосы общего пользования: двусторонняя дорога — две правые полосы
      // своего направления; односторонняя (3 полосы) — центральная и левая,
      // правая занята транзитом (троллейбус).
      const offsets = c.twoWay ? [0.5 * w, 1.5 * w] : [-w, 0];
      const dirs: Array<1 | -1> = c.twoWay ? [1, -1] : [1];
      const firstFwd = this.lanes.length;
      for (const dir of dirs) {
        const dx = dir === 1 ? ux : -ux;
        const dz = dir === 1 ? uz : -uz;
        for (const off of offsets) {
          this.lanes.push({
            corridor: ci,
            dir,
            sx: dir === 1 ? c.x1 : c.x2,
            sz: dir === 1 ? c.z1 : c.z2,
            dx,
            dz,
            offset: off,
            ex: dir === 1 ? c.x2 : c.x1,
            ez: dir === 1 ? c.z2 : c.z1,
            length: len,
            reverseLane: -1
          });
        }
      }
      if (c.twoWay) {
        // fwd[i] ↔ rev[i] — одна и та же полоса, встречное направление.
        for (let k = 0; k < offsets.length; k++) {
          this.lanes[firstFwd + k]!.reverseLane = firstFwd + offsets.length + k;
          this.lanes[firstFwd + offsets.length + k]!.reverseLane = firstFwd + k;
        }
      }
    }
    for (let i = 0; i < this.lanes.length; i++) {
      const l = this.lanes[i]!;
      const key = this.gridKey(l.sx, l.sz);
      const arr = this.startGrid.get(key);
      if (arr) arr.push(i);
      else this.startGrid.set(key, [i]);
    }
    this.active = this.lanes.length > 0;
    for (const car of this.cars) car.needsSpawn = true;
  }

  private gridKey(x: number, z: number): string {
    return `${Math.round(x / GRID_CELL_M)},${Math.round(z / GRID_CELL_M)}`;
  }

  /** Полосы, начинающиеся в радиусе ~7 м от точки. */
  private lanesStartingNear(x: number, z: number): number[] {
    const out: number[] = [];
    const gx = Math.round(x / GRID_CELL_M);
    const gz = Math.round(z / GRID_CELL_M);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = this.startGrid.get(`${gx + dx},${gz + dz}`);
        if (!arr) continue;
        for (const li of arr) {
          const l = this.lanes[li]!;
          if (Math.hypot(l.sx - x, l.sz - z) <= 7) out.push(li);
        }
      }
    }
    return out;
  }

  /** Позиция машины на полосе (вправо по ходу: n = (−dz, dx)). */
  private static positionOf(l: Lane, s: number): { x: number; z: number } {
    return {
      x: l.sx + l.dx * s - l.dz * l.offset,
      z: l.sz + l.dz * s + l.dx * l.offset
    };
  }

  private trySpawn(car: Car, fx: number, fz: number): boolean {
    if (this.lanes.length === 0) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const li = Math.floor(this.rnd() * this.lanes.length);
      const l = this.lanes[li]!;
      const mid = NewMapTrafficSystem.positionOf(l, l.length * 0.5);
      const d = Math.hypot(mid.x - fx, mid.z - fz);
      if (d < SPAWN_MIN_M || d > SPAWN_MAX_M) continue;
      const s = this.rnd() * Math.max(1, l.length - 10);
      // Не ставить поверх уже едущей машины в этой полосе.
      let blocked = false;
      for (const other of this.cars) {
        if (other === car || other.needsSpawn || other.lane !== li) continue;
        if (Math.abs(other.s - s) < 18) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      car.lane = li;
      car.s = s;
      car.speed = 6 + this.rnd() * 4;
      car.targetSpeed = 9 + this.rnd() * 5;
      car.colorIndex = Math.floor(this.rnd() * 6);
      car.needsSpawn = false;
      return true;
    }
    return false;
  }

  /**
   * Шаг симуляции. Возвращает снимок машин для InstancedMesh-рендера
   * (тот же массив каждый кадр — без аллокаций).
   */
  public update(dtSec: number, focusX: number, focusZ: number): readonly TrafficVehicleView[] {
    if (!this.active) {
      this.out.length = 0;
      return this.out;
    }
    const dt = Math.max(0, Math.min(0.1, dtSec));
    let count = 0;
    for (const car of this.cars) {
      if (car.needsSpawn && !this.trySpawn(car, focusX, focusZ)) continue;
      let lane = this.lanes[car.lane]!;
      const p0 = NewMapTrafficSystem.positionOf(lane, car.s);
      if (Math.hypot(p0.x - focusX, p0.z - focusZ) > DESPAWN_M) {
        car.needsSpawn = true;
        continue;
      }

      // Дистанция до впереди идущей машины в той же полосе.
      let desired = car.targetSpeed;
      for (const other of this.cars) {
        if (other === car || other.needsSpawn || other.lane !== car.lane) continue;
        const gap = other.s - car.s - car.length;
        if (gap <= 0 || gap > GAP_FREE_M) continue;
        const scaled = (other.speed * (gap - GAP_MIN_M)) / (GAP_FREE_M - GAP_MIN_M);
        desired = Math.min(desired, gap < GAP_MIN_M ? 0 : scaled);
      }
      const rate = desired < car.speed ? CAR_BRAKE : CAR_ACCEL;
      if (car.speed < desired) car.speed = Math.min(desired, car.speed + rate * dt);
      else car.speed = Math.max(desired, car.speed - rate * dt);

      car.s += car.speed * dt;
      if (car.s >= lane.length) {
        this.pickNextLane(car);
        lane = this.lanes[car.lane]!;
      }
      const p = NewMapTrafficSystem.positionOf(lane, car.s);
      const v = this.pool[count]!;
      v.x = p.x;
      v.z = p.z;
      v.yawRad = Math.atan2(lane.dx, lane.dz);
      v.colorIndex = car.colorIndex;
      this.out[count] = v;
      count++;
    }
    this.out.length = count;
    return this.out;
  }

  /** Перекрёсток: продолжение по ближайшим полосам, предпочтение прямому. */
  private pickNextLane(car: Car): void {
    const lane = this.lanes[car.lane]!;
    const overshot = car.s - lane.length;
    const near = this.lanesStartingNear(lane.ex, lane.ez);
    const candidates = near.filter((li) => {
      if (li === car.lane) return false;
      const c = this.lanes[li]!;
      // Не разворачиваться на 180°, если есть иные варианты.
      return !(c.corridor === lane.corridor && c.dir !== lane.dir);
    });
    let next: number;
    if (candidates.length === 0) {
      // Тупик: разворот на встречную полосу (она начинается в этой же точке)
      // либо повтор той же полосы.
      next = lane.reverseLane >= 0 ? lane.reverseLane : car.lane;
      car.s = 0;
    } else {
      let total = 0;
      const weights: number[] = [];
      for (const li of candidates) {
        const c = this.lanes[li]!;
        const dot = c.dx * lane.dx + c.dz * lane.dz;
        const w = 1 + Math.max(0, dot) * 4;
        weights.push(w);
        total += w;
      }
      let r = this.rnd() * total;
      next = candidates[0]!;
      for (let i = 0; i < candidates.length; i++) {
        r -= weights[i]!;
        if (r <= 0) {
          next = candidates[i]!;
          break;
        }
      }
      car.s = Math.max(0, overshot);
    }
    car.lane = next;
    if (car.s >= this.lanes[next]!.length) car.s = 0;
  }
}
