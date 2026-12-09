/**
 * Загрузчик новой схемы данных карты (core.json.gz + тайлы LOD).
 *
 * Формат (Яндекс.Диск, выгрузка симулятора проектирования):
 *   core.json.gz    — узлы, коридоры дорог, wire_segments, опоры,
 *                     contact_polylines (упорядоченные по маршруту),
 *                     маршруты и vehicle_paths. Gzip+JSON.
 *   lod_manifest.json — индекс тайлов 500×500 м (tile_id, bbox, counts).
 *   tiles/tile_X_Y.json.gz — слои тайла (roads, sidewalks, buildings…).
 *
 * Распаковка — pako (работает и в браузере, и в Node/тестах).
 * Физике данные отдаются ТОЛЬКО после сглаживания углов:
 * см. `src/core/catenary/wire-smoothing.ts` (smoothWireSegments /
 * smoothWirePolyline) — иначе изломы 90° дают сход штанг.
 */
import { ungzip } from 'pako';
import type { RouteConfig, StopsConfig } from '@config/index';

/** Один прямой сегмент провода из `wire_segments`. */
export interface CoreWireSegment {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly y: number;
  readonly kind: string;
  readonly route_refs?: readonly string[];
  readonly side: 'left' | 'right';
}

/** Упорядоченная polyline контактного провода маршрута. */
export interface CoreContactPolyline {
  readonly route_id: string;
  readonly side: 'left' | 'right';
  readonly height_m: number;
  /** Точки [x, z] в порядке следования по маршруту. */
  readonly points: readonly (readonly [number, number])[];
  readonly status: string;
}

export interface CoreRoadCorridor {
  readonly from: string;
  readonly to: string;
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly rendered_lanes?: number;
  readonly lane_width_m?: number;
  /** Маршруты, проходящие по этому коридору (напр. ['7_forward']). */
  readonly route_refs?: readonly string[];
}

export interface CoreMapData {
  readonly metadata: Record<string, unknown>;
  readonly nodes: readonly unknown[];
  readonly road_corridors: readonly CoreRoadCorridor[];
  readonly wire_segments: readonly CoreWireSegment[];
  readonly poles: readonly { x: number; z: number; height: number }[];
  readonly contact_polylines: readonly CoreContactPolyline[];
  readonly routes: Record<string, unknown>;
  readonly vehicle_paths: Record<string, unknown>;
  readonly design_validation: Record<string, unknown>;
}

/** Слой тайла LOD: имя → список фич (формат зависит от слоя). */
export interface CoreTileData {
  readonly tile_id: string;
  readonly bbox_m: readonly [number, number, number, number];
  readonly layers: Record<string, readonly Record<string, unknown>[]>;
}

export interface LodManifest {
  readonly tile_size_m: number;
  readonly core_file: string;
  readonly tile_count: number;
  readonly total_features: number;
  readonly tiles: readonly {
    readonly tile_id: string;
    readonly file: string;
    readonly bbox_m: readonly [number, number, number, number];
    readonly counts: Record<string, number>;
    readonly total: number;
  }[];
}

const textDecoder = new TextDecoder();

/**
 * Распаковывает gzip на лету (pako — общий код для браузера и Node).
 * Если gzip-сигнатуры (1f 8b) нет — возвращаем байты как есть: статические
 * серверы (vite dev для *.gz) отдают файл с Content-Encoding: gzip, и браузер
 * уже распаковал его прозрачно до fetch().
 */
export function inflateGzip(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return ungzip(bytes);
}

function parseJson<T>(bytes: Uint8Array): T {
  return JSON.parse(textDecoder.decode(inflateGzip(bytes))) as T;
}

/** Максимальное притяжение точки пути к осевой дороги, м (защита от битых данных). */
const PATH_MAX_SNAP_M = 20;
/** Запас от точки пути до кромки асфальта, м. */
const PATH_EDGE_MARGIN_M = 0.75;

interface VehiclePathBlocks {
  readonly blocks?: number[][][];
}

