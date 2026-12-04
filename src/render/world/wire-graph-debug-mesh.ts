import * as THREE from 'three';
import type { WireGraph, WireNodeType } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';

export const WIRE_NODE_DEBUG_COLORS: Readonly<Record<WireNodeType, number>> = {
  support: 0x94a3b8, // серый
  switch: 0xfacc15, // жёлтый
  section_insulator: 0xef4444, // красный
  feed: 0x3b82f6, // синий
  // тип присутствует в WireNodeType (wire-graph.ts), поэтому отображается
  anchor: 0x22c55e // зелёный
};

export const FEED_ZONE_DEBUG_PALETTE: readonly number[] = [
  0x38bdf8, // голубой (зона 1)
  0xf97316, // оранжевый (зона 2)
  0xa855f7, // фиолетовый (зона 3)
  0x10b981, // изумрудный (зона 4)
  0xf43f5e // малиновый (зона 5)
];

/**
 * Создаёт отладочную визуализацию графа контактной сети (WireGraph):
 * - узлы: цветные сферы по типу (support/switch/section_insulator/feed/anchor);
 * - рёбра: линии с цветом по зоне питания (feedZoneId).
 *
 * Соглашение о высоте (Y): отладочный меш всегда использует мировые координаты Y
 * (node.position.y для узлов и интерполяция fromNode.position.y → toNode.position.y
 * через cp.y для рёбер с поправкой на sag при отсутствии controlPoints).
 * Относительные высоты suspensionHeightM / startHeightM / endHeightM оставлены физике.
 *
 * Вызывается только при graphics.debugWireGraph === true.
 */
export function createWireGraphDebugMesh(
  wireGraph: WireGraph,
  disposer: RenderDisposer
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'wire-graph-debug-group';

  const nodeGeo = disposer.track(new THREE.SphereGeometry(0.28, 12, 8));
  const nodeMatByType = new Map<WireNodeType, THREE.MeshBasicMaterial>();
  for (const nodeType of Object.keys(WIRE_NODE_DEBUG_COLORS) as WireNodeType[]) {
    nodeMatByType.set(
      nodeType,
      disposer.track(
        new THREE.MeshBasicMaterial({
          color: WIRE_NODE_DEBUG_COLORS[nodeType]
        })
      )
    );
  }

  const nodeById = new Map<string, (typeof wireGraph.nodes)[number]>();
  for (const node of wireGraph.nodes) {
    nodeById.set(node.id, node);
    const mat = nodeMatByType.get(node.type)!;
    const sphere = new THREE.Mesh(nodeGeo, mat);
    sphere.name = `wg-node-${node.id}`;
    // Мировая координата Y (не suspensionHeightM)
    sphere.position.set(node.position.x, node.position.y, node.position.z);
    group.add(sphere);
  }

  // Палитра материалов рёбер по feedZoneId
  const zoneMatById = new Map<string, THREE.LineBasicMaterial>();
  for (let i = 0; i < wireGraph.feedZones.length; i++) {
    const fz = wireGraph.feedZones[i]!;
    const colorHex = FEED_ZONE_DEBUG_PALETTE[i % FEED_ZONE_DEBUG_PALETTE.length]!;
    zoneMatById.set(
      fz.id,
      disposer.track(new THREE.LineBasicMaterial({ color: colorHex }))
    );
  }

  for (const edge of wireGraph.edges) {
    const fromNode = nodeById.get(edge.fromNodeId);
    const toNode = nodeById.get(edge.toNodeId);
    if (!fromNode || !toNode) continue;

    const hasControlPoints = Boolean(edge.controlPoints && edge.controlPoints.length > 0);
    const sampled: THREE.Vector3[] = [];

    if (hasControlPoints) {
      // С controlPoints форму кривой полностью задаёт CatmullRomCurve3 (sagM = 0 во избежание двойного учёта)
      const rawPoints: THREE.Vector3[] = [
        new THREE.Vector3(fromNode.position.x, fromNode.position.y, fromNode.position.z)
      ];
      for (const cp of edge.controlPoints!) {
        rawPoints.push(new THREE.Vector3(cp.x, cp.y, cp.z));
      }
      rawPoints.push(new THREE.Vector3(toNode.position.x, toNode.position.y, toNode.position.z));

      const curve = new THREE.CatmullRomCurve3(rawPoints);
      sampled.push(...curve.getPoints(16));
    } else {
      // Без controlPoints — линейная интерполяция мировых Y fromNode.position.y → toNode.position.y с провисанием sagM
      const sampleCount = 8;
      const effectiveSagM = edge.sagM > 0 ? edge.sagM : 0;
      for (let i = 0; i <= sampleCount; i++) {
        const t = i / sampleCount;
        const x = THREE.MathUtils.lerp(fromNode.position.x, toNode.position.x, t);
        const y =
          THREE.MathUtils.lerp(fromNode.position.y, toNode.position.y, t) -
          4 * t * (1 - t) * effectiveSagM;
        const z = THREE.MathUtils.lerp(fromNode.position.z, toNode.position.z, t);
        sampled.push(new THREE.Vector3(x, y, z));
      }
    }

    const lineGeo = disposer.track(new THREE.BufferGeometry().setFromPoints(sampled));
    let edgeMat = zoneMatById.get(edge.feedZoneId);
    if (!edgeMat) {
      edgeMat = disposer.track(
        new THREE.LineBasicMaterial({ color: FEED_ZONE_DEBUG_PALETTE[0]! })
      );
      zoneMatById.set(edge.feedZoneId, edgeMat);
    }

    const line = new THREE.Line(lineGeo, edgeMat);
    line.name = `wg-edge-${edge.id}`;
    group.add(line);
  }

  return group;
}
