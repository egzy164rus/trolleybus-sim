import type { TrafficVehicleView } from '@shared/index';

/**
 * Оживление города (Блок4): автомобильный трафик новой карты.
 *
 * Источник движения — road_corridors из core.json. Переходы между сегментами
 * собираются заранее, на перекрёстке машины получают общий резервируемый
 * конфликтный участок, а при спавне/движении проверяется пересечение кузовов.
 * Поэтому очередь не «схлопывается» в одной точке при слиянии полос и на
 * пересечении улиц. Симуляция остаётся детерминированной и без аллокаций в кадре.
 *
 * Рендер — общий TrafficVehicleRenderer (InstancedMesh, 2 draw calls).
 * Координаты мировые; origin-shift делает группа рендера.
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
  /** Yaw для модели, вычислен один раз при построении полос. */
  readonly yawRad: number;
  /** Узлы центра оси, общие для входящих и исходящих сегментов. */
  startNode: number;
  endNode: number;
  /** По одному лучшему продолжению на направление/сегмент улицы. */
  readonly nextLanes: number[];
  /** Обратная полоса того же коридора (для тупика), −1 если нет. */
  reverseLane: number;
}

interface JunctionNode {
  readonly x: number;
  readonly z: number;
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
const CAR_HALF_WIDTH_M = 0.91;
const GRID_CELL_M = 6;
/** Ближе этого расстояния машина уже занимает перекрёсток. */
const JUNCTION_EXIT_CLEAR_M = 12;
/** Запас на остановку у перекрёстка до зоны конфликтов. */
const JUNCTION_APPROACH_M = 24;
/** Запас перед обычным слиянием сегментов. */
const LANE_ENTRY_LOOKAHEAD_M = 16;
const NODE_SNAP_M = 7;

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

/** OBB-проверка прямоугольных кузовов по четырём осям, без временных массивов. */
function carBoxesOverlap(
  ax: number,
  az: number,
  aFx: number,
  aFz: number,
  alength: number,
  bx: number,
  bz: number,
  bFx: number,
  bFz: number,
  blength: number
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const aRx = aFz;
  const aRz = -aFx;
  const bRx = bFz;
  const bRz = -bFx;
  const aHalfLength = Math.max(4.3, alength) * 0.5;
  const bHalfLength = Math.max(4.3, blength) * 0.5;

  let distance = Math.abs(dx * aFx + dz * aFz);
  let radius =
    aHalfLength +
    bHalfLength * Math.abs(aFx * bFx + aFz * bFz) +
    CAR_HALF_WIDTH_M * Math.abs(aFx * bRx + aFz * bRz);
  if (distance >= radius) return false;

  distance = Math.abs(dx * aRx + dz * aRz);
  radius =
    CAR_HALF_WIDTH_M +
    bHalfLength * Math.abs(aRx * bFx + aRz * bFz) +
    CAR_HALF_WIDTH_M * Math.abs(aRx * bRx + aRz * bRz);
  if (distance >= radius) return false;

  distance = Math.abs(dx * bFx + dz * bFz);
  radius =
    bHalfLength +
    aHalfLength * Math.abs(aFx * bFx + aFz * bFz) +
    CAR_HALF_WIDTH_M * Math.abs(aRx * bFx + aRz * bFz);
  if (distance >= radius) return false;

  distance = Math.abs(dx * bRx + dz * bRz);
  radius =
    CAR_HALF_WIDTH_M +
    aHalfLength * Math.abs(aFx * bRx + aFz * bRz) +
    CAR_HALF_WIDTH_M * Math.abs(aRx * bRx + aRz * bRz);
  return distance < radius;
}

export class NewMapTrafficSystem {
  private readonly lanes: Lane[] = [];
  private readonly cars: Car[] = [];
  private readonly pool: MutableTrafficView[] = [];
  private readonly out: TrafficVehicleView[] = [];
  private readonly junctions: JunctionNode[] = [];
  private readonly junctionGrid = new Map<string, number[]>();
  private junctionFlags = new Uint8Array(0);
  private junctionOwners = new Int32Array(0);
  private junctionOwnerKinds = new Uint8Array(0);
  private junctionOwnerDistances = new Float32Array(0);
  private readonly rnd = mulberry32(0x7eaff1c);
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
    this.junctions.length = 0;
    this.junctionGrid.clear();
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
            yawRad: Math.atan2(dx, dz),
            startNode: -1,
            endNode: -1,
            nextLanes: [],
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