/**
 * Притягивает к полотну дороги только те точки vehicle_paths, что оказались
 * вне асфальта (запас PATH_EDGE_MARGIN_M до кромки).
 *
 * Маршрут спроектирован по оси ВЫДЕЛЕННОЙ полосы (+3.5 м от центра дороги):
 * там же идут contact_polylines (провода) и остановки у бордюра. Смещать всю
 * ось на центр дороги нельзя — автобус уезжает из-под проводов, и штанги
 * висят над соседней полосой (сходы на остановках). Поэтому точка пути
 * остаётся на своей полосе, пока она на асфальте; в травь/за кромкой —
 * проектируется на ближайший сегмент коридора своего маршрута.
 */
function snapVehiclePathsToRoads(data: CoreMapData): void {
  const corridors = data.road_corridors ?? [];
  if (corridors.length === 0) return;
  for (const [routeId, raw] of Object.entries(data.vehicle_paths ?? {})) {
    const vp = raw as VehiclePathBlocks;
    const blocks = vp.blocks;
    if (!Array.isArray(blocks)) continue;
    const base = routeId.split('_')[0];
    const pool =
      corridors.filter((c) =>
        (c.route_refs ?? []).some((r) => r.split('_')[0] === base)
      ) ?? [];
    const segs = pool.length > 0 ? pool : corridors;
    for (const block of blocks) {
      if (!Array.isArray(block)) continue;
      for (let i = 0; i < block.length; i++) {
        const p = block[i];
        if (!Array.isArray(p) || p.length < 2) continue;
        const x = Number(p[0]);
        const z = Number(p[1]);
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        let bestD2 = Infinity;
        let bx = x;
        let bz = z;
        let bestHalfW = 0;
        for (const c of segs) {
          const dx = c.x2 - c.x1;
          const dz = c.z2 - c.z1;
          const len2 = dx * dx + dz * dz;
          let t = len2 > 0 ? ((x - c.x1) * dx + (z - c.z1) * dz) / len2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const cx = c.x1 + dx * t;
          const cz = c.z1 + dz * t;
          const ddx = x - cx;
          const ddz = z - cz;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bx = cx;
            bz = cz;
            bestHalfW = corridorHalfWidthM(c);
          }
        }
        // Точка на своей полосе и в пределах полотна — не трогаем.
        if (Math.sqrt(bestD2) <= bestHalfW - PATH_EDGE_MARGIN_M) continue;
        if (bestD2 <= PATH_MAX_SNAP_M * PATH_MAX_SNAP_M) {
          p[0] = Math.round(bx * 100) / 100;
          p[1] = Math.round(bz * 100) / 100;
        }
      }
    }
  }
}

/** Полширины полотна коридора, м (rendered_lanes × lane_width_m / 2). */
function corridorHalfWidthM(c: CoreRoadCorridor): number {
  const lanes = Number(c.rendered_lanes);
  const laneW = Number(c.lane_width_m);
  if (Number.isFinite(lanes) && lanes > 0 && Number.isFinite(laneW) && laneW > 0) {
    return (lanes * laneW) / 2;
  }
  return 7;
}

/** Читает core.json.gz (binary) → типизированные данные. */
export function parseCoreMap(bytes: Uint8Array): CoreMapData {
  const data = parseJson<CoreMapData>(bytes);
  snapVehiclePathsToRoads(data);
  return data;
}

/** Читает tile_X_Y.json.gz (binary) → данные тайла. */
export function parseTile(bytes: Uint8Array): CoreTileData {
  return parseJson<CoreTileData>(bytes);
}

/** Читает lod_manifest.json (обычный JSON, без gzip). */
export function parseLodManifest(json: string): LodManifest {
  return JSON.parse(json) as LodManifest;
}

/**
 * Браузерная загрузка по URL:
 *   const core = await fetchCoreMap('data/core.json.gz');
 *   const tile = await fetchCoreMap('data/tiles/tile_6_6.json.gz');
 */
export async function fetchCoreMap<T>(
  url: string,
  parser: (bytes: Uint8Array) => T
): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`fetch ${url}: HTTP ${res.status}`);
  }
  return parser(new Uint8Array(await res.arrayBuffer()));
}


// ---------------------------------------------------------------------------
// Остановки и расписание выбранного маршрута (режим «Карьера», ?map=new).
// ---------------------------------------------------------------------------

