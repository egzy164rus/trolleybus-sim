import type {
  CityMapConfig,
  CityMapDepot,
  CityMapPoint2D,
  CityMapRoad
} from '@config/types/city-map';
import type {
  FeedZoneConfig,
  WireBranchDirection,
  WireEdge,
  WireGraph,
  WireNode,
  WorldVec3
} from '@config/types/wire-graph';

export interface CityIntersection {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly roadIds: readonly string[];
}

export interface DepotTurnaroundLoopSummary {
  readonly depotId: string;
  readonly depotName: string;
  readonly center: { readonly x: number; readonly z: number };
  readonly loopRadiusM: number;
  readonly nodeIds: readonly string[];
}

export interface CityWireNetworkResult {
  readonly graph: WireGraph;
  readonly intersections: readonly CityIntersection[];
  readonly depotLoops: readonly DepotTurnaroundLoopSummary[];
}

interface Vec2 {
  readonly x: number;
  readonly z: number;
}

interface DirectedSeg {
  readonly id: string;
  readonly road: CityMapRoad;
  readonly fromV: number;
  readonly toV: number;
}

const VERTEX_MERGE_EPS_M = 1.0;
const SEG_INTERSECT_EPS = 1e-4;
const MAX_SPAN_M = 50;

function dist2D(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

function normalize2D(v: Vec2): Vec2 {
  const len = Math.hypot(v.x, v.z);
  if (len <= 1e-8) return { x: 0, z: -1 };
  return { x: v.x / len, z: v.z / len };
}

function dot2D(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.z * b.z;
}

function rightNormal2D(dir: Vec2): Vec2 {
  // Мир: N = -Z, E = +X, R = (-F.z, F.x)
  return { x: -dir.z, z: dir.x };
}

function segmentIntersection2D(
  p1: Vec2,
  p2: Vec2,
  q1: Vec2,
  q2: Vec2
): { t: number; u: number; point: Vec2 } | null {
  const rx = p2.x - p1.x;
  const rz = p2.z - p1.z;
  const sx = q2.x - q1.x;
  const sz = q2.z - q1.z;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) <= 1e-6) return null;

  const dx = q1.x - p1.x;
  const dz = q1.z - p1.z;
  const t = (dx * sz - dz * sx) / denom;
  const u = (dx * rz - dz * rx) / denom;
  if (t < -SEG_INTERSECT_EPS || t > 1 + SEG_INTERSECT_EPS) return null;
  if (u < -SEG_INTERSECT_EPS || u > 1 + SEG_INTERSECT_EPS) return null;

  const tc = Math.max(0, Math.min(1, t));
  return {
    t: tc,
    u: Math.max(0, Math.min(1, u)),
    point: {
      x: p1.x + tc * rx,
      z: p1.z + tc * rz
    }
  };
}

function pointToSegmentDist2D(p: Vec2, a: Vec2, b: Vec2): { dist: number; t: number; proj: Vec2 } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-8) {
    return { dist: dist2D(p, a), t: 0, proj: a };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq));
  const proj = { x: a.x + t * dx, z: a.z + t * dz };
  return { dist: dist2D(p, proj), t, proj };
}

function toVec2(pt: CityMapPoint2D): Vec2 {
  return { x: pt[0], z: pt[1] };
}

function findDepotForVertex(v: Vec2, depots: readonly CityMapDepot[]): CityMapDepot | undefined {
  for (const d of depots) {
    if (dist2D(v, d.position) <= Math.max(VERTEX_MERGE_EPS_M, d.radius * 0.6)) {
      return d;
    }
  }
  return undefined;
}

/**
 * Генерирует двусторонний граф контактной сети (WireGraph) по данным city-map.json:
 * - Каждая магистраль (twoWay) имеет два провода строго по правой стороне своего направления;
 * - Пересечения магистралей порождают узлы switch (стрелки);
 * - Конечные упираются в депо, где провод заходит на территорию депо и образует
 *   разворотную петлю (через секционные изоляторы и подстанцию депо), исключая тупики.
 */