    // Кластеризуем совпадающие концы осей и один раз строим связи между
    // сегментами. В update больше нет поиска по Map, filter или массивов-кандидатов.
    for (const lane of this.lanes) {
      lane.startNode = this.getOrCreateNode(lane.sx, lane.sz);
      lane.endNode = this.getOrCreateNode(lane.ex, lane.ez);
    }

    const lanesByStartNode: number[][] = [];
    for (let i = 0; i < this.junctions.length; i++) lanesByStartNode.push([]);
    for (let i = 0; i < this.lanes.length; i++) {
      lanesByStartNode[this.lanes[i]!.startNode]!.push(i);
    }

    for (let i = 0; i < this.lanes.length; i++) {
      const lane = this.lanes[i]!;
      const outgoing = lanesByStartNode[lane.endNode]!;
      for (const li of outgoing) {
        if (li === i) continue;
        const next = this.lanes[li]!;
        if (next.corridor === lane.corridor && next.dir !== lane.dir) continue;
        const directionDot = lane.dx * next.dx + lane.dz * next.dz;
        if (directionDot < -0.35) continue;

        // У каждого исходящего коридора выбираем наиболее непрерывную полосу:
        // иначе две входящие полосы случайно сходились бы в одну и ту же линию.
        let existing = -1;
        for (let j = 0; j < lane.nextLanes.length; j++) {
          const prev = this.lanes[lane.nextLanes[j]!]!;
          if (prev.corridor === next.corridor && prev.dir === next.dir) {
            existing = j;
            break;
          }
        }
        if (existing < 0) {
          lane.nextLanes.push(li);
          continue;
        }
        const prev = this.lanes[lane.nextLanes[existing]!]!;
        const prevDx = prev.sx - prev.dz * prev.offset - (lane.ex - lane.dz * lane.offset);
        const prevDz = prev.sz + prev.dx * prev.offset - (lane.ez + lane.dx * lane.offset);
        const nextDx = next.sx - next.dz * next.offset - (lane.ex - lane.dz * lane.offset);
        const nextDz = next.sz + next.dx * next.offset - (lane.ez + lane.dx * lane.offset);
        if (nextDx * nextDx + nextDz * nextDz < prevDx * prevDx + prevDz * prevDz) {
          lane.nextLanes[existing] = li;
        }
      }
    }

    this.junctionFlags = new Uint8Array(this.junctions.length);
    for (const lane of this.lanes) {
      if (lane.nextLanes.length > 1) this.junctionFlags[lane.endNode] = 1;
    }
    this.junctionOwners = new Int32Array(this.junctions.length);
    this.junctionOwnerKinds = new Uint8Array(this.junctions.length);
    this.junctionOwnerDistances = new Float32Array(this.junctions.length);
    this.active = this.lanes.length > 0;
    for (const car of this.cars) car.needsSpawn = true;
  }

  private gridKey(x: number, z: number): string {
    return `${Math.floor(x / GRID_CELL_M)},${Math.floor(z / GRID_CELL_M)}`;
  }

