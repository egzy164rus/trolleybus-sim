import type {
  CatenaryConfig,
  CatenarySegmentConfig,
  CatenarySwitchConfig,
  WireEdge,
  WireGraph,
  WireNode
} from '@config/index';

const DEFAULT_WIRE_SPACING_M = 0.6;
const DEFAULT_SELECT_THRESHOLD_M = 0.12;
const DEFAULT_MAX_PASS_SPEED_KMH = 25;

/**
 * Преобразует граф контактной сети (WireGraph, например из generateWireFromMap)
 * в формат CatenaryConfig для физики штанг (StraightWireModel) и 3D-рендера (createCatenaryMesh).
 * Чистая детерминированная функция слоя core (без Three.js).
 */
export function wireGraphToCatenaryConfig(graph: WireGraph): CatenaryConfig {
  const nodeById = new Map<string, WireNode>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i]!;
    nodeById.set(n.id, n);
  }

  const edgeById = new Map<string, WireEdge>();
  for (let i = 0; i < graph.edges.length; i++) {
    const e = graph.edges[i]!;
    edgeById.set(e.id, e);
  }

  const nominalWireHeightM =
    graph.nodes.length > 0 ? graph.nodes[0]!.suspensionHeightM : 5.7;

  const segments: CatenarySegmentConfig[] = [];
  const switches: CatenarySwitchConfig[] = [];
  const switchConsumedEdgeIds = new Set<string>();

  const pushSeg = (
    id: string,
    start: { readonly x: number; readonly y: number; readonly z: number },
    end: { readonly x: number; readonly y: number; readonly z: number },
    wireSpacingM: number
  ): void => {
    segments.push({
      id,
      start,
      end,
      // Межосевое расстояние пары проводов — из данных ребра графа (например,
      // 0.96 м для «Челябы 2»). Хардкод 0.6 «унимал» штанги в воздухе
      // между нарисованными проводами.
      wireSpacingM,
      zigzagAmplitudeM: 0,
      zigzagPeriodM: 0
    });
  };

  const bridgeNodeIds = new Set<string>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i]!;
    if (n.type !== 'switch' || !n.switchConfig) continue;
    const mainEdge = edgeById.get(n.switchConfig.mainEdgeId);
    if (mainEdge) {
      const target = nodeById.get(mainEdge.toNodeId);
      if (target && target.id.startsWith('n_sw_bridge_')) {
        bridgeNodeIds.add(target.id);
      }
    }
  }

  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i]!;
    if (node.type !== 'switch' || !node.switchConfig) continue;

    const swCfg = node.switchConfig;
    const inEdge = edgeById.get(swCfg.incomingEdgeId);
    const mainEdge = edgeById.get(swCfg.mainEdgeId);
    const branchEdge = edgeById.get(swCfg.branchEdgeId);
    if (!inEdge || !mainEdge || !branchEdge) continue;

    const inFrom = nodeById.get(inEdge.fromNodeId);
    const mainTo = nodeById.get(mainEdge.toNodeId);
    const branchTo = nodeById.get(branchEdge.toNodeId);
    if (!inFrom || !mainTo || !branchTo) continue;

    const isCascadeSwitch = bridgeNodeIds.has(inFrom.id) || bridgeNodeIds.has(mainTo.id);

    switchConsumedEdgeIds.add(inEdge.id);
    switchConsumedEdgeIds.add(mainEdge.id);
    switchConsumedEdgeIds.add(branchEdge.id);

    const inSpacing = inEdge.wireSpacingM;
    const inCps = inEdge.controlPoints;
    let inputNodePos = inFrom.position;
    if (inCps && inCps.length > 0) {
      let prev = inFrom.position;
      for (let k = 0; k < inCps.length; k++) {
        const cp = inCps[k]!;
        pushSeg(`${inEdge.id}_in_${k}`, prev, cp, inSpacing);
        prev = cp;
      }
      inputNodePos = prev;
    }

    const mainCps = mainEdge.controlPoints;
    let mainBranchEndPos = mainTo.position;
    if (mainCps && mainCps.length > 0) {
      mainBranchEndPos = mainCps[0]!;
      let prev = mainBranchEndPos;
      for (let k = 1; k < mainCps.length; k++) {
        const cp = mainCps[k]!;
        pushSeg(`${mainEdge.id}_main_${k}`, prev, cp, mainEdge.wireSpacingM);
        prev = cp;
      }
      pushSeg(`${mainEdge.id}_main_tail`, prev, mainTo.position, mainEdge.wireSpacingM);
    }

    const brCps = branchEdge.controlPoints;
    let branchEndPos = branchTo.position;
    if (brCps && brCps.length > 0) {
      branchEndPos = brCps[0]!;
      let prev = branchEndPos;
      for (let k = 1; k < brCps.length; k++) {
        const cp = brCps[k]!;
        pushSeg(`${branchEdge.id}_br_${k}`, prev, cp, branchEdge.wireSpacingM);
        prev = cp;
      }
      pushSeg(`${branchEdge.id}_br_tail`, prev, branchTo.position, branchEdge.wireSpacingM);
    }

    switches.push({
      id: node.id,
      inputNode: inputNodePos,
      splitNode: node.position,
      mainBranchEnd: mainBranchEndPos,
      branchEnd: branchEndPos,
      branchSide: swCfg.branchDirection,
      switchMode: isCascadeSwitch ? 'positionPole' : swCfg.mode,
      wireSpacingM: inSpacing,
      maxPassSpeedKmh: DEFAULT_MAX_PASS_SPEED_KMH,
      lateralSelectThresholdM: DEFAULT_SELECT_THRESHOLD_M
    });
  }

  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!;
    if (switchConsumedEdgeIds.has(edge.id)) continue;

    const fromNode = nodeById.get(edge.fromNodeId);
    const toNode = nodeById.get(edge.toNodeId);
    if (!fromNode || !toNode) continue;

    const cps = edge.controlPoints;
    if (cps && cps.length > 0) {
      let prev = fromNode.position;
      for (let k = 0; k < cps.length; k++) {
        const cp = cps[k]!;
        pushSeg(`${edge.id}_${k}`, prev, cp, edge.wireSpacingM);
        prev = cp;
      }
      pushSeg(`${edge.id}_tail`, prev, toNode.position, edge.wireSpacingM);
    } else {
      pushSeg(edge.id, fromNode.position, toNode.position, edge.wireSpacingM);
    }
  }

  return {
    id: `catenary-${graph.id}`,
    nominalWireHeightM,
    // Значение по умолчанию — межосевое расстояние первого ребра графа,
    // чтобы физика штанг и рендер проводов говорили на одном языке.
    defaultWireSpacingM: graph.edges[0]?.wireSpacingM ?? DEFAULT_WIRE_SPACING_M,
    zigzagAmplitudeM: 0,
    zigzagPeriodM: 0,
    segments,
    switches
  };
}
