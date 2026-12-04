import type { RouteConfig, StopConfig, StopsConfig, TrolleybusConfig } from '@config/index';
import type { Quat, RouteGrade, RouteStatus, SimEvent, Vec3 } from '@shared/index';
import type { StopsAndDoorsSubsystem } from '../passenger/stops-doors';
import type { MutableRouteSnapshot } from '../simulation/snapshot-buffer';

interface TrackedRouteStop {
  readonly stopId: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly scheduledTimeSec: number;
  readonly toleranceSec: number;
}

function rotateForwardFrontBumper(
  frontBumperLocalZ: number,
  q: Quat
): { x: number; z: number } {
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;
  const vz = frontBumperLocalZ;

  const ix = qy * vz;
  const iy = qz * vz;
  const iz = qw * vz;
  const iw = -qz * vz;

  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx
  };
}

export function computeRouteGrade(
  rating0To100: number,
  dewireCount: number,
  stopsMissed: number
): RouteGrade {
  if (rating0To100 >= 90 && dewireCount === 0 && stopsMissed === 0) return 'A';
  if (rating0To100 >= 75) return 'B';
  if (rating0To100 >= 50) return 'C';
  return 'D';
}

/**
 * Трекер маршрута и расписания (ШАГ 10).
 * Отслеживает таймер рейса, прогресс по остановкам, статистику и финиш на конечной.
 */
export class RouteTracker {
  private readonly routeId: string;
  private readonly routeName: string;
  private readonly terminalStopId: string | null;
  private readonly frontBumperLocalZ: number;
  private readonly stops: TrackedRouteStop[];

  private status: RouteStatus = 'active';
  private elapsedTimeSec = 0;
  private currentStopIndex = 0;
  private dewireCount = 0;
  private joltCount = 0;
  private switchesOk = 0;
  private switchesTotal = 0;
  private stopsPerfect = 0;
  private stopsMissed = 0;
  private finalGrade: RouteGrade = 'A';
  private readonly missedStopIds = new Set<string>();

  public constructor(
    vehicleCfg: TrolleybusConfig,
    routeCfg?: RouteConfig,
    stopsCfg?: StopsConfig
  ) {
    this.frontBumperLocalZ =
      vehicleCfg.dimensions.frontAxleZ - vehicleCfg.dimensions.frontOverhang;

    if (!routeCfg) {
      this.routeId = 'free-drive';
      this.routeName = 'Свободная обкатка';
      this.terminalStopId = null;
      this.stops = [];
      return;
    }

    this.routeId = routeCfg.id;
    this.routeName = routeCfg.name;
    this.terminalStopId = routeCfg.terminalStopId;

    const stopMap = new Map<string, StopConfig>();
    if (stopsCfg) {
      for (const s of stopsCfg.stops) {
        stopMap.set(s.id, s);
      }
    }

    this.stops = routeCfg.stops.map((rs) => {
      const cfg = stopMap.get(rs.stopId);
      return {
        stopId: rs.stopId,
        name: cfg ? cfg.name : rs.stopId,
        x: cfg ? cfg.position.x : 2.6,
        z: cfg ? cfg.position.z : 0,
        scheduledTimeSec: rs.scheduledTimeSec,
        toleranceSec: rs.toleranceSec
      };
    });
  }

  public step(
    dt: number,
    simTimeSec: number,
    vehPos: Vec3,
    vehRot: Quat,
    stopsDoors: StopsAndDoorsSubsystem,
    eventsOut: SimEvent[],
    routeOut: MutableRouteSnapshot
  ): void {
    if (this.status === 'active') {
      this.elapsedTimeSec += dt;

      for (let i = 0; i < eventsOut.length; i++) {
        const ev = eventsOut[i]!;
        if (ev.type === 'pole_dewired') {
          this.dewireCount += 1;
        } else if (ev.type === 'passenger_jolt') {
          this.joltCount += 1;
        } else if (ev.type === 'switch_passed') {
          this.switchesTotal += 1;
          if (ev.success) {
            this.switchesOk += 1;
          }
        } else if (ev.type === 'stop_perfect') {
          this.stopsPerfect += 1;
        } else if (ev.type === 'stop_missed') {
          this.stopsMissed += 1;
          if (ev.passedWithoutStopping) {
            this.missedStopIds.add(ev.stopId);
          }
        }
      }

      // Продвигаем индекс текущей остановки маршрута при завершении промежуточной остановки или её пропуске.
      while (this.currentStopIndex < this.stops.length - 1) {
        const cur = this.stops[this.currentStopIndex]!;
        const done =
          stopsDoors.isStopServicedAndClosed(cur.stopId) || this.missedStopIds.has(cur.stopId);
        if (!done) break;
        this.currentStopIndex += 1;
      }

      // Проверяем финиш на конечной станции.
      if (this.terminalStopId !== null && stopsDoors.isStopServicedAndClosed(this.terminalStopId)) {
        this.status = 'completed';
        this.currentStopIndex = this.stops.length;
        const clampedScore = Math.min(100, Math.max(0, stopsDoors.getRatingScore()));
        this.finalGrade = computeRouteGrade(clampedScore, this.dewireCount, this.stopsMissed);
        eventsOut.push({
          type: 'route_completed',
          simTimeSec,
          routeId: this.routeId,
          elapsedTimeSec: this.elapsedTimeSec,
          ratingScore: clampedScore,
          finalGrade: this.finalGrade
        });
      }
    }

    const nextStop =
      this.currentStopIndex < this.stops.length ? this.stops[this.currentStopIndex]! : null;

    let distanceToNextStopM = 0;
    if (nextStop) {
      const bumperRel = rotateForwardFrontBumper(this.frontBumperLocalZ, vehRot);
      const bx = vehPos.x + bumperRel.x;
      const bz = vehPos.z + bumperRel.z;
      const dx = nextStop.x - bx;
      const dz = nextStop.z - bz;
      // Проекция по Z вдоль пути (-Z) — понятнее водителю, но при разворотах берём евклидову дистанцию
      distanceToNextStopM = Math.hypot(dx, dz);
    }

    const clampedRating = Math.min(100, Math.max(0, stopsDoors.getRatingScore()));
    if (this.status === 'active') {
      this.finalGrade = computeRouteGrade(clampedRating, this.dewireCount, this.stopsMissed);
    }

    routeOut.routeId = this.routeId;
    routeOut.routeName = this.routeName;
    routeOut.status = this.status;
    routeOut.elapsedTimeSec = this.elapsedTimeSec;
    routeOut.currentStopIndex = this.currentStopIndex;
    routeOut.totalStops = this.stops.length;
    routeOut.nextStopId = nextStop ? nextStop.stopId : null;
    routeOut.nextStopName = nextStop ? nextStop.name : null;
    routeOut.nextStopScheduledTimeSec = nextStop ? nextStop.scheduledTimeSec : 0;
    routeOut.scheduleDeltaSec = nextStop ? this.elapsedTimeSec - nextStop.scheduledTimeSec : 0;
    routeOut.distanceToNextStopM = distanceToNextStopM;
    routeOut.dewireCount = this.dewireCount;
    routeOut.joltCount = this.joltCount;
    routeOut.switchesOk = this.switchesOk;
    routeOut.switchesTotal = this.switchesTotal;
    routeOut.stopsPerfect = this.stopsPerfect;
    routeOut.stopsMissed = this.stopsMissed;
    routeOut.totalPassengersServed = stopsDoors.getTotalPassengersServed();
    routeOut.finalGrade = this.finalGrade;
  }
}