/** Узел-остановка из `core.nodes` (type: 'stop' | 'terminal'). */
interface CoreStopNodeRaw {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly type: string;
  readonly name?: string;
  readonly routes?: readonly string[];
}

/** Запись маршрута в `core.routes` (id вида "7_forward"). */
interface CoreRouteRaw {
  readonly name?: string;
  readonly stops?: readonly string[];
}

function asStopNode(raw: unknown): CoreStopNodeRaw | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const n = raw as Record<string, unknown>;
  if (n['type'] !== 'stop' && n['type'] !== 'terminal') return null;
  if (typeof n['id'] !== 'string' || typeof n['x'] !== 'number' || typeof n['z'] !== 'number') {
    return null;
  }
  return n as unknown as CoreStopNodeRaw;
}

function asRouteDef(raw: unknown): CoreRouteRaw | null {
  if (typeof raw !== 'object' || raw === null) return null;
  return raw as CoreRouteRaw;
}

/** Пара «фильтрованные остановки + расписание маршрута» для SimulationCore. */
export interface CoreRouteBundle {
  readonly stops: StopsConfig;
  readonly route: RouteConfig;
}

/**
 * Собирает остановки и расписание ВЫБРАННОГО маршрута из core.json:
 *
 *  - порядок — как в `routes[routeId].stops` (это и есть порядок рейса);
 *  - в StopsConfig попадают ТОЛЬКО узлы этого маршрута — LED-табло,
 *    автоинформатор (audio) и пассажиры работают по реальным остановкам
 *    маршрута, а не по всем 208 узлам карты;
 *  - интервалы расписания — как в статическом городе: 90 с на остановку,
 *    допуск 45 с;
 *  - позиция/имя — из `nodes` (name есть у всех 208 остановок core.json).
 *
 * Возвращает null, если в маршруте меньше 2 остановок с известной
 * позицией — тогда вызывающий оставляет прежние stops/route.
 */
export function buildCoreRouteBundle(core: CoreMapData, routeId: string): CoreRouteBundle | null {
  const def = asRouteDef(core.routes[routeId]);
  const scheduleIds = Array.isArray(def?.stops)
    ? def!.stops!.filter((s): s is string => typeof s === 'string')
    : [];
  if (scheduleIds.length < 2) return null;

  const byId = new Map<string, CoreStopNodeRaw>();
  for (const raw of core.nodes) {
    const n = asStopNode(raw);
    if (n) byId.set(n.id, n);
  }

  // Расписание задаёт состав и порядок; узел без позиции пропускается.
  const ordered: CoreStopNodeRaw[] = [];
  const seen = new Set<string>();
  for (const id of scheduleIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (node) ordered.push(node);
  }
  if (ordered.length < 2) return null;

  const stopsCfgList = ordered.map((node, idx) => {
    const kind = node.type === 'terminal' ? 'terminal' : 'stop';
    const prev = ordered[idx - 1] ?? node;
    const next = ordered[idx + 1] ?? node;
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    // Та же конвенция yaw, что в static-city: локальный «вперёд» = -Z.
    const forwardYawRad = dx === 0 && dz === 0 ? 0 : Math.atan2(-dx, -dz);
    return {
      id: node.id,
      name: node.name && node.name.trim().length > 0 ? node.name.trim() : 'Остановка',
      position: { x: node.x, y: 0, z: node.z },
      lengthM: 18,
      side: 'right' as const,
      forwardYawRad,
      waitingPassengers: kind === 'terminal' ? 12 : 6,
      alightRatio: kind === 'terminal' ? 1.0 : 0.35
    };
  });

  const stops: StopsConfig = {
    id: `core-stops-${routeId}`,
    passengerMassKgPerPerson: 75,
    boardingRatePerSec: 1.5,
    stops: stopsCfgList
  };

  const route: RouteConfig = {
    id: routeId,
    name: def!.name && def!.name.trim().length > 0 ? def!.name.trim() : routeId,
    terminalStopId: stopsCfgList[stopsCfgList.length - 1]!.id,
    stops: stopsCfgList.map((s, idx) => ({
      stopId: s.id,
      scheduledTimeSec: (idx + 1) * 90,
      toleranceSec: 45
    }))
  };

  return { stops, route };
}
