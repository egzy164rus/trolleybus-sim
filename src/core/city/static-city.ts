import type {
  CatenaryConfig,
  CityMapConfig,
  RouteConfig,
  StopsConfig,
  WireEdge,
  WireGraph,
  WireNode
} from '@config/index';
import type {
  StaticBuildingPlacement,
  StaticBushPlacement,
  StaticCityBounds,
  StaticCityChunkBucket,
  StaticCityJson,
  StaticCityNodeRaw,
  StaticCityWorldData,
  StaticCrosswalkPlacement,
  StaticDepotPlacement,
  StaticPolePlacement,
  StaticRoadOverlayPlacement,
  StaticRoadSegment,
  StaticStopPlacement,
  StaticSwitchMarker,
  StaticTreePlacement,
  StaticWireLine,
  Vec3
} from '@shared/index';
import { wireGraphToCatenaryConfig } from '../catenary/wire-graph-to-catenary';

export const STATIC_CITY_CHUNK_SIZE_M = 200;
export const STATIC_CITY_ROAD_WIDTH_M = 8.4;
export const STATIC_CITY_HALF_ROAD_M = STATIC_CITY_ROAD_WIDTH_M * 0.5;
export const STATIC_CITY_LANE_OFFSET_M = 2.1;
export const STATIC_CITY_WIRE_HEIGHT_M = 6.0;
export const STATIC_CITY_WIRE_SPACING_M = 0.96;

interface Vec2 {
  x: number;
  z: number;
}

export interface StaticCityBuildResult {
  readonly world: StaticCityWorldData;
  readonly wireGraph: WireGraph;
  readonly catenary: CatenaryConfig;
  readonly stops: StopsConfig;
  readonly routes: Readonly<Record<string, RouteConfig>>;
  readonly cityMapCompat: CityMapConfig;
  readonly startPose: {
    readonly x: number;
    readonly z: number;
    readonly yawRad: number;
    readonly depotName: string;
  };
}

function hash2D(a: number, b: number): number {
  const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453123;
  return n - Math.floor(n);
}

export function chunkCoord(v: number, chunkSizeM = STATIC_CITY_CHUNK_SIZE_M): number {
  return Math.floor(v / chunkSizeM);
}

export function chunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export function pointToSegmentDistSq(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) {
    const ox = px - x1;
    const oz = pz - z1;
    return ox * ox + oz * oz;
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / lenSq));
  const cx = x1 + dx * t;
  const cz = z1 + dz * t;
  const ox = px - cx;
  const oz = pz - cz;
  return ox * ox + oz * oz;
}

/** Ближайшая точка на отрезке (для выталкивания опор/павильонов с асфальта). */
export function closestPointOnSegment(
  px: number,
  pz: number,
  x1: number,
  z1: number,
  x2: number,
  z2: number
): { cx: number; cz: number } {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return { cx: x1, cz: z1 };
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / lenSq));
  return { cx: x1 + dx * t, cz: z1 + dz * t };
}

const BUILDING_PALETTE = [
  0xd6cfc2, 0xc9b9a6, 0xbec7d5, 0xd8c3b8, 0xc7d1c4, 0xd4d4d8, 0xcbb79f,
  0xb9977a, 0xd9c98f, 0xa8b8a0, 0xc4a2a2, 0x9fa8b5
];
const ROOF_PALETTE = [0x475569, 0x64748b, 0x7c2d12, 0x3f4c5e, 0x556070, 0x8b4a3b];

