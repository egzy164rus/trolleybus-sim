import type {
  CityMapConfig,
  GraphicsSettingsConfig,
  RoadsideBudgetConfig,
  RoadsideCategory,
  RoadsideConfig,
  RoadsideExclusionZoneConfig
} from '@config/index';

export interface RoadsideObjectDescriptor {
  readonly category: RoadsideCategory;
  readonly variant: number;
  readonly position: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly rotationYRad: number;
  readonly scale: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
}

export interface RoadsideRoadSegmentBlocker {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
  readonly halfClearanceM: number;
}

export interface RoadsideZoneBlocker {
  readonly x: number;
  readonly z: number;
  readonly halfWidthM: number;
  readonly halfDepthM: number;
}

export interface RoadsideCityCorridor {
  readonly centerX: number;
  readonly minBuildingLatM: number;
  readonly maxBuildingLatM: number;
  readonly minTreeLatM: number;
  readonly maxTreeLatM: number;
}

export interface RoadsideBlockers {
  readonly roadSegments: readonly RoadsideRoadSegmentBlocker[];
  readonly zoneRects: readonly RoadsideZoneBlocker[];
  readonly omitCurb?: boolean;
  readonly primaryCorridor?: RoadsideCityCorridor;
  readonly cityRoads?: readonly {
    readonly id: string;
    readonly widthM: number;
    readonly points: readonly (readonly [number, number])[];
  }[];
  readonly groundY?: number;
}

export class RoadsideBudgetExceededError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RoadsideBudgetExceededError';
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * t;
}

function isExcluded(
  z: number,
  side: 'left' | 'right',
  exclusions: readonly RoadsideExclusionZoneConfig[] | undefined
): boolean {
  if (!exclusions || exclusions.length === 0) return false;
  for (let i = 0; i < exclusions.length; i++) {
    const ex = exclusions[i]!;
    if (ex.side !== 'both' && ex.side !== side) continue;
    if (z >= ex.zMinM && z <= ex.zMaxM) return true;
  }
  return false;
}

export function pointToSegmentDistXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-8) {
    return Math.hypot(px - ax, pz - az);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const projX = ax + t * dx;
  const projZ = az + t * dz;
  return Math.hypot(px - projX, pz - projZ);
}

/**
 * Проверяет, пересекается ли объект (x, z) радиуса objRadiusM с дорогами, перекрёстками или зонами (озёра/парки/депо).
 */
