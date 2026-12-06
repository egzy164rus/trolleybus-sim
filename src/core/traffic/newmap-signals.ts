/**
 * Светофоры новой карты (core.json): столбики на перекрёстках маршрутов.
 *
 * Источник перекрёстков — road_corridors: узел, где сходятся ≥2 физических
 * маршрута (forward/reverse одной линии — один маршрут) с углом между
 * направлениями ≥40°. Кандидаты дедуплицируются (≥40 м) и ограничиваются
 * перекрёстками вдоль выбранной линии (в пределах30 м от vehicle_paths).
 *
 * Цикл фаз — общий с городом TrafficLightSystem: Г (15 с) → Ж (3 с) →
 * К (15 с) по игровому времени симуляции; phaseOffset сдвигает фазы, чтобы
 * соседние перекрёстки не горели синхронно. Цвет возвращает провайдеру
 * TrafficLightRenderer (3D-модель: столб + корпус с3 огнями).
 */
import type {
  TrafficLightColor,
  TrafficLightPostView,
  TrafficLightProvider
} from '@shared/index';
import type { CoreMapData } from '../city/core-map-loader';
import { evaluateTrafficLightColor, TRAFFIC_LIGHT_CYCLE_SEC } from './traffic-lights';

const MAX_SIGNALS = 128;
/** Минимальный угол между маршрутами, чтобы считать узел перекрёстком. */
const CROSSING_ANGLE_DEG = 40;
/** Дедупликация перекрёстков ближе друг к другу, м. */
const DEDUPE_M = 40;
/** Перекрёсток должен лежать рядом с выбранным маршрутом, м. */
const ROUTE_NEAR_M = 30;
/** Отодвигание корпуса от узла и вправо от направления движения, м. */
const POST_BACK_M = 3;
const POST_SIDE_M = 7.5;

interface SignalMeta {
  readonly axis: 'ns' | 'ew';
  readonly phaseOffsetSec: number;
}

interface NodePos {
  readonly id: string;
  readonly x: number;
  readonly z: number;
}

interface Incident {
  readonly route: string;
  readonly ux: number;
  readonly uz: number;
}

interface Crossing {
  readonly x: number;
  readonly z: number;
  readonly nodeId: string;
}

function physRoute(routeRef: string): string {
  if (routeRef.endsWith('_forward') || routeRef.endsWith('_reverse')) {
    return routeRef.slice(0, routeRef.lastIndexOf('_'));
  }
  return routeRef;
}

/** Острый угол между двумя направлениями, град. */
function acuteAngleDeg(a: Incident, b: Incident): number {
  const dot = Math.max(-1, Math.min(1, a.ux * b.ux + a.uz * b.uz));
  const deg = (Math.acos(dot) * 180) / Math.PI;
  return Math.min(deg, 180 - deg);
}

export class NewMapSignalSystem implements TrafficLightProvider {
  /** Игровое время симуляции (с) — выставляет bootstrap на каждом шаге. */
  public simTimeSec = 0;

  private readonly posts: TrafficLightPostView[] = [];
  private readonly meta = new Map<string, SignalMeta>();

  private constructor() {}

  public static build(core: CoreMapData, routeId: string): NewMapSignalSystem {
    const sys = new NewMapSignalSystem();
    const nodeById = new Map<string, NodePos>();
    for (const raw of core.nodes) {
      const n = raw as NodePos;
      if (typeof n.id === 'string' && Number.isFinite(n.x) && Number.isFinite(n.z)) {
        nodeById.set(n.id, n);
      }
    }

    // Инцидентные рёбра по узлам: маршрут + направление из узла.
    const incidents = new Map<string, Incident[]>();
    const pushIncident = (nodeId: string, inc: Incident): void => {
      let list = incidents.get(nodeId);
      if (!list) {
        list = [];
        incidents.set(nodeId, list);
      }
      list.push(inc);
    };
    for (const c of core.road_corridors) {
      const a = nodeById.get(c.from);
      const b = nodeById.get(c.to);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-6) continue;
      const routes = new Set<string>();
      for (const ref of c.route_refs ?? []) routes.add(physRoute(ref));
      if (routes.size === 0) continue;
      for (const r of routes) {
        pushIncident(c.from, { route: r, ux: dx / len, uz: dz / len });
        pushIncident(c.to, { route: r, ux: -dx / len, uz: -dz / len });
      }
    }