export function buildCityWireNetwork(cityMap: CityMapConfig): CityWireNetworkResult {
  const y = cityMap.groundY + cityMap.wireHeightM;
  const makePos = (v: Vec2): WorldVec3 => ({
    x: Number(v.x.toFixed(3)),
    y,
    z: Number(v.z.toFixed(3))
  });

  // 1. Разбиваем полилинии дорог в точках пересечения и примыкания
  interface RawSeg {
    road: CityMapRoad;
    a: Vec2;
    b: Vec2;
    splits: number[];
  }
  const rawSegs: RawSeg[] = [];
  for (const road of cityMap.roads) {
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = toVec2(road.points[i]!);
      const b = toVec2(road.points[i + 1]!);
      if (dist2D(a, b) > 0.5) {
        rawSegs.push({ road, a, b, splits: [0, 1] });
      }
    }
  }

  for (let i = 0; i < rawSegs.length; i++) {
    for (let j = i + 1; j < rawSegs.length; j++) {
      const s1 = rawSegs[i]!;
      const s2 = rawSegs[j]!;
      if (s1.road.id === s2.road.id) continue;

      const hit = segmentIntersection2D(s1.a, s1.b, s2.a, s2.b);
      if (hit) {
        s1.splits.push(hit.t);
        s2.splits.push(hit.u);
      } else {
        for (const endPt of [s2.a, s2.b]) {
          const p1 = pointToSegmentDist2D(endPt, s1.a, s1.b);
          if (p1.dist <= VERTEX_MERGE_EPS_M) s1.splits.push(p1.t);
        }
        for (const endPt of [s1.a, s1.b]) {
          const p2 = pointToSegmentDist2D(endPt, s2.a, s2.b);
          if (p2.dist <= VERTEX_MERGE_EPS_M) s2.splits.push(p2.t);
        }
      }
    }
  }

  // 2. Вершины дорожного графа и направленные сегменты
  const vertices: Vec2[] = [];
  const vertexRoadIds: Set<string>[] = [];

  const getOrCreateVertex = (p: Vec2, roadId: string): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (dist2D(vertices[i]!, p) <= VERTEX_MERGE_EPS_M) {
        vertexRoadIds[i]!.add(roadId);
        return i;
      }
    }
    vertices.push({ x: p.x, z: p.z });
    vertexRoadIds.push(new Set([roadId]));
    return vertices.length - 1;
  };

  const directedSegs: DirectedSeg[] = [];
  const outSegsByVertex = new Map<number, DirectedSeg[]>();
  const inSegsByVertex = new Map<number, DirectedSeg[]>();

  const registerDirSeg = (seg: DirectedSeg): void => {
    directedSegs.push(seg);
    let outList = outSegsByVertex.get(seg.fromV);
    if (!outList) {
      outList = [];
      outSegsByVertex.set(seg.fromV, outList);
    }
    outList.push(seg);

    let inList = inSegsByVertex.get(seg.toV);
    if (!inList) {
      inList = [];
      inSegsByVertex.set(seg.toV, inList);
    }
    inList.push(seg);
  };

  let segCounter = 0;
  for (const rs of rawSegs) {
    const sortedT = Array.from(new Set(rs.splits.map((t) => Math.max(0, Math.min(1, t))))).sort(
      (a, b) => a - b
    );
    const mergedT: number[] = [];
    for (const t of sortedT) {
      if (
        mergedT.length === 0 ||
        (t - mergedT[mergedT.length - 1]!) * dist2D(rs.a, rs.b) > VERTEX_MERGE_EPS_M
      ) {
        mergedT.push(t);
      } else if (t === 1) {
        mergedT[mergedT.length - 1] = 1;
      }
    }

    for (let k = 0; k < mergedT.length - 1; k++) {
      const t0 = mergedT[k]!;
      const t1 = mergedT[k + 1]!;
      const p0: Vec2 = { x: rs.a.x + (rs.b.x - rs.a.x) * t0, z: rs.a.z + (rs.b.z - rs.a.z) * t0 };
      const p1: Vec2 = { x: rs.a.x + (rs.b.x - rs.a.x) * t1, z: rs.a.z + (rs.b.z - rs.a.z) * t1 };
      const v0 = getOrCreateVertex(p0, rs.road.id);
      const v1 = getOrCreateVertex(p1, rs.road.id);
      if (v0 === v1) continue;

      registerDirSeg({
        id: `dseg_${segCounter++}_fwd`,
        road: rs.road,
        fromV: v0,
        toV: v1
      });

      if (rs.road.twoWay) {
        registerDirSeg({
          id: `dseg_${segCounter++}_rev`,
          road: rs.road,
          fromV: v1,
          toV: v0
        });
      }
    }
  }

  // Перекрёстки: вершины, где встречаются >= 2 разные дороги
  const intersections: CityIntersection[] = [];
  for (let vIdx = 0; vIdx < vertices.length; vIdx++) {
    const roadsHere = vertexRoadIds[vIdx]!;
    if (roadsHere.size >= 2) {
      intersections.push({
        id: `ix_${vIdx}`,
        x: vertices[vIdx]!.x,
        z: vertices[vIdx]!.z,
        roadIds: Array.from(roadsHere)
      });
    }
  }

  // 3. Строим контактные линии по правой стороне каждого направленного сегмента
  const nodes: WireNode[] = [];
  const edges: WireEdge[] = [];
  const depotLoops: DepotTurnaroundLoopSummary[] = [];

  const feedZoneMainId = 'feed_zone_city_main';
  const feedZoneDepotId = 'feed_zone_depot';

  const feedZones: FeedZoneConfig[] = [
    { id: feedZoneMainId, substationId: 'tp_city_main', voltageV: 600, active: true },
    { id: feedZoneDepotId, substationId: 'tp_depot', voltageV: 600, active: true }
  ];

  const makeEdge = (
    id: string,
    fromNodeId: string,
    toNodeId: string,
    feedZoneId: string,
    controlPoints?: readonly WorldVec3[]
  ): WireEdge => ({
    id,
    fromNodeId,
    toNodeId,
    type: 'contact',
    feedZoneId,
    wireSpacingM: 0.7,
    startHeightM: cityMap.wireHeightM,
    endHeightM: cityMap.wireHeightM,
    sagM: 0.04,
    zigzag: { amplitudeM: 0, periodM: 0, phaseRad: 0 },
    ...(controlPoints && controlPoints.length > 0 ? { controlPoints } : {})
  });

  interface SegWireAnchors {
    readonly dir: Vec2;
    readonly startPos: Vec2;
    readonly endPos: Vec2;
    readonly startMergeNodeId: string;
    readonly preEndNodeId: string;
    readonly preEndPos: Vec2;
    readonly endEntryNodeId: string;
  }

  const segAnchors = new Map<string, SegWireAnchors>();
  let nodeSeq = 0;
  let edgeSeq = 0;

  // Отмечаем центральный перегон для встраивания feed основной сети (чтобы степень feed >= 2)
  let mainFeedEmbedded = false;

  for (const seg of directedSegs) {
    const pFrom = vertices[seg.fromV]!;
    const pTo = vertices[seg.toV]!;
    const segLen = dist2D(pFrom, pTo);
    const dir = normalize2D({ x: pTo.x - pFrom.x, z: pTo.z - pFrom.z });
    const right = rightNormal2D(dir);

    const laneOffset = seg.road.twoWay ? cityMap.wireLaneOffsetM : 0;
    const trimFrom = findDepotForVertex(pFrom, cityMap.depots)
      ? Math.min(segLen * 0.25, 22)
      : Math.min(segLen * 0.2, 12);
    const trimTo = findDepotForVertex(pTo, cityMap.depots)
      ? Math.min(segLen * 0.25, 22)
      : Math.min(segLen * 0.2, 12);

    const startPos: Vec2 = {
      x: pFrom.x + dir.x * trimFrom + right.x * laneOffset,
      z: pFrom.z + dir.z * trimFrom + right.z * laneOffset
    };
    const endPos: Vec2 = {
      x: pTo.x - dir.x * trimTo + right.x * laneOffset,
      z: pTo.z - dir.z * trimTo + right.z * laneOffset
    };

    const bodyLen = Math.max(2, dist2D(startPos, endPos));
    const guideDist = Math.min(bodyLen * 0.45, 22);
    const preEndPos: Vec2 = {
      x: endPos.x - dir.x * guideDist,
      z: endPos.z - dir.z * guideDist
    };

    const startMergeNodeId = `n_merge_${seg.id}`;
    const preEndNodeId = `n_guide_${seg.id}`;
    const endEntryNodeId = `n_entry_${seg.id}`;

    nodes.push({
      id: startMergeNodeId,
      type: 'support',
      position: makePos(startPos),
      suspensionHeightM: cityMap.wireHeightM,
      feedZoneId: feedZoneMainId
    });

    const spanLen = dist2D(startPos, preEndPos);
    const numSpans = Math.max(1, Math.ceil(spanLen / MAX_SPAN_M));
    let chainPrevId = startMergeNodeId;

    for (let sp = 1; sp < numSpans; sp++) {
      const t = sp / numSpans;
      const midPos: Vec2 = {
        x: startPos.x + (preEndPos.x - startPos.x) * t,
        z: startPos.z + (preEndPos.z - startPos.z) * t
      };
      const isCentralFeedSpot = !mainFeedEmbedded && seg.road.id === 'road_lenina' && sp === 1;
      if (isCentralFeedSpot) mainFeedEmbedded = true;

      const midId = isCentralFeedSpot ? 'n_feed_city_main' : `n_span_${seg.id}_${sp}`;
      nodes.push({
        id: midId,
        type: isCentralFeedSpot ? 'feed' : 'support',
        position: makePos(midPos),
        suspensionHeightM: cityMap.wireHeightM,
        feedZoneId: feedZoneMainId,
        ...(isCentralFeedSpot
          ? {
              feedConfig: {
                substationId: 'tp_city_main',
                voltageV: 600,
                active: true
              }
            }
          : {})
      });
      edges.push(makeEdge(`e_seg_body_${edgeSeq++}`, chainPrevId, midId, feedZoneMainId));
      chainPrevId = midId;
    }

    nodes.push({
      id: preEndNodeId,
      type: 'support',
      position: makePos(preEndPos),
      suspensionHeightM: cityMap.wireHeightM,
      feedZoneId: feedZoneMainId
    });
    edges.push(makeEdge(`e_seg_body_${edgeSeq++}`, chainPrevId, preEndNodeId, feedZoneMainId));

    segAnchors.set(seg.id, {
      dir,
      startPos,
      endPos,
      startMergeNodeId,
      preEndNodeId,
      preEndPos,
      endEntryNodeId
    });
  }

  const buildTurnArcControlPoints = (
    fromPos: Vec2,
    inDirVec: Vec2,
    toPos: Vec2
  ): WorldVec3[] | undefined => {
    const chord = { x: toPos.x - fromPos.x, z: toPos.z - fromPos.z };
    const chordLen = Math.hypot(chord.x, chord.z);
    if (chordLen < 6) return undefined;
    const chordDir = { x: chord.x / chordLen, z: chord.z / chordLen };
    const dot = dot2D(inDirVec, chordDir);
    if (dot > 0.94) return undefined;

    // Контрольная точка вдоль входного направления для плавной квадратичной дуги
    const ctrlLen = Math.min(chordLen * 0.55, Math.max(4, chordLen * 0.45));
    const ctrl: Vec2 = {
      x: fromPos.x + inDirVec.x * ctrlLen,
      z: fromPos.z + inDirVec.z * ctrlLen
    };
    const pts: WorldVec3[] = [];
    for (const t of [0.33, 0.67]) {
      const omt = 1 - t;
      pts.push(
        makePos({
          x: omt * omt * fromPos.x + 2 * omt * t * ctrl.x + t * t * toPos.x,
          z: omt * omt * fromPos.z + 2 * omt * t * ctrl.z + t * t * toPos.z
        })
      );
    }
    return pts;
  };

  // Вспомогательная функция: каскадное разветвление со входа на список выходов [out0, out1, ...]
  const connectInToOutputs = (
    inNodeId: string,
    inPrevPos: Vec2,
    inNodePos: Vec2,
    inDir: Vec2,
    outputs: readonly { nodeId: string; pos: Vec2 }[],
    zoneId: string,
    prefix: string
  ): void => {
    if (outputs.length === 1) {
      const arcCps = buildTurnArcControlPoints(inNodePos, inDir, outputs[0]!.pos);
      edges.push(makeEdge(`e_link_${edgeSeq++}`, inNodeId, outputs[0]!.nodeId, zoneId, arcCps));
      return;
    }

    // При K >= 2 создаём каскад из (K - 1) стрелок switch
    let prevId = inNodeId;
    let prevPos = inPrevPos;
    const numSwitches = outputs.length - 1;
    const stepAlongIn = Math.min(2.0, 6.0 / Math.max(1, numSwitches));

    for (let sIdx = 0; sIdx < numSwitches; sIdx++) {
      const swId = `n_sw_${prefix}_${sIdx}_${nodeSeq++}`;
      const swPos: Vec2 = {
        x: inNodePos.x + inDir.x * (sIdx * stepAlongIn),
        z: inNodePos.z + inDir.z * (sIdx * stepAlongIn)
      };

      const incomingEdgeId = `e_sw_in_${edgeSeq++}`;
      edges.push(makeEdge(incomingEdgeId, prevId, swId, zoneId));

      const branchTarget = outputs[sIdx + 1]!;
      const F = normalize2D({ x: swPos.x - prevPos.x, z: swPos.z - prevPos.z });
      const R = rightNormal2D(F);

      let cp: WorldVec3 | undefined;
      let vBranch = { x: branchTarget.pos.x - swPos.x, z: branchTarget.pos.z - swPos.z };
      let dotVal = dot2D(vBranch, R);

      if (Math.abs(dotVal) < 0.25) {
        const sign = dotVal >= 0 ? 1 : -1;
        const cpPos: Vec2 = {
          x: swPos.x + F.x * 2.5 + R.x * sign * 1.5,
          z: swPos.z + F.z * 2.5 + R.z * sign * 1.5
        };
        cp = makePos(cpPos);
        vBranch = { x: cpPos.x - swPos.x, z: cpPos.z - swPos.z };
        dotVal = dot2D(vBranch, R);
      }

      const branchDirection: WireBranchDirection = dotVal < 0 ? 'left' : 'right';
      const mainEdgeId = `e_sw_main_${edgeSeq++}`;
      const branchEdgeId = `e_sw_br_${edgeSeq++}`;

      nodes.push({
        id: swId,
        type: 'switch',
        position: makePos(swPos),
        suspensionHeightM: cityMap.wireHeightM,
        feedZoneId: zoneId,
        switchConfig: {
          branchDirection,
          incomingEdgeId,
          mainEdgeId,
          branchEdgeId,
          mode: 'currentDraw',
          poweredBranch: 'main',
          lockDistanceM: 5.0
        }
      });

      edges.push(makeEdge(branchEdgeId, swId, branchTarget.nodeId, zoneId, cp ? [cp] : undefined));

      if (sIdx === numSwitches - 1) {
        edges.push(makeEdge(mainEdgeId, swId, outputs[0]!.nodeId, zoneId));
      } else {
        const bridgeId = `n_sw_bridge_${prefix}_${sIdx}_${nodeSeq++}`;
        const bridgePos: Vec2 = {
          x: swPos.x + inDir.x * (stepAlongIn * 0.5),
          z: swPos.z + inDir.z * (stepAlongIn * 0.5)
        };
        nodes.push({
          id: bridgeId,
          type: 'support',
          position: makePos(bridgePos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: zoneId
        });
        edges.push(makeEdge(mainEdgeId, swId, bridgeId, zoneId));
        prevId = bridgeId;
        prevPos = bridgePos;
      }
    }
  };

  // 4. Обрабатываем вершины: обычные перекрёстки vs конечные депо (разворотная петля внутри депо!)
  let depotFeedInserted = false;

  for (let vIdx = 0; vIdx < vertices.length; vIdx++) {
    const vPos = vertices[vIdx]!;
    const incoming = inSegsByVertex.get(vIdx) ?? [];
    const outgoing = outSegsByVertex.get(vIdx) ?? [];
    if (incoming.length === 0 || outgoing.length === 0) continue;

    const depot = findDepotForVertex(vPos, cityMap.depots);
    if (depot) {
      // Конечная станция с депо: ВСЕ входящие полосы заводятся внутрь территории депо,
      // проходят section_insulator -> разворотную петлю радиуса loopR внутри двора депо ->
      // section_insulator -> и расходятся на ВСЕ исходящие полосы (никаких тупиков!).
      const loopR = Math.max(18, depot.radius * 0.52);
      const center = depot.position;

      // Въездной и выездной узлы на границе депо (в feedZoneMainId)
      const insInId = `n_depot_${depot.id}_ins_in`;
      const insOutId = `n_depot_${depot.id}_ins_out`;
      const insInPos: Vec2 = { x: center.x + loopR * 0.5, z: center.z - loopR * 0.85 };
      const insOutPos: Vec2 = { x: center.x - loopR * 0.5, z: center.z - loopR * 0.85 };

      // Узлы разворотной петли внутри депо (в feedZoneDepotId)
      const lp0Id = `n_depot_${depot.id}_loop_0`;
      const lp1Id = !depotFeedInserted ? 'n_feed_depot_main' : `n_depot_${depot.id}_loop_1`;
      const isDepotFeed = !depotFeedInserted;
      if (isDepotFeed) depotFeedInserted = true;
      const lp2Id = `n_depot_${depot.id}_loop_2`;
      const lp3Id = `n_depot_${depot.id}_loop_3`;

      const lp0Pos: Vec2 = { x: center.x + loopR, z: center.z };
      const lp1Pos: Vec2 = { x: center.x + loopR * 0.5, z: center.z + loopR * 0.85 };
      const lp2Pos: Vec2 = { x: center.x - loopR * 0.5, z: center.z + loopR * 0.85 };
      const lp3Pos: Vec2 = { x: center.x - loopR, z: center.z };

      const eInsInOut = `e_depot_${depot.id}_ins_in_to_lp0`;
      const eOutGate = `e_depot_${depot.id}_ins_out_to_exit`;

      nodes.push(
        {
          id: insInId,
          type: 'section_insulator',
          position: makePos(insInPos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneMainId,
          insulatorConfig: {
            isolatedEdgeIds: [eInsInOut],
            deadSectionLengthM: 1.2,
            upstreamFeedZoneId: feedZoneMainId,
            downstreamFeedZoneId: feedZoneDepotId,
            isOpen: false
          }
        },
        {
          id: lp0Id,
          type: 'support',
          position: makePos(lp0Pos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneDepotId
        },
        {
          id: lp1Id,
          type: isDepotFeed ? 'feed' : 'support',
          position: makePos(lp1Pos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneDepotId,
          ...(isDepotFeed
            ? {
                feedConfig: {
                  substationId: 'tp_depot',
                  voltageV: 600,
                  active: true
                }
              }
            : {})
        },
        {
          id: lp2Id,
          type: 'support',
          position: makePos(lp2Pos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneDepotId
        },
        {
          id: lp3Id,
          type: 'support',
          position: makePos(lp3Pos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneDepotId
        },
        {
          id: insOutId,
          type: 'section_insulator',
          position: makePos(insOutPos),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneDepotId,
          insulatorConfig: {
            isolatedEdgeIds: [eOutGate],
            deadSectionLengthM: 1.2,
            upstreamFeedZoneId: feedZoneDepotId,
            downstreamFeedZoneId: feedZoneMainId,
            isOpen: false
          }
        }
      );

      const arcMidPt = (a: Vec2, b: Vec2): WorldVec3[] => {
        const angA = Math.atan2(a.z - center.z, a.x - center.x);
        let angB = Math.atan2(b.z - center.z, b.x - center.x);
        while (angB - angA > Math.PI) angB -= Math.PI * 2;
        while (angB - angA < -Math.PI) angB += Math.PI * 2;
        const midAng = (angA + angB) * 0.5;
        return [
          makePos({
            x: center.x + Math.cos(midAng) * loopR,
            z: center.z + Math.sin(midAng) * loopR
          })
        ];
      };

      edges.push(
        makeEdge(eInsInOut, insInId, lp0Id, feedZoneDepotId),
        makeEdge(`e_depot_${depot.id}_lp0_1`, lp0Id, lp1Id, feedZoneDepotId, arcMidPt(lp0Pos, lp1Pos)),
        // Выпускной стояночный участок lp1 -> lp2 в депо оставляем прямым ровно под getDepotStartPose
        makeEdge(`e_depot_${depot.id}_lp1_2`, lp1Id, lp2Id, feedZoneDepotId),
        makeEdge(`e_depot_${depot.id}_lp2_3`, lp2Id, lp3Id, feedZoneDepotId, arcMidPt(lp2Pos, lp3Pos)),
        makeEdge(`e_depot_${depot.id}_lp3_ins`, lp3Id, insOutId, feedZoneDepotId)
      );

      // Подключаем все входящие полосы через въездную стрелку (основной заезд на кольцо / веер депо)
      if (incoming.length > 0) {
        const entryHubId = `n_depot_${depot.id}_entry_hub`;
        const entryHubPos: Vec2 = {
          x: center.x + loopR * 0.15,
          z: center.z - loopR * 1.15
        };
        const bayId = `n_depot_${depot.id}_bay`;
        const bayPos: Vec2 = {
          x: center.x + loopR * 0.62,
          z: center.z + loopR * 0.42
        };
        const bayToLp1EdgeId = `e_depot_${depot.id}_bay_lp1`;

        nodes.push(
          {
            id: entryHubId,
            type: 'support',
            position: makePos(entryHubPos),
            suspensionHeightM: cityMap.wireHeightM,
            feedZoneId: feedZoneMainId
          },
          {
            id: bayId,
            type: 'section_insulator',
            position: makePos(bayPos),
            suspensionHeightM: cityMap.wireHeightM,
            feedZoneId: feedZoneMainId,
            insulatorConfig: {
              isolatedEdgeIds: [bayToLp1EdgeId],
              deadSectionLengthM: 1.2,
              upstreamFeedZoneId: feedZoneMainId,
              downstreamFeedZoneId: feedZoneDepotId,
              isOpen: false
            }
          }
        );

        for (const inSeg of incoming) {
          const inA = segAnchors.get(inSeg.id)!;
          edges.push(
            makeEdge(`e_depot_in_${edgeSeq++}`, inA.preEndNodeId, entryHubId, feedZoneMainId)
          );
        }

        edges.push(makeEdge(bayToLp1EdgeId, bayId, lp1Id, feedZoneDepotId));

        const firstInA = segAnchors.get(incoming[0]!.id)!;
        const entryDir = normalize2D({
          x: entryHubPos.x - firstInA.preEndPos.x,
          z: entryHubPos.z - firstInA.preEndPos.z
        });
        connectInToOutputs(
          entryHubId,
          firstInA.preEndPos,
          { x: entryHubPos.x + entryDir.x * 2, z: entryHubPos.z + entryDir.z * 2 },
          entryDir,
          [
            { nodeId: insInId, pos: insInPos },
            { nodeId: bayId, pos: bayPos }
          ],
          feedZoneMainId,
          `depot_entry_${depot.id}`
        );
      }

      // Из insOutId выводим через eOutGate в узел разветвления (или сразу на единственный выход)
      const outHubId = `n_depot_${depot.id}_out_hub`;
      const outHubPos: Vec2 = { x: center.x - loopR * 0.25, z: center.z - loopR * 0.65 };
      nodes.push({
        id: outHubId,
        type: 'support',
        position: makePos(outHubPos),
        suspensionHeightM: cityMap.wireHeightM,
        feedZoneId: feedZoneMainId
      });
      edges.push(makeEdge(eOutGate, insOutId, outHubId, feedZoneMainId));

      const outTargets = outgoing.map((o) => {
        const oa = segAnchors.get(o.id)!;
        return { nodeId: oa.startMergeNodeId, pos: oa.startPos };
      });
      const outDir = normalize2D({ x: outHubPos.x - insOutPos.x, z: outHubPos.z - insOutPos.z });
      connectInToOutputs(
        outHubId,
        insOutPos,
        { x: outHubPos.x + outDir.x * 2, z: outHubPos.z + outDir.z * 2 },
        outDir,
        outTargets,
        feedZoneMainId,
        `depot_${depot.id}`
      );

      depotLoops.push({
        depotId: depot.id,
        depotName: depot.name,
        center: { x: center.x, z: center.z },
        loopRadiusM: loopR,
        nodeIds: [insInId, lp0Id, lp1Id, lp2Id, lp3Id, insOutId]
      });
      continue;
    }

    // Обычный перекрёсток / поворот
    for (const inSeg of incoming) {
      const inA = segAnchors.get(inSeg.id)!;
      const nonUturn = outgoing.filter((o) => o.toV !== inSeg.fromV);
      let candidates = nonUturn.length > 0 ? nonUturn : outgoing;

      candidates = [...candidates].sort((a, b) => {
        const aDot = dot2D(inA.dir, segAnchors.get(a.id)!.dir);
        const bDot = dot2D(inA.dir, segAnchors.get(b.id)!.dir);
        return bDot - aDot;
      });

      const targets = candidates.map((c) => {
        const ca = segAnchors.get(c.id)!;
        return { nodeId: ca.startMergeNodeId, pos: ca.startPos };
      });

      connectInToOutputs(
        inA.preEndNodeId,
        inA.preEndPos,
        inA.endPos,
        inA.dir,
        targets,
        feedZoneMainId,
        inSeg.id
      );
    }
  }

  // На случай если ни один сегмент road_lenina не имел > 1 пролёта: гарантируем наличие feed в главной зоне
  if (!mainFeedEmbedded) {
    const firstSupport = nodes.find((n) => n.type === 'support' && n.feedZoneId === feedZoneMainId);
    if (firstSupport) {
      const incomingToFirst = edges.find(
        (e) => e.toNodeId === firstSupport.id && e.type === 'contact'
      );
      if (incomingToFirst) {
        const feedId = 'n_feed_city_main';
        const fromN = nodes.find((n) => n.id === incomingToFirst.fromNodeId)!;
        nodes.push({
          id: feedId,
          type: 'feed',
          position: makePos({
            x: (fromN.position.x + firstSupport.position.x) * 0.5,
            z: (fromN.position.z + firstSupport.position.z) * 0.5
          }),
          suspensionHeightM: cityMap.wireHeightM,
          feedZoneId: feedZoneMainId,
          feedConfig: { substationId: 'tp_city_main', voltageV: 600, active: true }
        });
        const oldTo = incomingToFirst.toNodeId;
        (incomingToFirst as { toNodeId: string }).toNodeId = feedId;
        edges.push(makeEdge(`e_feed_splice_${edgeSeq++}`, feedId, oldTo, feedZoneMainId));
      }
    }
  }

  const graph: WireGraph = {
    id: `wire-graph-${cityMap.id}`,
    version: '1.0',
    name: `Контактная сеть: ${cityMap.name}`,
    coordinateConvention: {
      northAxis: '-Z',
      eastAxis: '+X',
      upAxis: '+Y',
      rightHandTraffic: true
    },
    feedZones,
    nodes,
    edges
  };

  return { graph, intersections, depotLoops };
}

export function generateWireFromMap(cityMap: CityMapConfig): WireGraph {
  return buildCityWireNetwork(cityMap).graph;
}

export interface DepotStartPose {
  readonly depotId: string;
  readonly depotName: string;
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
}

/**
 * Вычисляет безопасную стартовую позицию внутри площадки депо ровно под проводом
 * выпускного участка разворотного кольца (lp1 -> lp2), вдали от ангаров.
 */
export function getDepotStartPose(
  cityMap: CityMapConfig,
  depotId = 'depot_4_amz'
): DepotStartPose {
  const depot =
    cityMap.depots.find((d) => d.id === depotId) ?? cityMap.depots[0];
  if (!depot) {
    return {
      depotId: 'default',
      depotName: 'Депо',
      x: 0,
      z: 50,
      yawRad: 0
    };
  }
  const loopR = Math.max(18, depot.radius * 0.52);
  const lp1 = {
    x: depot.position.x + loopR * 0.5,
    z: depot.position.z + loopR * 0.85
  };
  const lp2 = {
    x: depot.position.x - loopR * 0.5,
    z: depot.position.z + loopR * 0.85
  };
  const dx = lp2.x - lp1.x;
  const dz = lp2.z - lp1.z;
  return {
    depotId: depot.id,
    depotName: depot.name,
    x: Number(((lp1.x + lp2.x) * 0.5).toFixed(2)),
    z: Number(((lp1.z + lp2.z) * 0.5).toFixed(2)),
    yawRad: Math.atan2(-dx, -dz)
  };
}
