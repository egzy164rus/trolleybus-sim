/**
 * Строит WireGraph (узлы/рёбра контактной сети) из core.json новой карты.
 *
 * Источник — contact_polylines: каждая пара left/right одного маршрута
 * превращается в одно ребро по СРЕДНЕЙ линии пары (как в автопилоте):
 * центр = попарное усреднение left/right, wireSpacingM = 0.96 (пара
 * проводов ±0.48 — уже согласовано с данными, не менять).
 *
 * Геометрия сглаживается (smoothWirePolyline) — автопилот доказал, что на
 * сырых изломах штанги сходят (excessive_lateral_angle / wire_gap).
 *
 * Результат валидируется штатным wireGraphToCatenaryConfig → StraightWireModel
 * в SimulationCore, т.е. подключается к физике игры без адаптеров.
 */
import type { WireGraph } from '@config/index';
import { smoothWirePolyline, type WirePointY } from '../catenary/wire-smoothing';
import type { CoreContactPolyline, CoreMapData } from './core-map-loader';

/** Межпроводный зазор пары: conductors_offset_m 0.48 × 2 (данные не менять). */
export const CORE_WIRE_SPACING_M = 0.96;

export interface CoreWireGraphOptions {
  /** Сглаживать геометрию перед отдачей в катенари (default true). */
  readonly smooth?: boolean;
  readonly wireSpacingM?: number;
}

interface VpBlocks {
  readonly blocks?: number[][][];
}

/**
 * Проекция точек центра пары на ось vehicle_paths (осевая линия машины).
 * Сглаживание и асимметрия пары left/right уводят провода вбок (до единиц
 * метров, на углах — до ~3 м): после проекции осевая проводов строго над
 * осью маршрута. Точки дальше MAX_SNAP_M от пути не трогаем (защита от
 * битых данных — не телепортируем провод).
 */
function projectOntoVehiclePath(
  pts: readonly WirePointY[],
  path: readonly (readonly number[])[]
): WirePointY[] {
  if (path.length < 2) return [...pts];
  const MAX_SNAP_M = 40;
  const maxSnapSq = MAX_SNAP_M * MAX_SNAP_M;
  const out: WirePointY[] = [];
  for (const p of pts) {
    let bestD2 = Infinity;
    let bx = p.x;
    let bz = p.z;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const ax = a[0]!;
      const az = a[1]!;
      const dx = b[0]! - ax;
      const dz = b[1]! - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((p.x - ax) * dx + (p.z - az) * dz) / len2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const cx = ax + dx * t;
      const cz = az + dz * t;
      const ddx = p.x - cx;
      const ddz = p.z - cz;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bx = cx;
        bz = cz;
      }
    }
    out.push(bestD2 <= maxSnapSq ? { x: bx, z: bz, y: p.y } : p);
  }
  return out;
}

/** Центр пары left/right с индексной ресемплизацией (длины могут отличаться). */
function pairCenter(
  left: readonly (readonly [number, number])[],
  right: readonly (readonly [number, number])[],
  heightM: number
): WirePointY[] {
  const n = Math.min(left.length, right.length);
  const out: WirePointY[] = [];
  for (let i = 0; i < n; i++) {
    const li = Math.round((i * (left.length - 1)) / Math.max(1, n - 1));
    const ri = Math.round((i * (right.length - 1)) / Math.max(1, n - 1));
    const l = left[li]!;
    const r = right[ri]!;
    out.push({ x: (l[0] + r[0]) / 2, z: (l[1] + r[1]) / 2, y: heightM });
  }
  return out;
}

export function buildWireGraphFromCore(
  core: CoreMapData,
  options: CoreWireGraphOptions = {}
): WireGraph {
  const smooth = options.smooth ?? true;
  const spacing = options.wireSpacingM ?? CORE_WIRE_SPACING_M;

  const byRoute = new Map<string, CoreContactPolyline[]>();
  for (const p of core.contact_polylines) {
    let list = byRoute.get(p.route_id);
    if (!list) {
      list = [];
      byRoute.set(p.route_id, list);
    }
    list.push(p);
  }

  const nodes: WireGraph['nodes'][number][] = [];
  const edges: WireGraph['edges'][number][] = [];

  for (const [routeId, polys] of byRoute) {
    const left = polys.find((p) => p.side === 'left');
    const right = polys.find((p) => p.side === 'right');
    const heightM = (left ?? right)?.height_m ?? 6;

    let center: WirePointY[];
    if (left && right) {
      center = pairCenter(left.points, right.points, heightM);
    } else if (left) {
      center = left.points.map(([x, z]) => ({ x, z, y: heightM }));
    } else if (right) {
      center = right.points.map(([x, z]) => ({ x, z, y: heightM }));
    } else {
      continue;
    }
    if (center.length < 2) continue;

    const smoothed = smooth ? smoothWirePolyline(center) : center;
    // После сглаживания — жёстко на ось маршрута (осевая линия машины).
    const pathPts = (core.vehicle_paths as Record<string, VpBlocks>)[routeId]?.blocks?.[0];
    const pts =
      pathPts && pathPts.length >= 2 ? projectOntoVehiclePath(smoothed, pathPts) : smoothed;
    const start = pts[0]!;
    const end = pts[pts.length - 1]!;
    const startId = `n-${routeId}-s`;
    const endId = `n-${routeId}-e`;

    nodes.push(
      {
        id: startId,
        type: 'support',
        position: { x: start.x, y: heightM, z: start.z },
        suspensionHeightM: heightM,
        feedZoneId: 'fz0'
      },
      {
        id: endId,
        type: 'support',
        position: { x: end.x, y: heightM, z: end.z },
        suspensionHeightM: heightM,
        feedZoneId: 'fz0'
      }
    );
    edges.push({
      id: `e-${routeId}`,
      fromNodeId: startId,
      toNodeId: endId,
      type: 'contact',
      feedZoneId: 'fz0',
      wireSpacingM: spacing,
      startHeightM: heightM,
      endHeightM: heightM,
      sagM: 0,
      zigzag: { amplitudeM: 0, periodM: 1, phaseRad: 0 },
      controlPoints: pts.slice(1, -1).map((p) => ({ x: p.x, y: heightM, z: p.z }))
    });
  }

  return {
    id: 'core-newmap',
    version: '1.0',
    name: 'Контактная сеть core.json (новая карта)',
    coordinateConvention: {
      northAxis: '-Z',
      eastAxis: '+X',
      upAxis: '+Y',
      rightHandTraffic: true
    },
    feedZones: [],
    nodes,
    edges
  };
}

