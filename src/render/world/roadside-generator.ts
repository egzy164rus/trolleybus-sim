import type {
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

/**
 * Детерминированный генератор дескрипторов придорожной среды (без Three.js).
 * При превышении лимитов RoadsideBudgetConfig немедленно выбрасывает RoadsideBudgetExceededError,
 * чтобы гарантировать предсказуемый бюджет памяти/draw calls (без тихой обрезки части трассы).
 */
export function generateRoadsideDescriptors(
  config: RoadsideConfig,
  seed: number,
  budget?: RoadsideBudgetConfig
): RoadsideObjectDescriptor[] {
  const rng = mulberry32(seed);
  const activeCategories = new Set<RoadsideCategory>();
  for (const zone of config.zones) {
    for (const cat of zone.allowedCategories) {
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
        const rule = config.categories[category];
        if (rule.densityPerMeter <= 0) continue;

        const stepM = 1 / rule.densityPerMeter;
        const count = Math.floor(lengthM / stepM);
        const latMin = Math.max(zone.lateralOffsetMinM, rule.lateralDistanceMinM);
        const latMax = Math.min(zone.lateralOffsetMaxM, rule.lateralDistanceMaxM);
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

          countByCategory[category] += 1;
          if (budget) {
            if (countByCategory[category] > budget.maxInstancesPerCategory) {
              throw new RoadsideBudgetExceededError(
                `Превышен бюджет инстансов категории '${category}': ${countByCategory[category]} > ${budget.maxInstancesPerCategory}`
              );
            }
            if (descriptors.length + 1 > budget.maxTotalInstances) {
              throw new RoadsideBudgetExceededError(
                `Превышен общий бюджет инстансов roadside: ${descriptors.length + 1} > ${budget.maxTotalInstances}`
              );
            }
          }

          descriptors.push({
            category,
            variant,
            position: {
              x: sideSign * lat,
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

  return descriptors;
}

export type GenerateRoadsideFn = (
  config: RoadsideConfig,
  seed: number,
  budget?: RoadsideBudgetConfig
) => RoadsideObjectDescriptor[];

/**
 * Точка вызова генератора с проверкой graphics.roadside:
 * при roadside !== true генератор не вызывается вообще.
 */
export function generateRoadsideIfEnabled(
  graphics: GraphicsSettingsConfig | undefined,
  config: RoadsideConfig,
  generateFn: GenerateRoadsideFn = generateRoadsideDescriptors
): RoadsideObjectDescriptor[] {
  if (graphics?.roadside !== true) {
    return [];
  }
  return generateFn(config, config.seed, graphics.roadsideBudget);
}