function fitOrientedBoxFromFootprint(
  footprint: readonly (readonly [number, number])[]
): {
  cx: number;
  cz: number;
  yawRad: number;
  widthM: number;
  depthM: number;
  corners: ReadonlyArray<readonly [number, number]>;
} {
  let longestLenSq = 0;
  let edgeUx = 1;
  let edgeUz = 0;
  for (let i = 0; i < footprint.length; i++) {
    const a = footprint[i]!;
    const b = footprint[(i + 1) % footprint.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const lSq = dx * dx + dz * dz;
    if (lSq > longestLenSq) {
      longestLenSq = lSq;
      const len = Math.sqrt(lSq) || 1;
      edgeUx = dx / len;
      edgeUz = dz / len;
    }
  }
  const perpX = -edgeUz;
  const perpZ = edgeUx;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [x, z] of footprint) {
    const u = x * edgeUx + z * edgeUz;
    const v = x * perpX + z * perpZ;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  const cx = edgeUx * midU + perpX * midV;
  const cz = edgeUz * midU + perpZ * midV;
  const widthM = Math.max(4, maxU - minU);
  const depthM = Math.max(4, maxV - minV);
  const yawRad = Math.atan2(-perpX, -perpZ);

  const hw = widthM * 0.5;
  const hd = depthM * 0.5;
  const corners: Array<readonly [number, number]> = [
    [cx + edgeUx * hw + perpX * hd, cz + edgeUz * hw + perpZ * hd],
    [cx - edgeUx * hw + perpX * hd, cz - edgeUz * hw + perpZ * hd],
    [cx - edgeUx * hw - perpX * hd, cz - edgeUz * hw - perpZ * hd],
    [cx + edgeUx * hw - perpX * hd, cz + edgeUz * hw - perpZ * hd]
  ];

  return { cx, cz, yawRad, widthM, depthM, corners };
}

export function buildStaticCityData(raw: StaticCityJson): StaticCityBuildResult {
  const nodeMap = new Map<string, StaticCityNodeRaw>();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const n of raw.nodes) {
    nodeMap.set(n.id, n);
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.z < minZ) minZ = n.z;
    if (n.z > maxZ) maxZ = n.z;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 0;
    minZ = 0;
    maxZ = 0;
  }
  const bounds: StaticCityBounds = { minX, maxX, minZ, maxZ };

  const hasCorridorFormat =
    Array.isArray(raw.road_corridors) && raw.road_corridors.length > 0;

  // 1. Дороги (из road_corridors нового редактора или из edges старого формата)
  const roadSegments: StaticRoadSegment[] = [];
  let segSeq = 0;

  const pushSubdividedRoad = (
    fromId: string,
    toId: string,
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    widthM: number,
    hasWire: boolean
  ): void => {
    const totalLen = Math.hypot(x2 - x1, z2 - z1);
    if (totalLen < 0.25) return;
    const pieces = Math.max(1, Math.ceil(totalLen / 100));
    let px = x1;
    let pz = z1;
    let prevNode = fromId;
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces;
      const nx = k === pieces ? x2 : x1 + (x2 - x1) * t;
      const nz = k === pieces ? z2 : z1 + (z2 - z1) * t;
      const nextNode = k === pieces ? toId : `sc_rsub_${segSeq}`;
      const len = Math.hypot(nx - px, nz - pz);
      const midX = (px + nx) * 0.5;
      const midZ = (pz + nz) * 0.5;
      roadSegments.push({
        id: `sc_road_${segSeq++}`,
        fromId: prevNode,
        toId: nextNode,
        x1: px,
        z1: pz,
        x2: nx,
        z2: nz,
        lengthM: len,
        widthM,
        hasWire,
        chunkX: chunkCoord(midX),
        chunkZ: chunkCoord(midZ)
      });
      px = nx;
      pz = nz;
      prevNode = nextNode;
    }
  };

  if (hasCorridorFormat && raw.road_corridors) {
    for (let i = 0; i < raw.road_corridors.length; i++) {
      const rc = raw.road_corridors[i]!;
      const lanes = rc.rendered_lanes ?? 6;
      const laneW = rc.lane_width_m ?? 3.5;
      const widthM = Math.max(6.0, lanes * laneW);
      pushSubdividedRoad(
        rc.from ?? `rc_a_${i}`,
        rc.to ?? `rc_b_${i}`,
        rc.x1,
        rc.z1,
        rc.x2,
        rc.z2,
        widthM,
        true
      );
    }
  } else if (raw.edges) {
    const uniquePairs = new Map<string, { fromId: string; toId: string; hasWire: boolean }>();
    for (const e of raw.edges) {
      if (
        e.verification === 'estimated_stop_connector' ||
        e.verification === 'estimated_depot_connector'
      ) {
        continue;
      }
      if (!nodeMap.has(e.from) || !nodeMap.has(e.to) || e.from === e.to) continue;
      const key = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
      const existing = uniquePairs.get(key);
      if (existing) {
        if (e.type === 'wire') existing.hasWire = true;
      } else {
        uniquePairs.set(key, {
          fromId: e.from,
          toId: e.to,
          hasWire: e.type === 'wire'
        });
      }
    }
    for (const pair of uniquePairs.values()) {
      const a = nodeMap.get(pair.fromId)!;
      const b = nodeMap.get(pair.toId)!;
      pushSubdividedRoad(
        pair.fromId,
        pair.toId,
        a.x,
        a.z,
        b.x,
        b.z,
        STATIC_CITY_ROAD_WIDTH_M,
        pair.hasWire
      );
    }
  }

  // Пространственная сетка дорог (ячейка 50 м) для мгновенной проверки клиренса зданий, деревьев и остановок
  const ROAD_GRID_CELL = 50;
  const roadGrid = new Map<string, StaticRoadSegment[]>();
  for (const r of roadSegments) {
    const pad = r.widthM * 0.5 + 40;
    const minGx = Math.floor((Math.min(r.x1, r.x2) - pad) / ROAD_GRID_CELL);
    const maxGx = Math.floor((Math.max(r.x1, r.x2) + pad) / ROAD_GRID_CELL);
    const minGz = Math.floor((Math.min(r.z1, r.z2) - pad) / ROAD_GRID_CELL);
    const maxGz = Math.floor((Math.max(r.z1, r.z2) + pad) / ROAD_GRID_CELL);
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const gk = `${gx},${gz}`;
        let list = roadGrid.get(gk);
        if (!list) {
          list = [];
          roadGrid.set(gk, list);
        }
        list.push(r);
      }
    }
  }

  const getRoadEdgeClearance = (
    px: number,
    pz: number
  ): { clearanceM: number; centerDistSq: number; nearest: StaticRoadSegment | null } => {
    const gx = Math.floor(px / ROAD_GRID_CELL);
    const gz = Math.floor(pz / ROAD_GRID_CELL);
    let minClearance = Infinity;
    let bestCenterSq = Infinity;
    let nearest: StaticRoadSegment | null = null;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = roadGrid.get(`${gx + ox},${gz + oz}`);
        if (!list) continue;
        for (const r of list) {
          const dSq = pointToSegmentDistSq(px, pz, r.x1, r.z1, r.x2, r.z2);
          const dist = Math.sqrt(dSq);
          const clearance = dist - r.widthM * 0.5;
          if (clearance < minClearance) {
            minClearance = clearance;
            bestCenterSq = dSq;
            nearest = r;
          }
        }
      }
    }
    return { clearanceM: minClearance, centerDistSq: bestCenterSq, nearest };
  };

  // 2. Построение WireGraph (прямые сегменты от узла к узлу + стрелки на развилках)
  const feedZoneId = 'feed_static_city';
  const wireNodes: WireNode[] = [];
  const wireEdges: WireEdge[] = [];
  const wireLines: StaticWireLine[] = [];
  const switchMarkers: StaticSwitchMarker[] = [];

  const makePos = (p: Vec2, y = STATIC_CITY_WIRE_HEIGHT_M): Vec3 => ({
    x: Number(p.x.toFixed(3)),
    y,
    z: Number(p.z.toFixed(3))
  });

  let wgNodeSeq = 0;
  let wgEdgeSeq = 0;
  let feedAdded = false;

  const pushWireEdge = (
    fromId: string,
    toId: string,
    a: Vec2,
    b: Vec2,
    direction: 'forward' | 'reverse'
  ): string => {
    const eid = `we_${wgEdgeSeq++}`;
    wireEdges.push({
      id: eid,
      type: 'contact',
      fromNodeId: fromId,
      toNodeId: toId,
      feedZoneId,
      wireSpacingM: STATIC_CITY_WIRE_SPACING_M,
      startHeightM: STATIC_CITY_WIRE_HEIGHT_M,
      endHeightM: STATIC_CITY_WIRE_HEIGHT_M,
      sagM: 0,
      zigzag: { amplitudeM: 0, periodM: 1, phaseRad: 0 }
    });
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    wireLines.push({
      id: `wl_${direction}_${wgEdgeSeq}`,
      x1: a.x,
      z1: a.z,
      x2: b.x,
      z2: b.z,
      yM: STATIC_CITY_WIRE_HEIGHT_M,
      wireSpacingM: STATIC_CITY_WIRE_SPACING_M,
      direction,
      chunkX: chunkCoord(mx),
      chunkZ: chunkCoord(mz)
    });
    return eid;
  };

  interface PathDirSeg {
    readonly fromKey: string;
    readonly toKey: string;
    readonly p1: Vec2;
    readonly p2: Vec2;
    readonly dir: Vec2;
    readonly len: number;
    readonly isReverse: boolean;
  }

  if (raw.vehicle_paths && Object.keys(raw.vehicle_paths).length > 0) {
    // Квантуем точки vehicle_paths в общие узлы с точностью 0.8 м, чтобы развилки маршрутов сошлись в стрелки
    const QUANT_CELL = 1.5;
    const posBuckets = new Map<string, Array<{ id: string; x: number; z: number }>>();
    const nodePosById = new Map<string, Vec2>();

    const getOrCreatePosNode = (x: number, z: number): string => {
      const gx = Math.round(x / QUANT_CELL);
      const gz = Math.round(z / QUANT_CELL);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const arr = posBuckets.get(`${gx + ox},${gz + oz}`);
          if (!arr) continue;
          for (const item of arr) {
            if (Math.hypot(item.x - x, item.z - z) < 0.85) {
              return item.id;
            }
          }
        }
      }
      const id = `vp_n_${wgNodeSeq++}`;
      const k = `${gx},${gz}`;
      let arr = posBuckets.get(k);
      if (!arr) {
        arr = [];
        posBuckets.set(k, arr);
      }
      arr.push({ id, x, z });
      nodePosById.set(id, { x, z });
      return id;
    };

    const uniqueDirSegs = new Map<string, PathDirSeg>();
    for (const [routeId, vp] of Object.entries(raw.vehicle_paths)) {
      const isRev = routeId.includes('reverse');
      for (const block of vp.blocks) {
        for (let i = 0; i < block.length - 1; i++) {
          const [ax, az] = block[i]!;
          const [bx, bz] = block[i + 1]!;
          const totalLen = Math.hypot(bx - ax, bz - az);
          if (totalLen < 0.3) continue;

          // Разбиваем длинные отрезки на <= 100 м строго по прямой линии
          const pieces = Math.max(1, Math.ceil(totalLen / 100));
          let prevX = ax;
          let prevZ = az;
          let prevKey = getOrCreatePosNode(ax, az);

          for (let p = 1; p <= pieces; p++) {
            const t = p / pieces;
            const nx = p === pieces ? bx : ax + (bx - ax) * t;
            const nz = p === pieces ? bz : az + (bz - az) * t;
            const nextKey = getOrCreatePosNode(nx, nz);
            if (prevKey !== nextKey) {
              const segKey = `${prevKey}->${nextKey}`;
              if (!uniqueDirSegs.has(segKey)) {
                const p1 = nodePosById.get(prevKey)!;
                const p2 = nodePosById.get(nextKey)!;
                const dLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
                if (dLen >= 0.3) {
                  uniqueDirSegs.set(segKey, {
                    fromKey: prevKey,
                    toKey: nextKey,
                    p1,
                    p2,
                    dir: { x: (p2.x - p1.x) / dLen, z: (p2.z - p1.z) / dLen },
                    len: dLen,
                    isReverse: isRev
                  });
                }
              }
            }
            prevX = nx;
            prevZ = nz;
            prevKey = nextKey;
          }
          void prevX;
          void prevZ;
        }
      }
    }

    const inByNode = new Map<string, PathDirSeg[]>();
    const outByNode = new Map<string, PathDirSeg[]>();
    for (const s of uniqueDirSegs.values()) {
      let inArr = inByNode.get(s.toKey);
      if (!inArr) {
        inArr = [];
        inByNode.set(s.toKey, inArr);
      }
      inArr.push(s);

      let outArr = outByNode.get(s.fromKey);
      if (!outArr) {
        outArr = [];
        outByNode.set(s.fromKey, outArr);
      }
      outArr.push(s);
    }

    // Создаём базовые WireNode (для развилок, у которых >= 2 исходящих и >= 1 входящего, делаем switch!)
    const splitNodeKeys = new Set<string>();
    for (const [nk, outs] of outByNode.entries()) {
      if (outs.length >= 2 && (inByNode.get(nk)?.length ?? 0) >= 1) {
        splitNodeKeys.add(nk);
      }
    }

    // Регистрируем неразвилковые узлы
    for (const [nk, pos] of nodePosById.entries()) {
      if (splitNodeKeys.has(nk)) continue;
      const isFeed = !feedAdded;
      if (isFeed) feedAdded = true;
      wireNodes.push({
        id: nk,
        type: isFeed ? 'feed' : 'support',
        position: makePos(pos),
        suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
        feedZoneId,
        ...(isFeed
          ? {
              feedConfig: {
                substationId: 'tp_static_city',
                voltageV: 600,
                active: true
              }
            }
          : {})
      });
    }

    // Обычные перегонные рёбра (включая входящие в обычные узлы)
    const segEdgeIdByKey = new Map<string, string>();
    for (const s of uniqueDirSegs.values()) {
      if (splitNodeKeys.has(s.fromKey) || splitNodeKeys.has(s.toKey)) continue;
      const eid = pushWireEdge(
        s.fromKey,
        s.toKey,
        s.p1,
        s.p2,
        s.isReverse ? 'reverse' : 'forward'
      );
      segEdgeIdByKey.set(`${s.fromKey}->${s.toKey}`, eid);
    }

    // Обрабатываем развилки (перекрёстки со стрелками)
    for (const splitKey of splitNodeKeys) {
      const splitPos = nodePosById.get(splitKey)!;
      const ins = inByNode.get(splitKey) ?? [];
      const outs = outByNode.get(splitKey) ?? [];

      // Пред-узел слияния, если в развилку входит несколько рёбер
      let incomingEdgeId: string;
      const primaryIn = ins[0]!;
      const inDir = primaryIn.dir;

      if (ins.length === 1) {
        incomingEdgeId = pushWireEdge(
          primaryIn.fromKey,
          splitKey,
          primaryIn.p1,
          splitPos,
          primaryIn.isReverse ? 'reverse' : 'forward'
        );
      } else {
        const mergeOffset = Math.min(4.0, Math.min(...ins.map((i) => i.len * 0.4)));
        const mergePos: Vec2 = {
          x: splitPos.x - inDir.x * mergeOffset,
          z: splitPos.z - inDir.z * mergeOffset
        };
        const mergeId = `vp_merge_${wgNodeSeq++}`;
        wireNodes.push({
          id: mergeId,
          type: 'support',
          position: makePos(mergePos),
          suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
          feedZoneId
        });
        for (const inc of ins) {
          pushWireEdge(
            inc.fromKey,
            mergeId,
            inc.p1,
            mergePos,
            inc.isReverse ? 'reverse' : 'forward'
          );
        }
        incomingEdgeId = pushWireEdge(
          mergeId,
          splitKey,
          mergePos,
          splitPos,
          primaryIn.isReverse ? 'reverse' : 'forward'
        );
      }

      // Сортируем выходы: самый прямой — main, остальные — branch
      const sortedOuts = [...outs].sort((a, b) => {
        const dA = inDir.x * a.dir.x + inDir.z * a.dir.z;
        const dB = inDir.x * b.dir.x + inDir.z * b.dir.z;
        return dB - dA;
      });
      const mainOut = sortedOuts[0]!;
      const branchOut = sortedOuts[1]!;

      const ensureTargetId = (o: PathDirSeg): string => {
        if (!splitNodeKeys.has(o.toKey)) return o.toKey;
        // Если выход сразу упирается в другую развилку, создаём промежуточный support узел
        const midPos: Vec2 = {
          x: (splitPos.x + o.p2.x) * 0.5,
          z: (splitPos.z + o.p2.z) * 0.5
        };
        const midId = `vp_br_${wgNodeSeq++}`;
        wireNodes.push({
          id: midId,
          type: 'support',
          position: makePos(midPos),
          suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
          feedZoneId
        });
        return midId;
      };

      const mainTargetId = ensureTargetId(mainOut);
      const mainTargetPos = nodePosById.get(mainTargetId) ?? mainOut.p2;
      const mainEdgeId = pushWireEdge(
        splitKey,
        mainTargetId,
        splitPos,
        mainTargetPos,
        mainOut.isReverse ? 'reverse' : 'forward'
      );

      const branchTargetId = ensureTargetId(branchOut);
      const branchTargetPos = nodePosById.get(branchTargetId) ?? branchOut.p2;
      const branchEdgeId = pushWireEdge(
        splitKey,
        branchTargetId,
        splitPos,
        branchTargetPos,
        branchOut.isReverse ? 'reverse' : 'forward'
      );

      for (let extra = 2; extra < sortedOuts.length; extra++) {
        const eo = sortedOuts[extra]!;
        const eTgt = ensureTargetId(eo);
        pushWireEdge(
          splitKey,
          eTgt,
          splitPos,
          nodePosById.get(eTgt) ?? eo.p2,
          eo.isReverse ? 'reverse' : 'forward'
        );
      }

      const cross = inDir.x * branchOut.dir.z - inDir.z * branchOut.dir.x;
      const branchDirection: 'left' | 'right' = cross >= 0 ? 'right' : 'left';
      const lockDist = Math.max(0.8, Math.min(3.5, primaryIn.len * 0.35));

      wireNodes.push({
        id: splitKey,
        type: 'switch',
        position: makePos(splitPos),
        suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
        feedZoneId,
        switchConfig: {
          incomingEdgeId,
          mainEdgeId,
          branchEdgeId,
          branchDirection,
          mode: 'currentDraw',
          poweredBranch: 'main',
          lockDistanceM: lockDist
        }
      });

      switchMarkers.push({
        id: splitKey,
        x: splitPos.x,
        z: splitPos.z,
        yM: STATIC_CITY_WIRE_HEIGHT_M + 0.25,
        chunkX: chunkCoord(splitPos.x),
        chunkZ: chunkCoord(splitPos.z)
      });
    }
  } else {
    // Fallback для графов старого формата (только roads -> 2 полосы)
    for (const r of roadSegments) {
      const dx = r.x2 - r.x1;
      const dz = r.z2 - r.z1;
      const len = Math.hypot(dx, dz) || 1;
      const dirX = dx / len;
      const dirZ = dz / len;
      const rx = -dirZ;
      const rz = dirX;
      for (const dirKind of ['forward', 'reverse'] as const) {
        const sign = dirKind === 'forward' ? 1 : -1;
        const p1: Vec2 = {
          x: (dirKind === 'forward' ? r.x1 : r.x2) + rx * sign * STATIC_CITY_LANE_OFFSET_M,
          z: (dirKind === 'forward' ? r.z1 : r.z2) + rz * sign * STATIC_CITY_LANE_OFFSET_M
        };
        const p2: Vec2 = {
          x: (dirKind === 'forward' ? r.x2 : r.x1) + rx * sign * STATIC_CITY_LANE_OFFSET_M,
          z: (dirKind === 'forward' ? r.z2 : r.z1) + rz * sign * STATIC_CITY_LANE_OFFSET_M
        };
        const n1 = `fb_n_${wgNodeSeq++}`;
        const n2 = `fb_n_${wgNodeSeq++}`;
        const isFeed = !feedAdded;
        if (isFeed) feedAdded = true;
        wireNodes.push(
          {
            id: n1,
            type: isFeed ? 'feed' : 'support',
            position: makePos(p1),
            suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
            feedZoneId,
            ...(isFeed
              ? { feedConfig: { substationId: 'tp_static_city', voltageV: 600, active: true } }
              : {})
          },
          {
            id: n2,
            type: 'support',
            position: makePos(p2),
            suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
            feedZoneId
          }
        );
        pushWireEdge(n1, n2, p1, p2, dirKind);
      }
    }
  }

  const wireGraph: WireGraph = {
    id: 'wire-graph-static-city',
    version: '1.0',
    name: 'Контактная сеть (статичная карта 1:1)',
    coordinateConvention: {
      northAxis: '-Z',
      eastAxis: '+X',
      upAxis: '+Y',
      rightHandTraffic: true
    },
    feedZones: [
      {
        id: feedZoneId,
        substationId: 'tp_static_city',
        voltageV: 600,
        active: true
      }
    ],
    nodes: wireNodes,
    edges: wireEdges
  };

  const catenary = wireGraphToCatenaryConfig(wireGraph);

  // 3. Остановки (type: 'stop' | 'terminal') и депо (depot_2_candidate / depot_2_approx)
  const stopsPlacements: StaticStopPlacement[] = [];
  const stopsCfgList: Array<{
    id: string;
    name: string;
    position: { x: number; y: number; z: number };
    lengthM: number;
    side: 'right';
    forwardYawRad: number;
    waitingPassengers: number;
    alightRatio: number;
  }> = [];

  for (const n of raw.nodes) {
    if (n.type !== 'stop' && n.type !== 'terminal') continue;
    const { nearest } = getRoadEdgeClearance(n.x, n.z);
    let yaw = 0;
    if (nearest) {
      const dx = nearest.x2 - nearest.x1;
      const dz = nearest.z2 - nearest.z1;
      yaw = Math.atan2(-dx, -dz);
    }
    // Павильон (полуширина платформы 1.2 м) не должен стоять на проезжей части:
    // сдвигаем его за кромку асфальта с запасом 0.25 м вдоль нормали от осевой линии.
    let shelterX = n.x;
    let shelterZ = n.z;
    if (nearest) {
      const { cx: ccx, cz: ccz } = closestPointOnSegment(
        n.x,
        n.z,
        nearest.x1,
        nearest.z1,
        nearest.x2,
        nearest.z2
      );
      let nx = n.x - ccx;
      let nz = n.z - ccz;
      const nl = Math.hypot(nx, nz);
      if (nl < 1e-6) {
        const dx = nearest.x2 - nearest.x1;
        const dz = nearest.z2 - nearest.z1;
        const L = Math.hypot(dx, dz) || 1;
        nx = dz / L;
        nz = -dx / L;
      } else {
        nx /= nl;
        nz /= nl;
      }
      const current = getRoadEdgeClearance(n.x, n.z).clearanceM;
      const desired = 1.45; // полуширина платформы 1.2 м + запас 0.25 м от кромки
      if (current < desired) {
        // Спиральный поиск: от малых радиусов к большим, сначала в направлении
        // «от дороги» (нормаль от осевой), затем по кругу. Нужен первый просвет ≥ 0.9 м —
        // нормаль в конце сегмента часто смотрит в продолжение дороги, поэтому
        // одного сдвига вдоль нормали недостаточно.
        const prefAngle = Math.atan2(nz, nx);
        const radii = [1.6, 2.6, 3.6, 5.0, 6.5, 8.0, 9.5, 11.0, 12.5];
        let found = false;
        for (const radius of radii) {
          for (let k = 0; k < 16 && !found; k++) {
            const sign = k % 2 === 0 ? 1 : -1;
            const ang = prefAngle + sign * Math.ceil(k / 2) * (Math.PI / 8);
            const candX = n.x + Math.cos(ang) * radius;
            const candZ = n.z + Math.sin(ang) * radius;
            if (getRoadEdgeClearance(candX, candZ).clearanceM >= 0.9) {
              shelterX = candX;
              shelterZ = candZ;
              found = true;
            }
          }
          if (found) break;
        }
      }
    }
    const kind: 'stop' | 'terminal' = n.type === 'terminal' ? 'terminal' : 'stop';
    const label = n.name && n.name.trim().length > 0 ? n.name.trim() : 'Остановка';
    stopsPlacements.push({
      id: n.id,
      name: label,
      kind,
      x: n.x,
      z: n.z,
      shelterX,
      shelterZ,
      yawRad: yaw,
      routes: n.routes ?? [],
      chunkX: chunkCoord(n.x),
      chunkZ: chunkCoord(n.z)
    });
    stopsCfgList.push({
      id: n.id,
      name: label,
      position: { x: n.x, y: 0, z: n.z },
      lengthM: 18,
      side: 'right',
      forwardYawRad: yaw,
      waitingPassengers: kind === 'terminal' ? 12 : 6,
      alightRatio: kind === 'terminal' ? 1.0 : 0.35
    });
  }

  const stops: StopsConfig = {
    id: 'stops-static-city',
    passengerMassKgPerPerson: 75,
    boardingRatePerSec: 1.5,
    stops: stopsCfgList
  };

  const depotsPlacements: StaticDepotPlacement[] = [];
  const depotNode =
    raw.nodes.find(
      (n) => n.id === 'depot_2_approx' || n.id === 'depot_2_candidate' || n.type === 'depot'
    ) ?? null;

  let startPose = {
    x: 2982.43,
    z: -3874.15,
    yawRad: 0,
    depotName: 'Депо №2'
  };

  if (depotNode) {
    // Находим ближайший участок выделенной полосы из vehicle_paths (чтобы стартовать ровно под проводом!)
    let bestPathDist = Infinity;
    let bestPtX = depotNode.x;
    let bestPtZ = depotNode.z;
    let bestYaw = 0;
    let bestPerpX = 1;
    let bestPerpZ = 0;

    if (raw.vehicle_paths) {
      for (const vp of Object.values(raw.vehicle_paths)) {
        for (const block of vp.blocks) {
          for (let i = 0; i < block.length - 1; i++) {
            const [ax, az] = block[i]!;
            const [bx, bz] = block[i + 1]!;
            const d = Math.hypot(ax - depotNode.x, az - depotNode.z);
            if (d < bestPathDist) {
              bestPathDist = d;
              const dx = bx - ax;
              const dz = bz - az;
              const len = Math.hypot(dx, dz) || 1;
              bestPtX = ax + (dx / len) * Math.min(8, len * 0.25);
              bestPtZ = az + (dz / len) * Math.min(8, len * 0.25);
              bestYaw = Math.atan2(-dx, -dz);
              bestPerpX = -dz / len;
              bestPerpZ = dx / len;
            }
          }
        }
      }
    }

    const depotCenterX = depotNode.x + bestPerpX * 65;
    const depotCenterZ = depotNode.z + bestPerpZ * 65;
    depotsPlacements.push({
      id: depotNode.id,
      name: depotNode.name ?? 'Троллейбусное депо №2',
      x: depotCenterX,
      z: depotCenterZ,
      yawRad: bestYaw,
      radiusM: 50,
      chunkX: chunkCoord(depotCenterX),
      chunkZ: chunkCoord(depotCenterZ)
    });

    startPose = {
      x: Number(bestPtX.toFixed(2)),
      z: Number(bestPtZ.toFixed(2)),
      yawRad: bestYaw,
      depotName: depotNode.name ?? 'Депо №2'
    };
  }

  // 4. Опоры (poles из JSON): выталкиваем с асфальта на обочину и запоминаем
  // азимут кронштейна к центру дороги (чтобы кронштейны висели над проезжей частью).
  const poles: StaticPolePlacement[] = [];
  if (Array.isArray(raw.poles)) {
    for (const p of raw.poles) {
      let px = p.x;
      let pz = p.z;
      const clearance = getRoadEdgeClearance(px, pz);
      let yawRad = 0;
      if (clearance.nearest && clearance.clearanceM <= 30) {
        const seg = clearance.nearest;
        const { cx: ccx, cz: ccz } = closestPointOnSegment(
          px,
          pz,
          seg.x1,
          seg.z1,
          seg.x2,
          seg.z2
        );
        // Нормаль «от осевой к опоре»
        let nx = px - ccx;
        let nz = pz - ccz;
        const nl = Math.hypot(nx, nz);
        if (nl < 1e-6) {
          // Опора встала на осевую линию — берём правый нормальный вектор сегмента
          const dx = seg.x2 - seg.x1;
          const dz = seg.z2 - seg.z1;
          const L = Math.hypot(dx, dz) || 1;
          nx = dz / L;
          nz = -dx / L;
        } else {
          nx /= nl;
          nz /= nl;
        }
        // Выталкиваем с проезжей части: центр опоры минимум на 0.45 м за кромкой
        if (clearance.clearanceM < 0.35) {
          const target = seg.widthM * 0.5 + 0.45;
          px = ccx + nx * target;
          pz = ccz + nz * target;
          // Если на новом месте чужая дорога вплотную — такую опору не ставим
          if (getRoadEdgeClearance(px, pz).clearanceM < 0.25) continue;
        }
        // Кронштейн: от опоры к ближайшей точке осевой линии
        yawRad = Math.atan2(-(ccz - pz), ccx - px);
      }
      poles.push({
        x: px,
        z: pz,
        heightM: p.height ?? STATIC_CITY_WIRE_HEIGHT_M,
        yawRad,
        chunkX: chunkCoord(px),
        chunkZ: chunkCoord(pz)
      });
    }
  }

  // 5. Здания (OSM footprints из JSON с жёстким контролем ненаезда на асфальт, либо процедурные вдоль дорог)
  const buildings: StaticBuildingPlacement[] = [];
  let bldgSeq = 0;

  if (Array.isArray(raw.buildings) && raw.buildings.length > 0) {
    for (const bRaw of raw.buildings) {
      if (!bRaw.footprint || bRaw.footprint.length < 3) continue;
      const box = fitOrientedBoxFromFootprint(bRaw.footprint);
      // Проверяем, чтобы ни центр, ни одна из 4 угловых точек бокса, ни вершины footprint не заезжали на асфальт дорог
      let overlapsRoad = getRoadEdgeClearance(box.cx, box.cz).clearanceM < 1.0;
      if (!overlapsRoad) {
        for (const [vx, vz] of box.corners) {
          if (getRoadEdgeClearance(vx, vz).clearanceM < 0.8) {
            overlapsRoad = true;
            break;
          }
        }
      }
      if (!overlapsRoad) {
        for (const [vx, vz] of bRaw.footprint) {
          if (getRoadEdgeClearance(vx, vz).clearanceM < 0.5) {
            overlapsRoad = true;
            break;
          }
        }
      }
      if (overlapsRoad) continue;

      // Проверяем, чтобы здание не стояло внутри площадки депо
      let insideDepot = false;
      const halfDiag = Math.hypot(box.widthM, box.depthM) * 0.5;
      for (const d of depotsPlacements) {
        if (Math.hypot(box.cx - d.x, box.cz - d.z) < d.radiusM + halfDiag + 3) {
          insideDepot = true;
          break;
        }
      }
      if (insideDepot) continue;

      // Высота: из OSM (building:levels/height), иначе процедурная 9–17 м по следу здания
      const h = Math.max(4, bRaw.height_m ?? 9 + hash2D(box.cx + 7.3, box.cz - 4.1) * 8);
      const colorIdx = Math.floor(hash2D(box.cx, box.cz) * BUILDING_PALETTE.length);
      const roofIdx = Math.floor(hash2D(box.cz, box.cx) * ROOF_PALETTE.length);
      buildings.push({
        id: `osm_bldg_${bRaw.osm_way_id ?? bldgSeq++}`,
        x: box.cx,
        z: box.cz,
        yawRad: box.yawRad,
        widthM: box.widthM,
        depthM: box.depthM,
        heightM: h,
        floors: Math.max(1, Math.round(h / 3.1)),
        colorHex: BUILDING_PALETTE[colorIdx] ?? 0xd6cfc2,
        roofColorHex: ROOF_PALETTE[roofIdx] ?? 0x475569,
        chunkX: chunkCoord(box.cx),
        chunkZ: chunkCoord(box.cz)
      });
    }
  }

  // 6. Деревья вдоль дорог (строго за кромкой асфальта и вне зданий)
  // Проверка «вне зданий»: точка не должна попадать в ориентированный бокс здания
  // с запасом под крону.
  const treeClearOfBuildings = (tx: number, tz: number, margin: number): boolean => {
    for (const b of buildings) {
      const dx = tx - b.x;
      const dz = tz - b.z;
      const c = Math.cos(b.yawRad);
      const s = Math.sin(b.yawRad);
      // Обратное преобразование для rotation.y = yaw (см. phase-26 тест по углам бокса)
      const hx = c * dx - s * dz;
      const hz = s * dx + c * dz;
      if (Math.abs(hx) < b.widthM * 0.5 + margin && Math.abs(hz) < b.depthM * 0.5 + margin) {
        return false;
      }
    }
    return true;
  };

  const trees: StaticTreePlacement[] = [];
  let treeSeq = 0;
  for (let rIdx = 0; rIdx < roadSegments.length; rIdx++) {
    const r = roadSegments[rIdx]!;
    if (r.lengthM < 18) continue;
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const ux = dx / r.lengthM;
    const uz = dz / r.lengthM;
    const rx = -uz;
    const rz = ux;
    const steps = Math.max(1, Math.floor(r.lengthM / 36));
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps;
      const bx = r.x1 + dx * t;
      const bz = r.z1 + dz * t;
      for (const sideSign of [-1, 1] as const) {
        const seed = hash2D(bx * 0.11 + sideSign * 5, bz * 0.17 + rIdx);
        if (seed >= 0.65) continue;
        const offset = r.widthM * 0.5 + 2.4 + seed * 1.4;
        const tx = bx + rx * sideSign * offset;
        const tz = bz + rz * sideSign * offset;
        if (
          getRoadEdgeClearance(tx, tz).clearanceM >= 2.0 &&
          treeClearOfBuildings(tx, tz, 2.6)
        ) {
          trees.push({
            id: `sc_tree_${treeSeq++}`,
            x: tx,
            z: tz,
            heightM: 5.5 + hash2D(tx, tz) * 4.0,
            crownRadiusM: 1.9 + hash2D(tz, tx) * 1.1,
            chunkX: chunkCoord(tx),
            chunkZ: chunkCoord(tz)
          });
        }
      }
    }
  }

  // 6.1 Тротуары, газоны и кромочная линия вдоль дорог (с разрывами на перекрёстках)
  const overlays: StaticRoadOverlayPlacement[] = [];
  // Просвет до ЧУЖИХ дорог (своя не учитывается — полосы идут внутри неё)
  const otherRoadClearance = (px: number, pz: number, excludeId: string): number => {
    const gx = Math.floor(px / ROAD_GRID_CELL);
    const gz = Math.floor(pz / ROAD_GRID_CELL);
    let min = Infinity;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = roadGrid.get(`${gx + ox},${gz + oz}`);
        if (!list) continue;
        for (const rr of list) {
          if (rr.id === excludeId) continue;
          const d = Math.sqrt(pointToSegmentDistSq(px, pz, rr.x1, rr.z1, rr.x2, rr.z2));
          const c = d - rr.widthM * 0.5;
          if (c < min) min = c;
        }
      }
    }
    return min;
  };

  const OVERLAY_KINDS = [
    { kind: 'edge' as const, offsetFromEdge: -0.075, widthM: 0.15 },
    { kind: 'walk' as const, offsetFromEdge: 0.8, widthM: 1.6 },
    { kind: 'grass' as const, offsetFromEdge: 2.35, widthM: 1.5 }
  ];
  const OVERLAY_STEP_M = 2.5;

  for (const r of roadSegments) {
    if (r.lengthM < 6) continue;
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const ux = dx / r.lengthM;
    const uz = dz / r.lengthM;
    const rx = -uz;
    const rz = ux;
    const hw = r.widthM * 0.5;
    const steps = Math.max(2, Math.ceil(r.lengthM / OVERLAY_STEP_M));
    const halfT = 0.5 / steps;

    for (const sideSign of [-1, 1] as const) {
      for (const kd of OVERLAY_KINDS) {
        const off = (hw + kd.offsetFromEdge) * sideSign;
        // Пробег по t: склейка соседних образцов, разрывы там, где чужая дорога близко
        let runStartT = -1;
        const pointAt = (t: number): [number, number] => [
          r.x1 + dx * t + rx * off,
          r.z1 + dz * t + rz * off
        ];
        const flushRun = (tEnd: number): void => {
          if (runStartT < 0) return;
          const t0 = Math.max(0, runStartT - halfT);
          const t1 = Math.min(1, tEnd + halfT);
          runStartT = -1;
          if ((t1 - t0) * r.lengthM < 2.5) return;
          const [ax, az] = pointAt(t0);
          const [bx, bz] = pointAt(t1);
          const mx = (ax + bx) * 0.5;
          const mz = (az + bz) * 0.5;
          overlays.push({
            kind: kd.kind,
            x1: ax,
            z1: az,
            x2: bx,
            z2: bz,
            widthM: kd.widthM,
            chunkX: chunkCoord(mx),
            chunkZ: chunkCoord(mz)
          });
        };
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const [px, pz] = pointAt(t);
          const ok = otherRoadClearance(px, pz, r.id) >= 0.4;
          if (ok && runStartT < 0) runStartT = t;
          // Граница прогона — между последним прошедшим и первым отказавшим
          // сэмплом: полоса не заходит в запретную зону (flushRun добавляет halfT).
          if (!ok && runStartT >= 0) flushRun(t - 2 * halfT);
        }
        if (runStartT >= 0) flushRun(1);
      }
    }
  }

  // 6.2 Пешеходные переходы («зебры») на подходах к перекрёсткам (степень узла ≥ 3)
  const crosswalks: StaticCrosswalkPlacement[] = [];
  if (hasCorridorFormat && raw.road_corridors) {
    const junctionDeg = new Map<string, number>();
    const junctionPos = new Map<string, { x: number; z: number }>();
    for (const rc of raw.road_corridors) {
      for (const [jid, jx, jz] of [
        [rc.from, rc.x1, rc.z1],
        [rc.to, rc.x2, rc.z2]
      ] as const) {
        if (!jid) continue;
        junctionDeg.set(jid, (junctionDeg.get(jid) ?? 0) + 1);
        if (!junctionPos.has(jid)) junctionPos.set(jid, { x: jx, z: jz });
      }
    }
    for (const rc of raw.road_corridors) {
      const lanes = rc.rendered_lanes ?? 6;
      const laneW = rc.lane_width_m ?? 3.5;
      const widthM = Math.max(6.0, lanes * laneW);
      for (const end of ['from', 'to'] as const) {
        const jid = end === 'from' ? rc.from : rc.to;
        if (!jid || (junctionDeg.get(jid) ?? 0) < 3) continue;
        const jp = junctionPos.get(jid)!;
        const ex = end === 'from' ? rc.x2 : rc.x1;
        const ez = end === 'from' ? rc.z2 : rc.z1;
        const dx = ex - jp.x;
        const dz = ez - jp.z;
        const len = Math.hypot(dx, dz);
        if (len < 7) continue; // слишком короткий подход — зебра не поместится
        const ux = dx / len;
        const uz = dz / len;
        // Центр полосы перехода в 2.2 м от стыка (полоса 4.0 м вдоль оси дороги)
        const cx = jp.x + ux * 2.2;
        const cz = jp.z + uz * 2.2;
        crosswalks.push({
          x: cx,
          z: cz,
          yawRad: Math.atan2(-ux, -uz),
          widthM: widthM - 0.6,
          depthM: 4.0,
          chunkX: chunkCoord(cx),
          chunkZ: chunkCoord(cz)
        });
      }
    }
  }

  // 6.3 Кусты на газонной полосе (за тротуаром, вне асфальта и зданий)
  const bushes: StaticBushPlacement[] = [];
  let bushSeq = 0;
  for (let rIdx = 0; rIdx < roadSegments.length; rIdx++) {
    const r = roadSegments[rIdx]!;
    if (r.lengthM < 18) continue;
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const ux = dx / r.lengthM;
    const uz = dz / r.lengthM;
    const rx = -uz;
    const rz = ux;
    const hw = r.widthM * 0.5;
    const steps = Math.max(1, Math.floor(r.lengthM / 14));
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps;
      const bx = r.x1 + dx * t;
      const bz = r.z1 + dz * t;
      for (const sideSign of [-1, 1] as const) {
        const seed = hash2D(bx * 0.23 + sideSign * 11, bz * 0.19 - rIdx);
        if (seed >= 0.5) continue;
        const offset = hw + 1.7 + hash2D(bz, bx + sideSign) * 1.1;
        const tx = bx + rx * sideSign * offset;
        const tz = bz + rz * sideSign * offset;
        if (getRoadEdgeClearance(tx, tz).clearanceM < 1.3) continue;
        if (!treeClearOfBuildings(tx, tz, 1.0)) continue;
        bushes.push({
          id: `sc_bush_${bushSeq++}`,
          x: tx,
          z: tz,
          radiusM: 0.45 + hash2D(tx + 3, tz - 3) * 0.45,
          heightM: 0.55 + hash2D(tz + 5, tx + 5) * 0.5,
          chunkX: chunkCoord(tx),
          chunkZ: chunkCoord(tz)
        });
      }
    }
  }

  // 7. Группировка по чанкам 200x200 м
  const chunks = new Map<string, StaticCityChunkBucket>();
  const getOrCreateChunk = (cx: number, cz: number): StaticCityChunkBucket => {
    const k = chunkKey(cx, cz);
    let bucket = chunks.get(k);
    if (!bucket) {
      bucket = {
        key: k,
        chunkX: cx,
        chunkZ: cz,
        roads: [],
        wires: [],
        switches: [],
        poles: [],
        buildings: [],
        trees: [],
        bushes: [],
        stops: [],
        depots: [],
        overlays: [],
        crosswalks: []
      };
      chunks.set(k, bucket);
    }
    return bucket;
  };

  for (const r of roadSegments) getOrCreateChunk(r.chunkX, r.chunkZ).roads.push(r);
  for (const w of wireLines) getOrCreateChunk(w.chunkX, w.chunkZ).wires.push(w);
  for (const sw of switchMarkers) getOrCreateChunk(sw.chunkX, sw.chunkZ).switches.push(sw);
  for (const p of poles) getOrCreateChunk(p.chunkX, p.chunkZ).poles.push(p);
  for (const b of buildings) getOrCreateChunk(b.chunkX, b.chunkZ).buildings.push(b);
  for (const t of trees) getOrCreateChunk(t.chunkX, t.chunkZ).trees.push(t);
  for (const b of bushes) getOrCreateChunk(b.chunkX, b.chunkZ).bushes.push(b);
  for (const o of overlays) getOrCreateChunk(o.chunkX, o.chunkZ).overlays.push(o);
  for (const c of crosswalks) getOrCreateChunk(c.chunkX, c.chunkZ).crosswalks.push(c);
  for (const st of stopsPlacements) getOrCreateChunk(st.chunkX, st.chunkZ).stops.push(st);
  for (const dp of depotsPlacements) getOrCreateChunk(dp.chunkX, dp.chunkZ).depots.push(dp);

  // 8. Маршруты
  const routes: Record<string, RouteConfig> = {};
  const validStopIds = new Set(stopsCfgList.map((s) => s.id));
  for (const [routeId, rawRoute] of Object.entries(raw.routes)) {
    const filteredStops = (rawRoute.stops ?? []).filter((sid) => validStopIds.has(sid));
    if (filteredStops.length >= 2) {
      routes[routeId] = {
        id: routeId,
        name: rawRoute.name,
        terminalStopId: filteredStops[filteredStops.length - 1]!,
        stops: filteredStops.map((stopId, idx) => ({
          stopId,
          scheduledTimeSec: (idx + 1) * 90,
          toleranceSec: 45
        }))
      };
    }
  }

  const cityMapCompat: CityMapConfig = {
    version: '1.0',
    id: 'static-city-chelyabinsk',
    name: 'Челябинск (статичная карта 1:1)',
    groundY: 0,
    boundsM: {
      width: Math.max(1000, bounds.maxX - bounds.minX),
      depth: Math.max(1000, bounds.maxZ - bounds.minZ)
    },
    wireLaneOffsetM: STATIC_CITY_LANE_OFFSET_M,
    wireHeightM: STATIC_CITY_WIRE_HEIGHT_M,
    zones: [],
    depots: depotsPlacements.map((d) => ({
      id: d.id,
      name: d.name,
      position: { x: d.x, z: d.z },
      radius: d.radiusM
    })),
    roads: [],
    stops: []
  };

  return {
    world: {
      chunkSizeM: STATIC_CITY_CHUNK_SIZE_M,
      roadWidthM: STATIC_CITY_ROAD_WIDTH_M,
      wireHeightM: STATIC_CITY_WIRE_HEIGHT_M,
      bounds,
      roads: roadSegments,
      wires: wireLines,
      buildings,
      trees,
      bushes,
      poles,
      stops: stopsPlacements,
      depots: depotsPlacements,
      overlays,
      crosswalks,
      chunks
    },
    wireGraph,
    catenary,
    stops,
    routes,
    cityMapCompat,
    startPose
  };
}
