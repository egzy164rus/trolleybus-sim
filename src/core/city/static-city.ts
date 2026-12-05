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
  StaticCityBounds,
  StaticCityChunkBucket,
  StaticCityJson,
  StaticCityNodeRaw,
  StaticCityWorldData,
  StaticDepotPlacement,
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
export const STATIC_CITY_WIRE_HEIGHT_M = 5.7;
export const STATIC_CITY_WIRE_SPACING_M = 0.6;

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

const BUILDING_PALETTE = [
  0xd6cfc2, 0xc9b9a6, 0xbec7d5, 0xd8c3b8, 0xc7d1c4, 0xd4d4d8, 0xcbb79f
];
const ROOF_PALETTE = [0x475569, 0x64748b, 0x7c2d12, 0x3f4c5e];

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

  // 1. Дедуплицируем дорожные/проводные рёбра (исключая технические коннекторы к платформам)
  interface RawPair {
    fromId: string;
    toId: string;
    hasWire: boolean;
  }
  const uniquePairs = new Map<string, RawPair>();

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

  // 2. Разбиваем длинные (> 100 м) прямые рёбра на подсегменты строго на той же прямой,
  // чтобы каждый кусок целиком жил внутри чанков 200x200 м без пропусков.
  const subVertices = new Map<string, Vec2>();
  for (const n of raw.nodes) {
    subVertices.set(n.id, { x: n.x, z: n.z });
  }

  const roadSegments: StaticRoadSegment[] = [];
  const adjacency = new Map<string, Set<string>>();
  const addAdj = (u: string, v: string): void => {
    let su = adjacency.get(u);
    if (!su) {
      su = new Set();
      adjacency.set(u, su);
    }
    su.add(v);
  };

  let segSeq = 0;
  let subNodeSeq = 0;

  for (const pair of uniquePairs.values()) {
    const a = nodeMap.get(pair.fromId)!;
    const b = nodeMap.get(pair.toId)!;
    const totalLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (totalLen < 0.25) continue;

    const pieces = Math.max(1, Math.ceil(totalLen / 100));
    let prevId = pair.fromId;
    let prevPos: Vec2 = { x: a.x, z: a.z };

    for (let k = 1; k <= pieces; k++) {
      const nextId =
        k === pieces ? pair.toId : `sc_sub_${subNodeSeq++}`;
      const t = k / pieces;
      const nextPos: Vec2 =
        k === pieces
          ? { x: b.x, z: b.z }
          : {
              x: a.x + (b.x - a.x) * t,
              z: a.z + (b.z - a.z) * t
            };
      if (k < pieces) {
        subVertices.set(nextId, nextPos);
      }

      const len = Math.hypot(nextPos.x - prevPos.x, nextPos.z - prevPos.z);
      const midX = (prevPos.x + nextPos.x) * 0.5;
      const midZ = (prevPos.z + nextPos.z) * 0.5;

      roadSegments.push({
        id: `sc_road_${segSeq++}`,
        fromId: prevId,
        toId: nextId,
        x1: prevPos.x,
        z1: prevPos.z,
        x2: nextPos.x,
        z2: nextPos.z,
        lengthM: len,
        widthM: STATIC_CITY_ROAD_WIDTH_M,
        hasWire: pair.hasWire,
        chunkX: chunkCoord(midX),
        chunkZ: chunkCoord(midZ)
      });
      addAdj(prevId, nextId);
      addAdj(nextId, prevId);

      prevId = nextId;
      prevPos = nextPos;
    }
  }

  // Пространственная сетка дорог (ячейка 50 м) для мгновенной проверки клиренса зданий, деревьев и остановок
  const ROAD_GRID_CELL = 50;
  const roadGrid = new Map<string, StaticRoadSegment[]>();
  for (const r of roadSegments) {
    const pad = STATIC_CITY_ROAD_WIDTH_M + 35;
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

  const getMinRoadDistSq = (px: number, pz: number): { distSq: number; nearest: StaticRoadSegment | null } => {
    const gx = Math.floor(px / ROAD_GRID_CELL);
    const gz = Math.floor(pz / ROAD_GRID_CELL);
    let bestSq = Infinity;
    let nearest: StaticRoadSegment | null = null;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = roadGrid.get(`${gx + ox},${gz + oz}`);
        if (!list) continue;
        for (const r of list) {
          const dSq = pointToSegmentDistSq(px, pz, r.x1, r.z1, r.x2, r.z2);
          if (dSq < bestSq) {
            bestSq = dSq;
            nearest = r;
          }
        }
      }
    }
    return { distSq: bestSq, nearest };
  };

  // 3. Построение двусторонней контактной сети (WireGraph) со стрелками на перекрёстках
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

  // Для каждой направленной полосы (u -> v) храним входной и выходной узел на правой полосе (+right * LANE_OFFSET_M)
  interface DirectedLane {
    readonly key: string;
    readonly u: string;
    readonly v: string;
    readonly dir: Vec2;
    readonly right: Vec2;
    readonly startPos: Vec2;
    readonly endPos: Vec2;
    readonly entryNodeId: string;
    readonly preEndNodeId: string;
    readonly preEndPos: Vec2;
  }

  const directedLanes = new Map<string, DirectedLane>();
  const incomingByNode = new Map<string, DirectedLane[]>();
  const outgoingByNode = new Map<string, DirectedLane[]>();
  let wgNodeSeq = 0;
  let wgEdgeSeq = 0;
  let feedAdded = false;

  const pushLane = (u: string, v: string, pU: Vec2, pV: Vec2, dir: Vec2, directionKind: 'forward' | 'reverse'): void => {
    const right: Vec2 = { x: -dir.z, z: dir.x };
    const len = Math.hypot(pV.x - pU.x, pV.z - pU.z);
    const trim = Math.min(len * 0.2, 4.5);
    const startPos: Vec2 = {
      x: pU.x + dir.x * trim + right.x * STATIC_CITY_LANE_OFFSET_M,
      z: pU.z + dir.z * trim + right.z * STATIC_CITY_LANE_OFFSET_M
    };
    const endPos: Vec2 = {
      x: pV.x - dir.x * trim + right.x * STATIC_CITY_LANE_OFFSET_M,
      z: pV.z - dir.z * trim + right.z * STATIC_CITY_LANE_OFFSET_M
    };

    const bodyLen = Math.max(0.5, Math.hypot(endPos.x - startPos.x, endPos.z - startPos.z));
    const vDegree = adjacency.get(v)?.size ?? 1;
    const guideBack = vDegree >= 3 ? Math.min(bodyLen * 0.4, 9.5) : 0;
    const preEndPos: Vec2 =
      guideBack > 0.5
        ? {
            x: endPos.x - dir.x * guideBack,
            z: endPos.z - dir.z * guideBack
          }
        : endPos;

    const entryNodeId = `wn_in_${wgNodeSeq++}`;
    const preEndNodeId = guideBack > 0.5 ? `wn_pre_${wgNodeSeq++}` : `wn_end_${wgNodeSeq++}`;

    const isFeed = !feedAdded;
    if (isFeed) feedAdded = true;

    wireNodes.push({
      id: entryNodeId,
      type: isFeed ? 'feed' : 'support',
      position: makePos(startPos),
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

    wireNodes.push({
      id: preEndNodeId,
      type: 'support',
      position: makePos(preEndPos),
      suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
      feedZoneId
    });

    // Строго прямая линия от узла к узлу
    wireEdges.push({
      id: `we_${wgEdgeSeq++}`,
      type: 'contact',
      fromNodeId: entryNodeId,
      toNodeId: preEndNodeId,
      feedZoneId,
      wireSpacingM: STATIC_CITY_WIRE_SPACING_M,
      startHeightM: STATIC_CITY_WIRE_HEIGHT_M,
      endHeightM: STATIC_CITY_WIRE_HEIGHT_M,
      sagM: 0,
      zigzag: { amplitudeM: 0, periodM: 1, phaseRad: 0 }
    });

    const midX = (startPos.x + preEndPos.x) * 0.5;
    const midZ = (startPos.z + preEndPos.z) * 0.5;
    wireLines.push({
      id: `wl_${directionKind}_${wgEdgeSeq}`,
      x1: startPos.x,
      z1: startPos.z,
      x2: preEndPos.x,
      z2: preEndPos.z,
      yM: STATIC_CITY_WIRE_HEIGHT_M,
      wireSpacingM: STATIC_CITY_WIRE_SPACING_M,
      direction: directionKind,
      chunkX: chunkCoord(midX),
      chunkZ: chunkCoord(midZ)
    });

    const lane: DirectedLane = {
      key: `${u}->${v}`,
      u,
      v,
      dir,
      right,
      startPos,
      endPos,
      entryNodeId,
      preEndNodeId,
      preEndPos
    };
    directedLanes.set(lane.key, lane);

    let inArr = incomingByNode.get(v);
    if (!inArr) {
      inArr = [];
      incomingByNode.set(v, inArr);
    }
    inArr.push(lane);

    let outArr = outgoingByNode.get(u);
    if (!outArr) {
      outArr = [];
      outgoingByNode.set(u, outArr);
    }
    outArr.push(lane);
  };

  for (const r of roadSegments) {
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const len = Math.hypot(dx, dz) || 1;
    const fwdDir: Vec2 = { x: dx / len, z: dz / len };
    const revDir: Vec2 = { x: -dx / len, z: -dz / len };

    pushLane(r.fromId, r.toId, { x: r.x1, z: r.z1 }, { x: r.x2, z: r.z2 }, fwdDir, 'forward');
    pushLane(r.toId, r.fromId, { x: r.x2, z: r.z2 }, { x: r.x1, z: r.z1 }, revDir, 'reverse');
  }

  // Соединяем перекрёстки и создаём стрелки (switch) там, где 2+ исходящих направлений
  const addConnectorEdge = (fromId: string, toId: string, a: Vec2, b: Vec2, dir: 'forward' | 'reverse' = 'forward'): string => {
    const eid = `we_conn_${wgEdgeSeq++}`;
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
      id: `wl_conn_${wgEdgeSeq}`,
      x1: a.x,
      z1: a.z,
      x2: b.x,
      z2: b.z,
      yM: STATIC_CITY_WIRE_HEIGHT_M,
      wireSpacingM: STATIC_CITY_WIRE_SPACING_M,
      direction: dir,
      chunkX: chunkCoord(mx),
      chunkZ: chunkCoord(mz)
    });
    return eid;
  };

  for (const [nodeId, inLanes] of incomingByNode.entries()) {
    const allOut = outgoingByNode.get(nodeId) ?? [];
    if (allOut.length === 0) continue;

    for (const inLane of inLanes) {
      const nonUturn = allOut.filter((o) => o.v !== inLane.u);
      let candidates = nonUturn.length > 0 ? nonUturn : allOut;

      // Сортируем по прямолинейности (самый прямой путь -> main)
      candidates = [...candidates].sort((a, b) => {
        const dotA = inLane.dir.x * a.dir.x + inLane.dir.z * a.dir.z;
        const dotB = inLane.dir.x * b.dir.x + inLane.dir.z * b.dir.z;
        return dotB - dotA;
      });

      if (candidates.length === 1) {
        const target = candidates[0]!;
        addConnectorEdge(inLane.preEndNodeId, target.entryNodeId, inLane.preEndPos, target.startPos);
        continue;
      }

      // 2+ выхода -> создаём стрелки (switch) на перекрёстке
      const splitDist = Math.hypot(
        inLane.endPos.x - inLane.preEndPos.x,
        inLane.endPos.z - inLane.preEndPos.z
      );
      if (splitDist < 1.0) {
        // Слишком короткий подвод: делаем простой прямой переход в основной выход + переключение на ответвления
        const targetMain = candidates[0]!;
        addConnectorEdge(inLane.preEndNodeId, targetMain.entryNodeId, inLane.preEndPos, targetMain.startPos);
        continue;
      }

      const numSwitches = candidates.length - 1;
      let prevNodeId = inLane.preEndNodeId;
      let prevPos = inLane.preEndPos;

      for (let sIdx = 0; sIdx < numSwitches; sIdx++) {
        const t = (sIdx + 1) / (numSwitches + 0.35);
        const swPos: Vec2 = {
          x: inLane.preEndPos.x + (inLane.endPos.x - inLane.preEndPos.x) * t,
          z: inLane.preEndPos.z + (inLane.endPos.z - inLane.preEndPos.z) * t
        };
        const branchTarget = candidates[sIdx + 1]!;
        const cross = inLane.dir.x * branchTarget.dir.z - inLane.dir.z * branchTarget.dir.x;
        const branchDirection: 'left' | 'right' = cross >= 0 ? 'right' : 'left';

        const swId = `wn_sw_${wgNodeSeq++}`;
        const approachEid = addConnectorEdge(prevNodeId, swId, prevPos, swPos);

        const branchEid = addConnectorEdge(swId, branchTarget.entryNodeId, swPos, branchTarget.startPos);
        let mainEid: string;
        if (sIdx === numSwitches - 1) {
          const mainTarget = candidates[0]!;
          mainEid = addConnectorEdge(swId, mainTarget.entryNodeId, swPos, mainTarget.startPos);
        } else {
          const bridgePos: Vec2 = {
            x: swPos.x + (inLane.endPos.x - swPos.x) * 0.45,
            z: swPos.z + (inLane.endPos.z - swPos.z) * 0.45
          };
          const bridgeId = `wn_sw_br_${wgNodeSeq++}`;
          wireNodes.push({
            id: bridgeId,
            type: 'support',
            position: makePos(bridgePos),
            suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
            feedZoneId
          });
          mainEid = addConnectorEdge(swId, bridgeId, swPos, bridgePos);
          prevNodeId = bridgeId;
          prevPos = bridgePos;
        }

        const lockDist = Math.max(0.8, Math.min(3.5, splitDist * 0.45));
        wireNodes.push({
          id: swId,
          type: 'switch',
          position: makePos(swPos),
          suspensionHeightM: STATIC_CITY_WIRE_HEIGHT_M,
          feedZoneId,
          switchConfig: {
            incomingEdgeId: approachEid,
            mainEdgeId: mainEid,
            branchEdgeId: branchEid,
            branchDirection,
            mode: 'currentDraw',
            poweredBranch: 'main',
            lockDistanceM: lockDist
          }
        });

        switchMarkers.push({
          id: swId,
          x: swPos.x,
          z: swPos.z,
          yM: STATIC_CITY_WIRE_HEIGHT_M + 0.25,
          chunkX: chunkCoord(swPos.x),
          chunkZ: chunkCoord(swPos.z)
        });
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

  // 4. Остановки (type: 'stop' | 'terminal') и депо (depot_2_candidate / depot_2_approx)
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
    const { nearest } = getMinRoadDistSq(n.x, n.z);
    let yaw = 0;
    if (nearest) {
      const dx = nearest.x2 - nearest.x1;
      const dz = nearest.z2 - nearest.z1;
      yaw = Math.atan2(-dx, -dz);
    }
    const kind: 'stop' | 'terminal' = n.type === 'terminal' ? 'terminal' : 'stop';
    const label = n.name && n.name.trim().length > 0 ? n.name.trim() : 'Остановка';
    stopsPlacements.push({
      id: n.id,
      name: label,
      kind,
      x: n.x,
      z: n.z,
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
    x: 2986.41,
    z: -3874.18,
    yawRad: 0,
    depotName: 'Депо №2'
  };

  if (depotNode) {
    const { nearest } = getMinRoadDistSq(depotNode.x, depotNode.z);
    let roadYaw = 0;
    let perpX = 1;
    let perpZ = 0;
    let startX = depotNode.x;
    let startZ = depotNode.z;

    if (nearest) {
      const dx = nearest.x2 - nearest.x1;
      const dz = nearest.z2 - nearest.z1;
      const len = Math.hypot(dx, dz) || 1;
      const dirX = dx / len;
      const dirZ = dz / len;
      const rightX = -dirZ;
      const rightZ = dirX;
      roadYaw = Math.atan2(-dx, -dz);

      // Ставим центр территории депо с ангарами сбоку от дороги (сдвиг 58 м в сторону от полосы),
      // чтобы ангары не перекрывали дорогу, а троллейбус стартовал ровно под проводом правой полосы!
      perpX = rightX;
      perpZ = rightZ;
      const mx = (nearest.x1 + nearest.x2) * 0.5;
      const mz = (nearest.z1 + nearest.z2) * 0.5;
      startX = mx + rightX * STATIC_CITY_LANE_OFFSET_M;
      startZ = mz + rightZ * STATIC_CITY_LANE_OFFSET_M;
    }

    const depotCenterX = depotNode.x + perpX * 58;
    const depotCenterZ = depotNode.z + perpZ * 58;
    depotsPlacements.push({
      id: depotNode.id,
      name: depotNode.name ?? 'Троллейбусное депо №2',
      x: depotCenterX,
      z: depotCenterZ,
      yawRad: roadYaw,
      radiusM: 52,
      chunkX: chunkCoord(depotCenterX),
      chunkZ: chunkCoord(depotCenterZ)
    });

    startPose = {
      x: Number(startX.toFixed(2)),
      z: Number(startZ.toFixed(2)),
      yawRad: roadYaw,
      depotName: depotNode.name ?? 'Депо №2'
    };
  }

  // 5. Здания и деревья строго вдоль дорог — с проверкой клиренса от ВСЕХ дорог, остановок и депо
  const buildings: StaticBuildingPlacement[] = [];
  const trees: StaticTreePlacement[] = [];
  const buildingGrid = new Map<string, StaticBuildingPlacement[]>();
  const BLDG_CELL = 40;
  let bldgSeq = 0;
  let treeSeq = 0;

  const canPlaceBuilding = (cx: number, cz: number, halfDiag: number): boolean => {
    const minAllowedRoadSq = Math.pow(STATIC_CITY_HALF_ROAD_M + 2.8 + halfDiag, 2);
    const { distSq } = getMinRoadDistSq(cx, cz);
    if (distSq < minAllowedRoadSq) return false;

    for (const d of depotsPlacements) {
      if (Math.hypot(cx - d.x, cz - d.z) < d.radiusM + halfDiag + 4) return false;
    }

    const gx = Math.floor(cx / BLDG_CELL);
    const gz = Math.floor(cz / BLDG_CELL);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = buildingGrid.get(`${gx + ox},${gz + oz}`);
        if (!list) continue;
        for (const other of list) {
          const otherDiag = Math.hypot(other.widthM, other.depthM) * 0.5;
          const minSep = halfDiag + otherDiag + 2.5;
          const dx = cx - other.x;
          const dz = cz - other.z;
          if (dx * dx + dz * dz < minSep * minSep) return false;
        }
      }
    }
    return true;
  };

  for (let rIdx = 0; rIdx < roadSegments.length; rIdx++) {
    const r = roadSegments[rIdx]!;
    if (r.lengthM < 14) continue;
    const dx = r.x2 - r.x1;
    const dz = r.z2 - r.z1;
    const ux = dx / r.lengthM;
    const uz = dz / r.lengthM;
    const rx = -uz;
    const rz = ux;
    const roadYaw = Math.atan2(-ux, -uz);

    const steps = Math.max(1, Math.floor(r.lengthM / 30));
    for (let s = 0; s < steps; s++) {
      const alongT = (s + 0.5) / steps;
      const baseX = r.x1 + dx * alongT;
      const baseZ = r.z1 + dz * alongT;

      for (const sideSign of [-1, 1] as const) {
        const seed = hash2D(baseX * 0.13 + sideSign * 7, baseZ * 0.17 + rIdx);
        // Дерево ближе к обочине (без наезда на асфальт)
        if (seed < 0.72) {
          const treeOffset = STATIC_CITY_HALF_ROAD_M + 2.6 + seed * 1.4;
          const tx = baseX + rx * sideSign * treeOffset;
          const tz = baseZ + rz * sideSign * treeOffset;
          const minTreeRoadSq = Math.pow(STATIC_CITY_HALF_ROAD_M + 2.0, 2);
          if (getMinRoadDistSq(tx, tz).distSq >= minTreeRoadSq) {
            trees.push({
              id: `sc_tree_${treeSeq++}`,
              x: tx,
              z: tz,
              heightM: 5.5 + hash2D(tx, tz) * 4.0,
              crownRadiusM: 1.9 + hash2D(tz, tx) * 1.2,
              chunkX: chunkCoord(tx),
              chunkZ: chunkCoord(tz)
            });
          }
        }

        // Дом за тротуаром
        if (seed > 0.18) {
          const w = 13 + Math.floor(hash2D(baseX, s * 3.1) * 10);
          const d = 10 + Math.floor(hash2D(baseZ, s * 5.7) * 6);
          const floors = 3 + Math.floor(hash2D(baseX + sideSign, baseZ) * 8);
          const h = floors * 3.1;
          const halfDiag = Math.hypot(w, d) * 0.5;
          const bOffset = STATIC_CITY_HALF_ROAD_M + 6.5 + halfDiag + seed * 4.5;
          const bx = baseX + rx * sideSign * bOffset;
          const bz = baseZ + rz * sideSign * bOffset;

          if (canPlaceBuilding(bx, bz, halfDiag)) {
            const colorIdx = Math.floor(hash2D(bx, bz) * BUILDING_PALETTE.length);
            const roofIdx = Math.floor(hash2D(bz, bx) * ROOF_PALETTE.length);
            const bldg: StaticBuildingPlacement = {
              id: `sc_bldg_${bldgSeq++}`,
              x: bx,
              z: bz,
              yawRad: roadYaw,
              widthM: w,
              depthM: d,
              heightM: h,
              floors,
              colorHex: BUILDING_PALETTE[colorIdx] ?? 0xd6cfc2,
              roofColorHex: ROOF_PALETTE[roofIdx] ?? 0x475569,
              chunkX: chunkCoord(bx),
              chunkZ: chunkCoord(bz)
            };
            buildings.push(bldg);
            const gx = Math.floor(bx / BLDG_CELL);
            const gz = Math.floor(bz / BLDG_CELL);
            const gk = `${gx},${gz}`;
            let arr = buildingGrid.get(gk);
            if (!arr) {
              arr = [];
              buildingGrid.set(gk, arr);
            }
            arr.push(bldg);
          }
        }
      }
    }
  }

  // 6. Группировка всех объектов по чанкам 200x200 м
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
        buildings: [],
        trees: [],
        stops: [],
        depots: []
      };
      chunks.set(k, bucket);
    }
    return bucket;
  };

  for (const r of roadSegments) getOrCreateChunk(r.chunkX, r.chunkZ).roads.push(r);
  for (const w of wireLines) getOrCreateChunk(w.chunkX, w.chunkZ).wires.push(w);
  for (const sw of switchMarkers) getOrCreateChunk(sw.chunkX, sw.chunkZ).switches.push(sw);
  for (const b of buildings) getOrCreateChunk(b.chunkX, b.chunkZ).buildings.push(b);
  for (const t of trees) getOrCreateChunk(t.chunkX, t.chunkZ).trees.push(t);
  for (const st of stopsPlacements) getOrCreateChunk(st.chunkX, st.chunkZ).stops.push(st);
  for (const dp of depotsPlacements) getOrCreateChunk(dp.chunkX, dp.chunkZ).depots.push(dp);

  // 7. Конвертация маршрутов (7, 12, 14, 17)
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
      stops: stopsPlacements,
      depots: depotsPlacements,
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