export function isBlockedByCityLayout(
  x: number,
  z: number,
  width: number,
  depth: number,
  blockers: RoadsideBlockers | undefined
): boolean {
  if (!blockers) return false;
  const objRadius = Math.hypot(width, depth) * 0.5 + 0.6;

  for (let i = 0; i < blockers.roadSegments.length; i++) {
    const seg = blockers.roadSegments[i]!;
    const minX = Math.min(seg.ax, seg.bx) - seg.halfClearanceM - objRadius;
    const maxX = Math.max(seg.ax, seg.bx) + seg.halfClearanceM + objRadius;
    if (x < minX || x > maxX) continue;
    const minZ = Math.min(seg.az, seg.bz) - seg.halfClearanceM - objRadius;
    const maxZ = Math.max(seg.az, seg.bz) + seg.halfClearanceM + objRadius;
    if (z < minZ || z > maxZ) continue;

    const d = pointToSegmentDistXZ(x, z, seg.ax, seg.az, seg.bx, seg.bz);
    if (d < seg.halfClearanceM + objRadius) {
      return true;
    }
  }

  for (let i = 0; i < blockers.zoneRects.length; i++) {
    const rect = blockers.zoneRects[i]!;
    if (
      Math.abs(x - rect.x) < rect.halfWidthM + objRadius &&
      Math.abs(z - rect.z) < rect.halfDepthM + objRadius
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Строит исключающие зоны (дороги с тротуарами, озёра, парки, депо) из city-map.json,
 * чтобы дома и деревья roadside размещались строго внутри кварталов и не вылезали на асфальт.
 */
export function buildRoadsideBlockersFromCityMap(cityMap: CityMapConfig): RoadsideBlockers {
  const roadSegments: RoadsideRoadSegmentBlocker[] = [];
  for (const road of cityMap.roads) {
    const halfClearanceM = road.widthM * 0.5 + 3.2; // проезжая часть + тротуар 3м + зазор
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i]!;
      const b = road.points[i + 1]!;
      roadSegments.push({
        ax: a[0],
        az: a[1],
        bx: b[0],
        bz: b[1],
        halfClearanceM
      });
    }
  }

  const zoneRects: RoadsideZoneBlocker[] = [];
  for (const zone of cityMap.zones) {
    zoneRects.push({
      x: zone.x,
      z: zone.z,
      halfWidthM: zone.width * 0.5 + 2.0,
      halfDepthM: zone.depth * 0.5 + 2.0
    });
  }
  for (const depot of cityMap.depots) {
    zoneRects.push({
      x: depot.position.x,
      z: depot.position.z,
      halfWidthM: depot.radius + 4.0,
      halfDepthM: depot.radius + 4.0
    });
  }

  // Вычисляем ось главной север-юг магистрали (если есть) для симметричной застройки кварталов.
  const mainNorthSouthRoad =
    cityMap.roads.find((r) => r.id === 'road_sverdlovsky') ?? cityMap.roads[0];
  let primaryCorridor: RoadsideCityCorridor | undefined;
  if (mainNorthSouthRoad) {
    const midPt = mainNorthSouthRoad.points[Math.floor(mainNorthSouthRoad.points.length / 2)];
    const halfRoad = mainNorthSouthRoad.widthM * 0.5 + 3.2;
    primaryCorridor = {
      centerX: midPt ? midPt[0] : 0,
      minBuildingLatM: halfRoad + 11.0,
      maxBuildingLatM: halfRoad + 22.0,
      minTreeLatM: halfRoad + 2.2,
      maxTreeLatM: halfRoad + 5.5
    };
  }

  return {
    roadSegments,
    zoneRects,
    omitCurb: true,
    ...(primaryCorridor ? { primaryCorridor } : {}),
    cityRoads: cityMap.roads.map((r) => ({
      id: r.id,
      widthM: r.widthM,
      points: r.points
    })),
    groundY: cityMap.groundY
  };
}

/**
 * Детерминированный генератор дескрипторов придорожной среды (без Three.js).
 * При передаче `blockers` гарантирует, что ни один дом или дерево не попадёт на проезжую часть,
 * тротуар, перекрёсток, в парк, озеро или депо.
 */
export function generateRoadsideDescriptors(
  config: RoadsideConfig,
  seed: number,
  budget?: RoadsideBudgetConfig,
  blockers?: RoadsideBlockers
): RoadsideObjectDescriptor[] {
  const rng = mulberry32(seed);
  const activeCategories = new Set<RoadsideCategory>();
  for (const zone of config.zones) {
    for (const cat of zone.allowedCategories) {
      if (blockers?.omitCurb && cat === 'curb') continue;
      if (config.categories[cat].densityPerMeter > 0) {
        activeCategories.add(cat);
      }
    }
  }

  if (budget) {
    let requiredDrawCalls = 0;
    for (const cat of activeCategories) {
      requiredDrawCalls += config.categories[cat].variantsCount;
    }
    if (requiredDrawCalls > budget.maxDrawCalls) {
      throw new RoadsideBudgetExceededError(
        `Превышен бюджет draw calls для roadside: требуется ${requiredDrawCalls}, лимит ${budget.maxDrawCalls}`
      );
    }
  }

  const descriptors: RoadsideObjectDescriptor[] = [];
  const countByCategory: Record<RoadsideCategory, number> = {
    building: 0,
    curb: 0,
    tree: 0
  };

  const tryPushDescriptor = (desc: RoadsideObjectDescriptor): boolean => {
    if (
      isBlockedByCityLayout(
        desc.position.x,
        desc.position.z,
        desc.scale.x,
        desc.scale.z,
        blockers
      )
    ) {
      return false;
    }

    if (budget) {
      if (countByCategory[desc.category] + 1 > budget.maxInstancesPerCategory) {
        if (blockers) return false;
        throw new RoadsideBudgetExceededError(
          `Превышен бюджет инстансов категории '${desc.category}': ${countByCategory[desc.category] + 1} > ${budget.maxInstancesPerCategory}`
        );
      }
      if (descriptors.length + 1 > budget.maxTotalInstances) {
        if (blockers) return false;
        throw new RoadsideBudgetExceededError(
          `Превышен общий бюджет инстансов roadside: ${descriptors.length + 1} > ${budget.maxTotalInstances}`
        );
      }
    }

    countByCategory[desc.category] += 1;
    descriptors.push(desc);
    return true;
  };

  const corridorCenterX = blockers?.primaryCorridor?.centerX ?? 0;

  for (const zone of config.zones) {
    const zMin = Math.min(zone.zStartM, zone.zEndM);
    const zMax = Math.max(zone.zStartM, zone.zEndM);
    const lengthM = zMax - zMin;
    if (lengthM <= 0) continue;

    const sides: readonly ('left' | 'right')[] =
      zone.side === 'both' ? ['left', 'right'] : [zone.side];

    for (const side of sides) {
      // forward = -Z: left = X<0, right = X>0 (см. AGENTS.md координаты)
      const sideSign = side === 'left' ? -1 : 1;

      for (const category of zone.allowedCategories) {
        if (blockers?.omitCurb && category === 'curb') continue;
        const rule = config.categories[category];
        if (rule.densityPerMeter <= 0) continue;

        const stepM = 1 / rule.densityPerMeter;
        const count = Math.floor(lengthM / stepM);
        let latMin = Math.max(zone.lateralOffsetMinM, rule.lateralDistanceMinM);
        let latMax = Math.min(zone.lateralOffsetMaxM, rule.lateralDistanceMaxM);
        if (blockers?.primaryCorridor) {
          if (category === 'building') {
            latMin = blockers.primaryCorridor.minBuildingLatM;
            latMax = blockers.primaryCorridor.maxBuildingLatM;
          } else if (category === 'tree') {
            latMin = blockers.primaryCorridor.minTreeLatM;
            latMax = blockers.primaryCorridor.maxTreeLatM;
          }
        }
        const effLatMin = Math.min(latMin, latMax);
        const effLatMax = Math.max(latMin, latMax);

        for (let i = 0; i < count; i++) {
          const jitterZ = category === 'curb' ? 0 : (rng() - 0.5) * stepM * 0.45;
          const z = zMax - (i + 0.5) * stepM + jitterZ;
          if (z < zMin || z > zMax) continue;
          if (isExcluded(z, side, config.exclusions)) continue;

          const lat = lerp(effLatMin, effLatMax, rng());
          const width = lerp(rule.sizeRange.minWidthM, rule.sizeRange.maxWidthM, rng());
          const height = lerp(rule.sizeRange.minHeightM, rule.sizeRange.maxHeightM, rng());
          const depth = lerp(rule.sizeRange.minDepthM, rule.sizeRange.maxDepthM, rng());
          const variant = Math.floor(rng() * rule.variantsCount);

          let rotationYRad = 0;
          if (category === 'building') {
            rotationYRad = side === 'left' ? Math.PI * 0.5 : -Math.PI * 0.5;
          } else if (category === 'tree') {
            rotationYRad = rng() * Math.PI * 2;
          }

          tryPushDescriptor({
            category,
            variant,
            position: {
              x: corridorCenterX + sideSign * lat,
              y: config.groundY,
              z
            },
            rotationYRad,
            scale: {
              x: width,
              y: height,
              z: depth
            }
          });
        }
      }
    }
  }

  // Квартальная застройка вдоль остальных магистралей города (строго за тротуарами и вне всех blockers).
  if (blockers?.cityRoads && blockers.cityRoads.length > 0) {
    const bRule = config.categories.building;
    const tRule = config.categories.tree;
    const cityGroundY = blockers.groundY ?? config.groundY;

    for (const road of blockers.cityRoads) {
      const halfRoad = road.widthM * 0.5 + 3.2;
      for (let pIdx = 0; pIdx < road.points.length - 1; pIdx++) {
        const a = road.points[pIdx]!;
        const b = road.points[pIdx + 1]!;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const segLen = Math.hypot(dx, dz);
        if (segLen < 60) continue;

        const ux = dx / segLen;
        const uz = dz / segLen;
        const rx = -uz;
        const rz = ux;
        const roadYaw = Math.atan2(-ux, -uz);

        const stepM = 48;
        const numSteps = Math.floor(segLen / stepM);
        for (let sIdx = 1; sIdx < numSteps; sIdx++) {
          const s = sIdx * stepM + (rng() - 0.5) * 10;
          const cx = a[0] + ux * s;
          const cz = a[1] + uz * s;

          for (const sideSign of [-1, 1] as const) {
            const width = lerp(bRule.sizeRange.minWidthM, bRule.sizeRange.maxWidthM, rng());
            const height = lerp(bRule.sizeRange.minHeightM, bRule.sizeRange.maxHeightM, rng());
            const depth = lerp(bRule.sizeRange.minDepthM, bRule.sizeRange.maxDepthM, rng());
            const lat = halfRoad + Math.hypot(width, depth) * 0.5 + 3.0 + rng() * 9.0;

            tryPushDescriptor({
              category: 'building',
              variant: Math.floor(rng() * bRule.variantsCount),
              position: {
                x: cx + rx * sideSign * lat,
                y: cityGroundY,
                z: cz + rz * sideSign * lat
              },
              rotationYRad: roadYaw + (sideSign < 0 ? Math.PI * 0.5 : -Math.PI * 0.5),
              scale: { x: width, y: height, z: depth }
            });

            if (rng() < 0.65) {
              const tw = lerp(tRule.sizeRange.minWidthM, tRule.sizeRange.maxWidthM, rng());
              const th = lerp(tRule.sizeRange.minHeightM, tRule.sizeRange.maxHeightM, rng());
              const td = lerp(tRule.sizeRange.minDepthM, tRule.sizeRange.maxDepthM, rng());
              const tLat = halfRoad + Math.hypot(tw, td) * 0.5 + 1.5 + rng() * 2.5;
              tryPushDescriptor({
                category: 'tree',
                variant: Math.floor(rng() * tRule.variantsCount),
                position: {
                  x: cx + rx * sideSign * tLat,
                  y: cityGroundY,
                  z: cz + rz * sideSign * tLat
                },
                rotationYRad: rng() * Math.PI * 2,
                scale: { x: tw, y: th, z: td }
              });
            }
          }
        }
      }
    }
  }

  return descriptors;
}

export type GenerateRoadsideFn = (
  config: RoadsideConfig,
  seed: number,
  budget?: RoadsideBudgetConfig,
  blockers?: RoadsideBlockers
) => RoadsideObjectDescriptor[];

/**
 * Точка вызова генератора с проверкой graphics.roadside:
 * при roadside !== true генератор не вызывается вообще.
 */
export function generateRoadsideIfEnabled(
  graphics: GraphicsSettingsConfig | undefined,
  config: RoadsideConfig,
  generateFn: GenerateRoadsideFn = generateRoadsideDescriptors,
  blockers?: RoadsideBlockers
): RoadsideObjectDescriptor[] {
  if (graphics?.roadside !== true) {
    return [];
  }
  return generateFn(config, config.seed, graphics.roadsideBudget, blockers);
}
