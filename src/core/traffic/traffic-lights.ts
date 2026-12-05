import type { CityMapConfig } from '@config/index';
import type { Vec3 } from '@shared/index';
import { buildCityWireNetwork } from '../catenary/generate-wire-from-map';

export type TrafficLightColor = 'green' | 'yellow' | 'red';

export const TRAFFIC_LIGHT_GREEN_SEC = 15;
export const TRAFFIC_LIGHT_YELLOW_SEC = 3;
export const TRAFFIC_LIGHT_RED_SEC = 15;
export const TRAFFIC_LIGHT_CYCLE_SEC =
  TRAFFIC_LIGHT_GREEN_SEC + TRAFFIC_LIGHT_YELLOW_SEC + TRAFFIC_LIGHT_RED_SEC; // 33с

export interface TrafficLightPost {
  readonly id: string;
  readonly intersectionId: string;
  readonly axis: 'ns' | 'ew';
  /** Позиция столба светофора у обочины перед перекрёстком. */
  readonly postX: number;
  readonly postZ: number;
  /** Позиция центра стоп-линии на подъезжающей полосе. */
  readonly stopLineX: number;
  readonly stopLineZ: number;
  /** Единичный вектор направления движения к перекрёстку (XZ). */
  readonly approachDirX: number;
  readonly approachDirZ: number;
  /** Половина ширины проезжей части для проверки пересечения стоп-линии. */
  readonly halfRoadWidthM: number;
  readonly yawRad: number;
  readonly phaseOffsetSec: number;
}

export interface TrafficLightSnapshot {
  readonly postId: string;
  readonly color: TrafficLightColor;
}

export interface RedLightViolationEvent {
  readonly postId: string;
  readonly intersectionId: string;
  readonly speedKmh: number;
}

export function evaluateTrafficLightColor(
  simTimeSec: number,
  phaseOffsetSec: number,
  axis: 'ns' | 'ew'
): TrafficLightColor {
  const axisShift = axis === 'ew' ? TRAFFIC_LIGHT_GREEN_SEC + TRAFFIC_LIGHT_YELLOW_SEC : 0;
  const raw = (simTimeSec + phaseOffsetSec + axisShift) % TRAFFIC_LIGHT_CYCLE_SEC;
  const t = raw < 0 ? raw + TRAFFIC_LIGHT_CYCLE_SEC : raw;

  if (t < TRAFFIC_LIGHT_GREEN_SEC) return 'green';
  if (t < TRAFFIC_LIGHT_GREEN_SEC + TRAFFIC_LIGHT_YELLOW_SEC) return 'yellow';
  return 'red';
}

function pointToSegmentProj(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number; dirX: number; dirZ: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-6) {
    return { dist: Math.hypot(px - ax, pz - az), t: 0, dirX: 0, dirZ: -1 };
  }
  const len = Math.sqrt(lenSq);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + dx * t;
  const cz = az + dz * t;
  return {
    dist: Math.hypot(px - cx, pz - cz),
    t,
    dirX: dx / len,
    dirZ: dz / len
  };
}

/**
 * Система городских светофоров и фиксации проезда на красный свет (Фаза 21).
 * Цикл каждого светофора: Зелёный (15с) -> Жёлтый (3с) -> Красный (15с).
 */
export class TrafficLightSystem {
  private readonly posts: TrafficLightPost[];
  private readonly prevSignedDist = new Map<string, number>();
  private readonly violationCooldownUntil = new Map<string, number>();
  private simTimeSec = 0;

  public constructor(cityMap: CityMapConfig) {
    this.posts = buildTrafficLightPosts(cityMap);
  }

  public reset(): void {
    this.simTimeSec = 0;
    this.prevSignedDist.clear();
    this.violationCooldownUntil.clear();
  }

  public getPosts(): readonly TrafficLightPost[] {
    return this.posts;
  }

  public getTimeSec(): number {
    return this.simTimeSec;
  }

  public getPostColor(post: TrafficLightPost): TrafficLightColor {
    return evaluateTrafficLightColor(this.simTimeSec, post.phaseOffsetSec, post.axis);
  }

  /**
   * Находит ближайший светофор впереди по курсу движения на расстоянии до maxDistM.
   */
  public findNearestAhead(
    x: number,
    z: number,
    fwdX: number,
    fwdZ: number,
    maxDistM = 24
  ): { post: TrafficLightPost; distToStopLineM: number; color: TrafficLightColor } | null {
    let best: { post: TrafficLightPost; distToStopLineM: number; color: TrafficLightColor } | null =
      null;
    let bestDist = Infinity;

    for (let i = 0; i < this.posts.length; i++) {
      const p = this.posts[i]!;
      const dirDot = fwdX * p.approachDirX + fwdZ * p.approachDirZ;
      if (dirDot < 0.72) continue;

      const toStopX = p.stopLineX - x;
      const toStopZ = p.stopLineZ - z;
      const along = toStopX * p.approachDirX + toStopZ * p.approachDirZ;
      if (along < -1.5 || along > maxDistM) continue;

      const rightX = -p.approachDirZ;
      const rightZ = p.approachDirX;
      const lateral = Math.abs(toStopX * rightX + toStopZ * rightZ);
      if (lateral > p.halfRoadWidthM + 2.0) continue;

      if (along < bestDist) {
        bestDist = along;
        best = {
          post: p,
          distToStopLineM: along,
          color: this.getPostColor(p)
        };
      }
    }
    return best;
  }