    // Перекрёстки: ≥2 физических маршрута с углом между направлениями ≥40°.
    const candidates: Crossing[] = [];
    for (const [nodeId, list] of incidents) {
      const node = nodeById.get(nodeId);
      if (!node || list.length < 2) continue;
      const byRoute = new Map<string, Incident[]>();
      for (const inc of list) {
        let arr = byRoute.get(inc.route);
        if (!arr) {
          arr = [];
          byRoute.set(inc.route, arr);
        }
        arr.push(inc);
      }
      if (byRoute.size < 2) continue;
      const routes = [...byRoute.keys()];
      let maxAngle = 0;
      for (let i = 0; i < routes.length && maxAngle < CROSSING_ANGLE_DEG; i++) {
        for (let j = i + 1; j < routes.length && maxAngle < CROSSING_ANGLE_DEG; j++) {
          for (const a of byRoute.get(routes[i]!)!) {
            for (const b of byRoute.get(routes[j]!)!) {
              const ang = acuteAngleDeg(a, b);
              if (ang > maxAngle) maxAngle = ang;
            }
          }
        }
      }
      if (maxAngle >= CROSSING_ANGLE_DEG) {
        candidates.push({ x: node.x, z: node.z, nodeId });
      }
    }
    candidates.sort((p, q) => p.x - q.x || p.z - q.z);

    const deduped: Crossing[] = [];
    for (const c of candidates) {
      if (deduped.some((d) => Math.hypot(c.x - d.x, c.z - d.z) < DEDUPE_M)) continue;
      deduped.push(c);
    }

    // Только перекрёстки вдоль выбранного маршрута.
    const pathRaw = (core.vehicle_paths as Record<string, { blocks?: number[][][] }>)[routeId]
      ?.blocks?.[0];
    const path: readonly (readonly number[])[] = pathRaw ?? [];
    const onRoute: { cross: Crossing; pathIndex: number; dist: number }[] = [];
    for (const c of deduped) {
      let bestDist = Infinity;
      let bestIdx = -1;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1]!;
        const b = path[i]!;
        const ax = a[0]!;
        const az = a[1]!;
        const dx = b[0]! - ax;
        const dz = b[1]! - az;
        const len2 = dx * dx + dz * dz;
        let t = len2 > 0 ? ((c.x - ax) * dx + (c.z - az) * dz) / len2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const d = Math.hypot(c.x - (ax + dx * t), c.z - (az + dz * t));
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx > 0 && bestDist <= ROUTE_NEAR_M) {
        onRoute.push({ cross: c, pathIndex: bestIdx, dist: bestDist });
      }
    }
    onRoute.sort((p, q) => p.dist - q.dist);

    for (let i = 0; i < onRoute.length && sys.posts.length < MAX_SIGNALS; i++) {
      const { cross, pathIndex } = onRoute[i]!;
      // Направление движения в перекрёсток — по маршруту (в точку пересечения).
      const prev = path[pathIndex - 1]!;
      const next = path[pathIndex]!;
      let ax = next[0]! - prev[0]!;
      let az = next[1]! - prev[1]!;
      const aLen = Math.hypot(ax, az);
      if (aLen < 1e-6) continue;
      ax /= aLen;
      az /= aLen;

      const rightX = -az;
      const rightZ = ax;
      const postX = cross.x - ax * POST_BACK_M + rightX * POST_SIDE_M;
      const postZ = cross.z - az * POST_BACK_M + rightZ * POST_SIDE_M;
      const id = `nm-signal-${i}-${cross.nodeId}`;
      const axis: 'ns' | 'ew' = Math.abs(az) >= Math.abs(ax) ? 'ns' : 'ew';
      const phaseOffsetSec = (i * 5) % TRAFFIC_LIGHT_CYCLE_SEC;

      sys.posts.push({
        id,
        postX,
        postZ,
        approachDirX: ax,
        approachDirZ: az
      });
      sys.meta.set(id, { axis, phaseOffsetSec });
    }

    console.log(
      `[signals] перекрёстков кандидатов: ${candidates.length} | дедуп: ${deduped.length}` +
        ` | на маршруте ${routeId}: ${onRoute.length} | постов: ${sys.posts.length}`
    );
    return sys;
  }

  public getPosts(): readonly TrafficLightPostView[] {
    return this.posts;
  }

  public getPostColor(post: TrafficLightPostView): TrafficLightColor {
    const m = this.meta.get(post.id);
    return evaluateTrafficLightColor(this.simTimeSec, m?.phaseOffsetSec ?? 0, m?.axis ?? 'ns');
  }
}
