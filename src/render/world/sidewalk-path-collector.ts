import type { SidewalkPathInput } from './pedestrian-system';

export interface SidewalkRoadFeatureInput {
  readonly id: string;
  readonly highway: string;
  readonly widthM: number;
  readonly points: readonly (readonly [number, number])[];
}

export type SidewalkTileBounds = readonly [minX: number, minZ: number, maxX: number, maxZ: number];

interface RoadSegment {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly clearanceM: number;
}

const ROAD_GRID_CELL_M = 12;
const WALK_SAMPLE_STEP_M = 1;
const ROAD_EDGE_MARGIN_M = 0.75;
const TILE_EDGE_MARGIN_M = 10;
const MIN_WALK_RUN_M = 6;
const WALKWAY_HIGHWAYS = new Set(['footway', 'path', 'pedestrian', 'steps']);

function gridKey(x: number, z: number): string {
  return `${x},${z}`;
}

function offsetPolyline(
  points: readonly (readonly [number, number])[],
  offset: number
): Array<[number, number]> {
  const output: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(points.length - 1, i + 1)]!;
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    const length = Math.hypot(dx, dz) || 1;
    dx /= length;
    dz /= length;
    output.push([points[i]![0] - dz * offset, points[i]![1] + dx * offset]);
  }
  return output;
}

function pointIsWithinTile(
  x: number,
  z: number,
  bounds: SidewalkTileBounds | undefined
): boolean {
  if (!bounds) return true;
  return (
    x >= bounds[0] + TILE_EDGE_MARGIN_M &&
    z >= bounds[1] + TILE_EDGE_MARGIN_M &&
    x <= bounds[2] - TILE_EDGE_MARGIN_M &&
    z <= bounds[3] - TILE_EDGE_MARGIN_M
  );
}

function pointIsOnRoad(
  x: number,
  z: number,
  segments: readonly RoadSegment[],
  grid: ReadonlyMap<string, readonly number[]>
): boolean {
  const cellX = Math.floor(x / ROAD_GRID_CELL_M);
  const cellZ = Math.floor(z / ROAD_GRID_CELL_M);
  const indices = grid.get(gridKey(cellX, cellZ));
  if (!indices) return false;
  for (const index of indices) {
    const segment = segments[index]!;
    const dx = segment.x2 - segment.x1;
    const dz = segment.z2 - segment.z1;
    const lengthSquared = dx * dx + dz * dz;
    let t = lengthSquared > 0 ? ((x - segment.x1) * dx + (z - segment.z1) * dz) / lengthSquared : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const nearestX = segment.x1 + dx * t;
    const nearestZ = segment.z1 + dz * t;
    const ddx = x - nearestX;
    const ddz = z - nearestZ;
    if (ddx * ddx + ddz * ddz < segment.clearanceM * segment.clearanceM) return true;
  }
  return false;
}

/**
 * Строит безопасные пешеходные пути из road-линий.
 *
 * Все точки пути проверяются относительно всех проезжих сегментов тайла,
 * включая исходный road-id. Полилинии дискретизируются с шагом не более 1 м,
 * поэтому footway, пересекающий улицу между редкими OSM-вершинами, разрывается
 * до и после асфальта, а не протягивается сквозь перекрёсток.
 */
export function buildSafeSidewalkPaths(
  features: readonly SidewalkRoadFeatureInput[],
  bounds?: SidewalkTileBounds
): SidewalkPathInput[] {
  const roads: RoadSegment[] = [];
  const normalized: Array<{
    id: string;
    highway: string;
    widthM: number;
    walkway: boolean;
    points: Array<[number, number]>;
  }> = [];

  for (const feature of features) {
    const points: Array<[number, number]> = [];
    for (const p of feature.points) {
      const x = p[0];
      const z = p[1];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const last = points[points.length - 1];
      if (last && Math.hypot(last[0] - x, last[1] - z) < 1) continue;
      points.push([x, z]);
    }
    if (points.length < 2) continue;

    const walkway = WALKWAY_HIGHWAYS.has(feature.highway);
    const widthM = Number.isFinite(feature.widthM) && feature.widthM > 2 ? feature.widthM : 7;
    normalized.push({ id: feature.id, highway: feature.highway, widthM, walkway, points });
    if (walkway) continue;

    const clearanceM = widthM * 0.5 + ROAD_EDGE_MARGIN_M;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      roads.push({ x1: a[0], z1: a[1], x2: b[0], z2: b[1], clearanceM });
    }
  }

  const roadGrid = new Map<string, number[]>();
  for (let i = 0; i < roads.length; i++) {
    const segment = roads[i]!;
    const minCellX = Math.floor((Math.min(segment.x1, segment.x2) - segment.clearanceM) / ROAD_GRID_CELL_M);
    const maxCellX = Math.floor((Math.max(segment.x1, segment.x2) + segment.clearanceM) / ROAD_GRID_CELL_M);
    const minCellZ = Math.floor((Math.min(segment.z1, segment.z2) - segment.clearanceM) / ROAD_GRID_CELL_M);
    const maxCellZ = Math.floor((Math.max(segment.z1, segment.z2) + segment.clearanceM) / ROAD_GRID_CELL_M);
    for (let x = minCellX; x <= maxCellX; x++) {
      for (let z = minCellZ; z <= maxCellZ; z++) {
        const key = gridKey(x, z);
        const indices = roadGrid.get(key);
        if (indices) indices.push(i);
        else roadGrid.set(key, [i]);
      }
    }
  }

  const output: SidewalkPathInput[] = [];
  for (const feature of normalized) {
    const offsets = feature.walkway ? [0] : [feature.widthM * 0.5 + 1.2, -(feature.widthM * 0.5 + 1.2)];
    for (const offset of offsets) {
      const line = offset === 0 ? feature.points : offsetPolyline(feature.points, offset);
      let run: Array<[number, number]> = [];
      let runLength = 0;
      let runIndex = 0;

      const flush = (): void => {
        if (run.length >= 2 && runLength >= MIN_WALK_RUN_M) {
          const side = offset > 0 ? 'R' : offset < 0 ? 'L' : 'C';
          output.push({ id: `${feature.id}:${side}:${runIndex}`, points: run });
          runIndex++;
        }
        run = [];
        runLength = 0;
      };

      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]!;
        const b = line[i]!;
        const segmentLength = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (segmentLength < 0.01) continue;
        const sampleCount = Math.max(1, Math.ceil(segmentLength / WALK_SAMPLE_STEP_M));
        const firstSample = i === 1 ? 0 : 1;
        for (let sample = firstSample; sample <= sampleCount; sample++) {
          const t = sample / sampleCount;
          const x = a[0] + (b[0] - a[0]) * t;
          const z = a[1] + (b[1] - a[1]) * t;
          if (
            !pointIsWithinTile(x, z, bounds) ||
            pointIsOnRoad(x, z, roads, roadGrid)
          ) {
            flush();
            continue;
          }
          const last = run[run.length - 1];
          if (last) runLength += Math.hypot(x - last[0], z - last[1]);
          run.push([x, z]);
        }
      }
      flush();
    }
  }
  return output;
}
