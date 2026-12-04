import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type CityMapConfig,
  validateCityMapConfig,
  validateWireGraphConfig,
  type WireGraph
} from '@config/index';
import { buildCityWireNetwork, generateWireFromMap } from '@core/index';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');

function loadCityMap(): CityMapConfig {
  const raw = JSON.parse(readFileSync(join(root, 'configs/city-map.json'), 'utf8')) as unknown;
  return validateCityMapConfig(raw);
}

function buildDirectedAdj(graph: WireGraph): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    adj.set(node.id, []);
  }
  for (const edge of graph.edges) {
    adj.get(edge.fromNodeId)?.push(edge.toNodeId);
  }
  return adj;
}

function bfsReachable(adj: Map<string, string[]>, startId: string): Set<string> {
  const visited = new Set<string>([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return visited;
}

function findNearestNodeId(graph: WireGraph, x: number, z: number): string {
  let bestId = '';
  let bestDist = Infinity;
  for (const node of graph.nodes) {
    const d = Math.hypot(node.position.x - x, node.position.z - z);
    if (d < bestDist) {
      bestDist = d;
      bestId = node.id;
    }
  }
  return bestId;
}

describe('core/catenary/generate-wire-from-map (15.B Chelyabinsk data-driven map & depot loops)', () => {
  it('loads city-map.json without errors, has lakes, parks, 4 depots, wide avenues (20-30m), and >= 30 stops', () => {
    const cityMap = loadCityMap();

    const lakeIds = new Set(cityMap.zones.filter((z) => z.type === 'lake').map((z) => z.id));
    const parkIds = new Set(cityMap.zones.filter((z) => z.type === 'park').map((z) => z.id));
    const depotIds = new Set(cityMap.depots.map((d) => d.id));

    expect(lakeIds.has('lake_smolino')).toBe(true);
    expect(lakeIds.has('lake_pervoe')).toBe(true);
    expect(lakeIds.has('lake_shershni')).toBe(true);
    expect(parkIds.has('park_gagarin')).toBe(true);
    expect(parkIds.has('park_pobedy')).toBe(true);

    expect(depotIds.has('depot_1_chtz')).toBe(true);
    expect(depotIds.has('depot_2_pershino')).toBe(true);
    expect(depotIds.has('depot_3_moldavskaya')).toBe(true);
    expect(depotIds.has('depot_4_amz')).toBe(true);

    for (const road of cityMap.roads) {
      expect(road.widthM).toBeGreaterThanOrEqual(20);
      expect(road.widthM).toBeLessThanOrEqual(30);
      expect(road.twoWay).toBe(true);
    }

    expect(cityMap.stops.length).toBeGreaterThanOrEqual(30);
  });

  it('has zero dead ends in generated WireGraph (every vertex degree >= 2, closed through depot turnaround loops)', () => {
    const cityMap = loadCityMap();
    const { graph, depotLoops } = buildCityWireNetwork(cityMap);
    validateWireGraphConfig(graph);

    const inDeg = new Map<string, number>();
    const outDeg = new Map<string, number>();
    for (const node of graph.nodes) {
      inDeg.set(node.id, 0);
      outDeg.set(node.id, 0);
    }
    for (const edge of graph.edges) {
      outDeg.set(edge.fromNodeId, (outDeg.get(edge.fromNodeId) ?? 0) + 1);
      inDeg.set(edge.toNodeId, (inDeg.get(edge.toNodeId) ?? 0) + 1);
    }

    for (const node of graph.nodes) {
      const inc = inDeg.get(node.id) ?? 0;
      const out = outDeg.get(node.id) ?? 0;
      expect(inc, `node ${node.id} (${node.type}) inDegree`).toBeGreaterThanOrEqual(1);
      expect(out, `node ${node.id} (${node.type}) outDegree`).toBeGreaterThanOrEqual(1);
      expect(inc + out, `node ${node.id} total degree`).toBeGreaterThanOrEqual(2);
    }

    expect(depotLoops).toHaveLength(cityMap.depots.length);
  });

  it('maintains >= 400 m distance between stops', () => {
    const cityMap = loadCityMap();
    const graph = generateWireFromMap(cityMap);

    for (let i = 0; i < cityMap.stops.length; i++) {
      for (let j = i + 1; j < cityMap.stops.length; j++) {
        const a = cityMap.stops[i]!;
        const b = cityMap.stops[j]!;
        const dist = Math.hypot(a.x - b.x, a.z - b.z);
        expect(dist, `${a.id} <-> ${b.id}`).toBeGreaterThanOrEqual(400);
      }
    }

    for (const stop of cityMap.stops) {
      const nearestId = findNearestNodeId(graph, stop.x, stop.z);
      const node = graph.nodes.find((n) => n.id === nearestId)!;
      expect(Math.hypot(node.position.x - stop.x, node.position.z - stop.z)).toBeLessThan(80);
    }
  });

  it('connects Moldavskaya <-> AMZ in both directions and connects every depot to every other depot', () => {
    const cityMap = loadCityMap();
    const { graph, depotLoops } = buildCityWireNetwork(cityMap);
    validateWireGraphConfig(graph);
    const adj = buildDirectedAdj(graph);

    const stopMold = cityMap.stops.find((s) => s.id === 'stop_moldavskaya')!;
    const stopAmz = cityMap.stops.find((s) => s.id === 'stop_amz')!;
    const nMold = findNearestNodeId(graph, stopMold.x, stopMold.z);
    const nAmz = findNearestNodeId(graph, stopAmz.x, stopAmz.z);

    expect(bfsReachable(adj, nMold).has(nAmz)).toBe(true);
    expect(bfsReachable(adj, nAmz).has(nMold)).toBe(true);

    // От любого депо до любого другого депо
    for (const srcLoop of depotLoops) {
      const reachable = bfsReachable(adj, srcLoop.nodeIds[0]!);
      for (const dstLoop of depotLoops) {
        expect(
          reachable.has(dstLoop.nodeIds[0]!),
          `${srcLoop.depotId} -> ${dstLoop.depotId}`
        ).toBe(true);
      }
    }
  });

  it('generates bidirectional wires on right side of avenues and switch nodes at intersections', () => {
    const cityMap = loadCityMap();
    const { graph, intersections } = buildCityWireNetwork(cityMap);

    const switches = graph.nodes.filter((n) => n.type === 'switch');
    expect(switches.length).toBeGreaterThanOrEqual(20);
    expect(intersections.length).toBeGreaterThan(0);

    // Двусторонние провода на пр. Ленина: полоса на восток (+X) на z = +wireLaneOffsetM,
    // встречная на запад (-X) на z = -wireLaneOffsetM
    const leninaFwd = graph.nodes.find(
      (n) =>
        n.position.x > 100 &&
        n.position.x < 500 &&
        Math.abs(n.position.z - cityMap.wireLaneOffsetM) < 0.05
    );
    const leninaRev = graph.nodes.find(
      (n) =>
        n.position.x > 100 &&
        n.position.x < 500 &&
        Math.abs(n.position.z + cityMap.wireLaneOffsetM) < 0.05
    );
    expect(leninaFwd).toBeDefined();
    expect(leninaRev).toBeDefined();
  });
});
