import type { CityMapConfig, StopsConfig } from '@config/index';
import type { Quat } from '@shared/index';
import { formatApproachingSpeech, formatArrivedSpeech } from './audio/announcer-phrases';

export interface AnnouncerStop {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
}

export interface RouteAnnouncerInput {
  readonly position: { readonly x: number; readonly z: number };
  readonly forwardXZ: { readonly x: number; readonly z: number };
  readonly speedMps: number;
  readonly stops: readonly AnnouncerStop[];
}

export type RouteAnnouncerEventType = 'approaching' | 'arrived';

export interface RouteAnnouncerEvent {
  readonly type: RouteAnnouncerEventType;
  readonly stop: AnnouncerStop;
  readonly distanceM: number;
  readonly phrase: string;
}

export interface RouteAnnouncerState {
  readonly event: RouteAnnouncerEvent | null;
  readonly nextStop: AnnouncerStop | null;
  readonly distanceToNextM: number | null;
  readonly arrivedStop: AnnouncerStop | null;
}

export interface RouteAnnouncerOptions {
  readonly approachDistanceM?: number;
  readonly arriveDistanceM?: number;
  readonly arriveMaxSpeedKmh?: number;
  readonly maxLateralM?: number;
  readonly behindToleranceM?: number;
}

const DEFAULT_APPROACH_DISTANCE_M = 50;
const DEFAULT_ARRIVE_DISTANCE_M = 5;
const DEFAULT_ARRIVE_MAX_SPEED_KMH = 1.0;
const DEFAULT_MAX_LATERAL_M = 30;
const DEFAULT_BEHIND_TOLERANCE_M = 2.0;

/**
 * Вычисляет нормированный вектор курса по плоскости XZ из кватерниона ориентации
 * (соглашение модели и симуляции: локальный вперёд = -Z).
 */
export function forwardXZFromQuat(q: Quat): { x: number; z: number } {
  const vx = -2 * (q.x * q.z + q.w * q.y);
  const vz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  const len = Math.hypot(vx, vz);
  if (len <= 1e-6) return { x: 0, z: -1 };
  return { x: vx / len, z: vz / len };
}

export function stopsFromStopsConfig(cfg: StopsConfig): AnnouncerStop[] {
  return cfg.stops.map((s) => ({
    id: s.id,
    name: s.name,
    x: s.position.x,
    z: s.position.z
  }));
}

export function stopsFromCityMapConfig(cfg: CityMapConfig): AnnouncerStop[] {
  return cfg.stops.map((s) => ({
    id: s.id,
    name: s.name,
    x: s.x,
    z: s.z
  }));
}

/**
 * Автоинформатор остановок (без Three.js и без DOM):
 * - Ищет ближайшую остановку впереди по направлению движения;
 * - Игнорирует остановки сзади (forwardProj < -behindToleranceM);
 * - Триггерит 'approaching' ровно один раз на пороге <= 50 м;
 * - Триггерит 'arrived' ровно один раз на пороге <= 5 м при скорости < 1 км/ч.
 */
export class RouteAnnouncer {
  private readonly approachDistanceM: number;
  private readonly arriveDistanceM: number;
  private readonly arriveMaxSpeedKmh: number;
  private readonly maxLateralM: number;
  private readonly behindToleranceM: number;

  private readonly announcedApproachIds = new Set<string>();
  private readonly announcedArriveIds = new Set<string>();

  public constructor(options: RouteAnnouncerOptions = {}) {
    this.approachDistanceM = options.approachDistanceM ?? DEFAULT_APPROACH_DISTANCE_M;
    this.arriveDistanceM = options.arriveDistanceM ?? DEFAULT_ARRIVE_DISTANCE_M;
    this.arriveMaxSpeedKmh = options.arriveMaxSpeedKmh ?? DEFAULT_ARRIVE_MAX_SPEED_KMH;
    this.maxLateralM = options.maxLateralM ?? DEFAULT_MAX_LATERAL_M;
    this.behindToleranceM = options.behindToleranceM ?? DEFAULT_BEHIND_TOLERANCE_M;
  }

  public reset(): void {
    this.announcedApproachIds.clear();
    this.announcedArriveIds.clear();
  }

  public step(input: RouteAnnouncerInput): RouteAnnouncerState {
    const fLen = Math.hypot(input.forwardXZ.x, input.forwardXZ.z);
    const fx = fLen > 1e-6 ? input.forwardXZ.x / fLen : 0;
    const fz = fLen > 1e-6 ? input.forwardXZ.z / fLen : -1;

    let nearestStop: AnnouncerStop | null = null;
    let nearestDist = Infinity;

    for (let i = 0; i < input.stops.length; i++) {
      const stop = input.stops[i]!;
      const dx = stop.x - input.position.x;
      const dz = stop.z - input.position.z;
      const forwardProj = dx * fx + dz * fz;

      // Игнорируем остановки, оставшиеся позади
      if (forwardProj < -this.behindToleranceM) {
        continue;
      }

      const lateralDist = Math.abs(-dx * fz + dz * fx);
      if (lateralDist > this.maxLateralM) {
        continue;
      }

      const dist = Math.hypot(dx, dz);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestStop = stop;
      }
    }

    if (!nearestStop) {
      return {
        event: null,
        nextStop: null,
        distanceToNextM: null,
        arrivedStop: null
      };
    }

    const speedKmh = Math.abs(input.speedMps) * 3.6;
    const isAtStop = nearestDist <= this.arriveDistanceM && speedKmh < this.arriveMaxSpeedKmh;
    let event: RouteAnnouncerEvent | null = null;

    if (isAtStop) {
      if (!this.announcedArriveIds.has(nearestStop.id)) {
        this.announcedArriveIds.add(nearestStop.id);
        this.announcedApproachIds.add(nearestStop.id);
        event = {
          type: 'arrived',
          stop: nearestStop,
          distanceM: nearestDist,
          phrase: formatArrivedSpeech(nearestStop.name)
        };
      }
    } else if (nearestDist <= this.approachDistanceM) {
      if (!this.announcedApproachIds.has(nearestStop.id)) {
        this.announcedApproachIds.add(nearestStop.id);
        event = {
          type: 'approaching',
          stop: nearestStop,
          distanceM: nearestDist,
          phrase: formatApproachingSpeech(nearestStop.name)
        };
      }
    }

    return {
      event,
      nextStop: nearestStop,
      distanceToNextM: nearestDist,
      arrivedStop: isAtStop ? nearestStop : null
    };
  }
}
