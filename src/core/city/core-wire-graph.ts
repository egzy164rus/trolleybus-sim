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

    const pts = smooth ? smoothWirePolyline(center) : center;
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
  return { x: a[0]!, z: a[1]!, yawRad: Math.atan2(-dx, -dz), routeId };
}