/** Стартовая позиция на маршруте новой карты: первая точка blocks + yaw по второй. */
/**
 * Магнит точки к дорожному полотну: проецирует (x, z) на ближайший
 * road_corridor (предпочтительно — маршрутный). Спавн «в траве»
 * недопустим: даже если путь в данных чуть смещён, автобус встаёт
 * на асфальт. При аномально далёкой дороге (>50 м) возвращает
 * исходную точку — не телепортируем при битых данных.
 */
function snapToRoad(
  core: CoreMapData,
  x: number,
  z: number,
  routeId: string
): { readonly x: number; readonly z: number; readonly dist: number } {
  const corridors = core.road_corridors;
  const forRoute = corridors.filter((c) => c.route_refs?.includes(routeId));
  const pool = forRoute.length > 0 ? forRoute : corridors;
  let best = Infinity;
  let bx = x;
  let bz = z;
  let halfW = 0;
  for (const c of pool) {
    const dx = c.x2 - c.x1;
    const dz = c.z2 - c.z1;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - c.x1) * dx + (z - c.z1) * dz) / len2)) : 0;
    const px = c.x1 + t * dx;
    const pz = c.z1 + t * dz;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) {
      best = d;
      bx = px;
      bz = pz;
      const lanes = Number(c.rendered_lanes);
      const laneW = Number(c.lane_width_m);
      halfW =
        Number.isFinite(lanes) && lanes > 0 && Number.isFinite(laneW) && laneW > 0
          ? (lanes * laneW) / 2
          : 7;
    }
  }
  // Точка на своей полосе (в пределах полотна) — не трогаем: спавн должен
  // стоять под проводами, а не на оси дороги.
  if (best > 50 || best <= halfW - 0.75) return { x, z, dist: best };
  return { x: bx, z: bz, dist: best };
}

export function coreStartPose(
  core: CoreMapData,
  routeName?: string
): { readonly x: number; readonly z: number; readonly yawRad: number; readonly routeId: string } {
  const entries = Object.entries(core.vehicle_paths as Record<string, VpBlocks>);
  const picked =
    entries.find(([id]) => id === routeName) ??
    entries.find(([id]) => id.endsWith('_forward')) ??
    entries[0];
  if (!picked) throw new Error('core.json: нет vehicle_paths для стартовой позиции');
  const [routeId, vp] = picked;
  const pts = vp.blocks?.[0] ?? [];
  if (pts.length < 2) throw new Error(`core.json: маршрут ${routeId} без точек пути`);
  const a = pts[0]!;
  const b = pts[1]!;
  const dx = b[0]! - a[0]!;
  const dz = b[1]! - a[1]!;
  // Конвенция «вперёд = −Z»: yaw = atan2(−dx, −dz) — как в автопилоте.
  const yawRad = Math.atan2(-dx, -dz);
  const snapped = snapToRoad(core, a[0]!, a[1]!, routeId);

  // Стартуем НЕ в крайней точке маршрута, а чуть внутрь него: башмак штанги
  // физически позади опоры, поэтому findTrailingContact требует провод ЗА
  // машиной — в самой первой точке маршрута его нет и подъём штанг не находил
  // контакт (MISS). Уводим позу на START_ADVANCE_M вдоль пути.
  const START_ADVANCE_M = 18;
  let cx = snapped.x;
  let cz = snapped.z;
  let acc = 0;
  let yaw = yawRad;
  const last = Math.min(pts.length - 2, 2000);
  for (let i = 0; i < last && acc < START_ADVANCE_M; i++) {
    const p = pts[i]!;
    const q = pts[i + 1]!;
    const sx = i === 0 ? snapped.x : p[0]!;
    const sz = i === 0 ? snapped.z : p[1]!;
    const seg = Math.hypot(q[0]! - sx, q[1]! - sz);
    if (seg < 1e-6) continue;
    if (acc + seg >= START_ADVANCE_M) {
      const t = (START_ADVANCE_M - acc) / seg;
      cx = sx + (q[0]! - sx) * t;
      cz = sz + (q[1]! - sz) * t;
      yaw = Math.atan2(-(q[0]! - sx), -(q[1]! - sz));
      acc = START_ADVANCE_M;
    } else {
      acc += seg;
      cx = q[0]!;
      cz = q[1]!;
      yaw = Math.atan2(-(q[0]! - sx), -(q[1]! - sz));
    }
  }
  return { x: cx, z: cz, yawRad: yaw, routeId };
}