  private getOrCreateNode(x: number, z: number): number {
    const gx = Math.floor(x / GRID_CELL_M);
    const gz = Math.floor(z / GRID_CELL_M);
    let best = -1;
    let bestD2 = NODE_SNAP_M * NODE_SNAP_M;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const candidates = this.junctionGrid.get(`${gx + dx},${gz + dz}`);
        if (!candidates) continue;
        for (const index of candidates) {
          const node = this.junctions[index]!;
          const ddx = node.x - x;
          const ddz = node.z - z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 <= bestD2) {
            best = index;
            bestD2 = d2;
          }
        }
      }
    }
    if (best >= 0) return best;

    const index = this.junctions.length;
    this.junctions.push({ x, z });
    const key = this.gridKey(x, z);
    const candidates = this.junctionGrid.get(key);
    if (candidates) candidates.push(index);
    else this.junctionGrid.set(key, [index]);
    return index;
  }

  private positionX(lane: Lane, s: number): number {
    return lane.sx + lane.dx * s - lane.dz * lane.offset;
  }

  private positionZ(lane: Lane, s: number): number {
    return lane.sz + lane.dz * s + lane.dx * lane.offset;
  }

  private positionIsClear(carIndex: number, laneIndex: number, s: number): boolean {
    const lane = this.lanes[laneIndex]!;
    const x = this.positionX(lane, s);
    const z = this.positionZ(lane, s);
    const car = this.cars[carIndex]!;
    for (let i = 0; i < this.cars.length; i++) {
      if (i === carIndex) continue;
      const other = this.cars[i]!;
      if (other.needsSpawn) continue;
      const otherLane = this.lanes[other.lane]!;
      const ox = this.positionX(otherLane, other.s);
      const oz = this.positionZ(otherLane, other.s);
      if (
        carBoxesOverlap(
          x,
          z,
          lane.dx,
          lane.dz,
          car.length,
          ox,
          oz,
          otherLane.dx,
          otherLane.dz,
          other.length
        )
      ) {
        return false;
      }
    }
    return true;
  }

  private hasClearContinuation(carIndex: number, lane: Lane): boolean {
    if (lane.nextLanes.length === 0) {
      const fallback = lane.reverseLane >= 0 ? lane.reverseLane : this.cars[carIndex]!.lane;
      return this.positionIsClear(carIndex, fallback, 0);
    }
    for (const li of lane.nextLanes) {
      if (this.positionIsClear(carIndex, li, 0)) return true;
    }
    return false;
  }

  private trySpawn(car: Car, carIndex: number, fx: number, fz: number): boolean {
    if (this.lanes.length === 0) return false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const li = Math.floor(this.rnd() * this.lanes.length);
      const lane = this.lanes[li]!;
      const minS = lane.startNode >= 0 && this.junctionFlags[lane.startNode] ? JUNCTION_EXIT_CLEAR_M : 0;
      let maxS = lane.length - 10;
      if (lane.endNode >= 0 && this.junctionFlags[lane.endNode]) {
        maxS = Math.min(maxS, lane.length - JUNCTION_EXIT_CLEAR_M);
      }
      if (maxS <= minS) continue;
      const s = minS + this.rnd() * (maxS - minS);
      const x = this.positionX(lane, s);
      const z = this.positionZ(lane, s);
      const d = Math.hypot(x - fx, z - fz);
      if (d < SPAWN_MIN_M || d > SPAWN_MAX_M) continue;
      if (!this.positionIsClear(carIndex, li, s)) continue;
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

  private prepareJunctionOwners(): void {
    this.junctionOwners.fill(-1);
    this.junctionOwnerKinds.fill(0);
    this.junctionOwnerDistances.fill(Number.POSITIVE_INFINITY);

    // Сначала отдаём право машине, уже выезжающей с перекрёстка.
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]!;
      if (car.needsSpawn) continue;
      const lane = this.lanes[car.lane]!;
      const node = lane.startNode;
      if (
        node >= 0 &&
        this.junctionFlags[node] &&
        car.s <= JUNCTION_EXIT_CLEAR_M &&
        car.s < this.junctionOwnerDistances[node]!
      ) {
        this.junctionOwners[node] = i;
        this.junctionOwnerKinds[node] = 2;
        this.junctionOwnerDistances[node] = car.s;
      }
    }

    // Если конфликтный участок свободен, резервирует его ближайший подъезжающий.
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]!;
      if (car.needsSpawn) continue;
      const lane = this.lanes[car.lane]!;
      const node = lane.endNode;
      const distance = lane.length - car.s;
      if (
        node >= 0 &&
        this.junctionFlags[node] &&
        distance <= JUNCTION_APPROACH_M &&
        this.junctionOwnerKinds[node] !== 2 &&
        distance < this.junctionOwnerDistances[node]!
      ) {
        this.junctionOwners[node] = i;
        this.junctionOwnerKinds[node] = 1;
        this.junctionOwnerDistances[node] = distance;
      }
    }
  }

  private chooseNextLane(carIndex: number, lane: Lane, overshot: number): number {
    if (lane.nextLanes.length === 0) {
      const laneIndex = lane.reverseLane >= 0 ? lane.reverseLane : this.cars[carIndex]!.lane;
      return this.positionIsClear(carIndex, laneIndex, 0) ? laneIndex : -1;
    }

    let totalWeight = 0;
    let selected = -1;
    for (const li of lane.nextLanes) {
      const next = this.lanes[li]!;
      if (!this.positionIsClear(carIndex, li, overshot)) continue;
      const weight = 1 + Math.max(0, lane.dx * next.dx + lane.dz * next.dz) * 4;
      totalWeight += weight;
      if (this.rnd() * totalWeight < weight) selected = li;
    }
    return selected;
  }

  /**
   * Шаг симуляции. Возвращает снимок машин для InstancedMesh-рендера
   * (тот же массив и те же объекты — без аллокаций в кадре).
   */
  public update(dtSec: number, focusX: number, focusZ: number): readonly TrafficVehicleView[] {
    if (!this.active) {
      this.out.length = 0;
      return this.out;
    }
    const dt = Math.max(0, Math.min(0.1, dtSec));
    this.prepareJunctionOwners();
    let count = 0;

    for (let carIndex = 0; carIndex < this.cars.length; carIndex++) {
      const car = this.cars[carIndex]!;
      if (car.needsSpawn && !this.trySpawn(car, carIndex, focusX, focusZ)) continue;
      let lane = this.lanes[car.lane]!;
      const x0 = this.positionX(lane, car.s);
      const z0 = this.positionZ(lane, car.s);
      if (Math.hypot(x0 - focusX, z0 - focusZ) > DESPAWN_M) {
        car.needsSpawn = true;
        continue;
      }

      // Дистанция до впереди идущей машины в той же полосе.
      let desired = car.targetSpeed;
      for (let otherIndex = 0; otherIndex < this.cars.length; otherIndex++) {
        if (otherIndex === carIndex) continue;
        const other = this.cars[otherIndex]!;
        if (other.needsSpawn || other.lane !== car.lane || other.s <= car.s) continue;
        const gap = other.s - car.s - (other.length + car.length) * 0.5;
        if (gap <= 0) {
          desired = 0;
          continue;
        }
        if (gap >= GAP_FREE_M) continue;
        const scaled = (other.speed * (gap - GAP_MIN_M)) / (GAP_FREE_M - GAP_MIN_M);
        desired = Math.min(desired, gap < GAP_MIN_M ? 0 : scaled);
      }

      const remaining = lane.length - car.s;
      const junction = lane.endNode >= 0 && this.junctionFlags[lane.endNode] === 1;
      const lookahead = junction ? JUNCTION_APPROACH_M : LANE_ENTRY_LOOKAHEAD_M;
      if (remaining <= lookahead) {
        if (junction && this.junctionOwners[lane.endNode] !== carIndex) desired = 0;
        if (!this.hasClearContinuation(carIndex, lane)) desired = 0;
      }

      const rate = desired < car.speed ? CAR_BRAKE : CAR_ACCEL;
      if (car.speed < desired) car.speed = Math.min(desired, car.speed + rate * dt);
      else car.speed = Math.max(desired, car.speed - rate * dt);

      let nextLaneIndex = car.lane;
      let nextS = car.s + car.speed * dt;
      if (nextS >= lane.length) {
        const overshot = nextS - lane.length;
        const selectedLane = this.chooseNextLane(carIndex, lane, overshot);
        if (selectedLane < 0) {
          // Полная полоса: не заезжаем в кузов впереди идущей машины.
          car.speed = 0;
          nextS = car.s;
        } else {
          nextLaneIndex = selectedLane;
          lane = this.lanes[nextLaneIndex]!;
          nextS = Math.min(Math.max(0, overshot), Math.max(0, lane.length - 0.001));
        }
      }

      if (!this.positionIsClear(carIndex, nextLaneIndex, nextS)) {
        car.speed = 0;
        nextLaneIndex = car.lane;
        nextS = car.s;
      }
      car.lane = nextLaneIndex;
      car.s = nextS;
      lane = this.lanes[car.lane]!;
      const v = this.pool[count]!;
      v.x = this.positionX(lane, car.s);
      v.z = this.positionZ(lane, car.s);
      v.yawRad = lane.yawRad;
      v.colorIndex = car.colorIndex;
      this.out[count] = v;
      count++;
    }
    this.out.length = count;
    return this.out;
  }
}