  public step(
    dtSec: number,
    vehiclePos: Vec3,
    vehicleFwdXZ: Vec3,
    forwardSpeedMps: number,
    freeRoam: boolean
  ): RedLightViolationEvent | null {
    this.simTimeSec += Math.max(0, dtSec);
    const speedKmh = Math.abs(forwardSpeedMps) * 3.6;

    let violation: RedLightViolationEvent | null = null;

    for (let i = 0; i < this.posts.length; i++) {
      const p = this.posts[i]!;
      const dirDot = vehicleFwdXZ.x * p.approachDirX + vehicleFwdXZ.z * p.approachDirZ;
      const dx = vehiclePos.x - p.stopLineX;
      const dz = vehiclePos.z - p.stopLineZ;
      // signed > 0 когда машина проехала за стоп-линию в перекрёсток
      const signedAlong = dx * p.approachDirX + dz * p.approachDirZ;
      const rightX = -p.approachDirZ;
      const rightZ = p.approachDirX;
      const lateral = Math.abs(dx * rightX + dz * rightZ);

      const prev = this.prevSignedDist.get(p.id);
      this.prevSignedDist.set(p.id, signedAlong);

      if (
        !freeRoam &&
        violation === null &&
        prev !== undefined &&
        prev <= 0 &&
        signedAlong > 0 &&
        dirDot > 0.7 &&
        lateral <= p.halfRoadWidthM + 1.8 &&
        speedKmh > 5.0
      ) {
        const cooldown = this.violationCooldownUntil.get(p.id) ?? -1;
        if (this.simTimeSec >= cooldown && this.getPostColor(p) === 'red') {
          this.violationCooldownUntil.set(p.id, this.simTimeSec + 10);
          violation = {
            postId: p.id,
            intersectionId: p.intersectionId,
            speedKmh
          };
        }
      }
    }

    return violation;
  }
}

export function buildTrafficLightPosts(cityMap: CityMapConfig): TrafficLightPost[] {
  const { intersections } = buildCityWireNetwork(cityMap);
  const posts: TrafficLightPost[] = [];
  const usedKeys = new Set<string>();

  for (let idx = 0; idx < intersections.length; idx++) {
    const inter = intersections[idx]!;
    if (inter.roadIds.length < 2) continue;

    // Небольшой детерминированный сдвиг фазы на разных перекрёстках («зелёная волна»)
    const phaseOffsetSec = (idx * 7) % TRAFFIC_LIGHT_CYCLE_SEC;

    for (const road of cityMap.roads) {
      if (!inter.roadIds.includes(road.id)) continue;
      for (let s = 0; s < road.points.length - 1; s++) {
        const [x0, z0] = road.points[s]!;
        const [x1, z1] = road.points[s + 1]!;
        const proj = pointToSegmentProj(inter.x, inter.z, x0, z0, x1, z1);
        if (proj.dist > 3.5) continue;

        const segLen = Math.hypot(x1 - x0, z1 - z0);
        const distFromStart = proj.t * segLen;
        const distToEnd = (1 - proj.t) * segLen;

        const directions: Array<{ dirX: number; dirZ: number; avail: number }> = [];
        if (distFromStart > 22) {
          directions.push({ dirX: proj.dirX, dirZ: proj.dirZ, avail: distFromStart });
        }
        if (road.twoWay && distToEnd > 22) {
          directions.push({ dirX: -proj.dirX, dirZ: -proj.dirZ, avail: distToEnd });
        }

        for (const d of directions) {
          const axis: 'ns' | 'ew' = Math.abs(d.dirZ) >= Math.abs(d.dirX) ? 'ns' : 'ew';
          const rightX = -d.dirZ;
          const rightZ = d.dirX;
          const halfW = road.widthM * 0.5;
          const stopDist = Math.min(d.avail - 2, halfW + 5.5);

          // Стоп-линия на правой полосе движения к перекрёстку
          const laneCenterOffset = road.twoWay ? halfW * 0.5 : 0;
          const stopLineX = inter.x - d.dirX * stopDist + rightX * laneCenterOffset;
          const stopLineZ = inter.z - d.dirZ * stopDist + rightZ * laneCenterOffset;

          // Столб светофора у правого бордюра на уровне стоп-линии
          const postX = inter.x - d.dirX * stopDist + rightX * (halfW + 1.1);
          const postZ = inter.z - d.dirZ * stopDist + rightZ * (halfW + 1.1);

          const dedupKey = `${Math.round(postX / 4)}_${Math.round(postZ / 4)}`;
          if (usedKeys.has(dedupKey)) continue;
          usedKeys.add(dedupKey);

          posts.push({
            id: `tl_${inter.id}_${posts.length}`,
            intersectionId: inter.id,
            axis,
            postX: Number(postX.toFixed(2)),
            postZ: Number(postZ.toFixed(2)),
            stopLineX: Number(stopLineX.toFixed(2)),
            stopLineZ: Number(stopLineZ.toFixed(2)),
            approachDirX: d.dirX,
            approachDirZ: d.dirZ,
            halfRoadWidthM: halfW,
            yawRad: Math.atan2(-d.dirX, -d.dirZ),
            phaseOffsetSec
          });
        }
      }
    }
  }

  return posts;
}
