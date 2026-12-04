import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type RoadsideConfig,
  validateCityMapConfig,
  validateRoadsideConfig,
  validateSimSettingsConfig
} from '@config/index';
import {
  buildRoadsideBlockersFromCityMap,
  generateRoadsideDescriptors,
  generateRoadsideIfEnabled,
  isBlockedByCityLayout,
  RoadsideBudgetExceededError
} from '@render/index';
import { describe, expect, it, vi } from 'vitest';

const root = resolve(__dirname, '../..');
const roadsideCfg = validateRoadsideConfig(
  JSON.parse(readFileSync(join(root, 'configs/roadside.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);

describe('render/world/roadside-generator (15.A.1 deterministic data & budgets)', () => {
  it('generates identical descriptors for the same seed and different descriptors for a different seed', () => {
    const budget = simSettings.graphics!.roadsideBudget!;
    const run1 = generateRoadsideDescriptors(roadsideCfg, 68201, budget);
    const run2 = generateRoadsideDescriptors(roadsideCfg, 68201, budget);
    const otherSeed = generateRoadsideDescriptors(roadsideCfg, 99999, budget);

    expect(run1.length).toBeGreaterThan(0);
    expect(run1).toEqual(run2);
    expect(run1).not.toEqual(otherSeed);

    // Проверка антизеркальности: в правосторонней системе (-Z вперёд) есть объекты слева (X < 0) и справа (X > 0),
    // а остановки на правом борту (stop_1: z in [-85, -65], x > 0) не застроены.
    expect(run1.some((d) => d.position.x < 0)).toBe(true);
    expect(run1.some((d) => d.position.x > 0)).toBe(true);
    const onStop1Right = run1.filter(
      (d) => d.position.x > 0 && d.position.z >= -85 && d.position.z <= -65
    );
    expect(onStop1Right).toHaveLength(0);
  });

  it('throws RoadsideBudgetExceededError when descriptors exceed maxTotalInstances', () => {
    const tightConfig: RoadsideConfig = {
      ...roadsideCfg,
      categories: {
        ...roadsideCfg.categories,
        curb: {
          ...roadsideCfg.categories.curb,
          densityPerMeter: 5.0
        }
      }
    };

    expect(() =>
      generateRoadsideDescriptors(tightConfig, 123, {
        maxInstancesPerCategory: 5000,
        maxDrawCalls: 20,
        maxTotalInstances: 50
      })
    ).toThrow(RoadsideBudgetExceededError);
  });

  it('does not invoke generator function at all when graphics.roadside is false', () => {
    const generateSpy = vi.fn(generateRoadsideDescriptors);

    const resOff = generateRoadsideIfEnabled(simSettings.graphics, roadsideCfg, generateSpy);
    expect(resOff).toEqual([]);
    expect(generateSpy).not.toHaveBeenCalled();

    const resOn = generateRoadsideIfEnabled(
      { ...simSettings.graphics!, roadside: true },
      roadsideCfg,
      generateSpy
    );
    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(resOn.length).toBeGreaterThan(0);
  });

  it('omits descriptors inside exclusion z-intervals while keeping descriptors outside them', () => {
    const cfgWithExclusion: RoadsideConfig = {
      ...roadsideCfg,
      zones: [
        {
          id: 'test_zone',
          side: 'right',
          zStartM: -10,
          zEndM: -90,
          lateralOffsetMinM: 5.5,
          lateralOffsetMaxM: 26.0,
          allowedCategories: ['curb', 'tree', 'building']
        }
      ],
      exclusions: [{ id: 'stop_gap', side: 'right', zMinM: -50, zMaxM: -40 }]
    };

    const descriptors = generateRoadsideDescriptors(
      cfgWithExclusion,
      777,
      simSettings.graphics!.roadsideBudget
    );
    expect(descriptors.length).toBeGreaterThan(0);
    const insideExclusion = descriptors.filter((d) => d.position.z >= -50 && d.position.z <= -40);
    expect(insideExclusion).toHaveLength(0);
    expect(descriptors.some((d) => d.position.z > -40)).toBe(true);
    expect(descriptors.some((d) => d.position.z < -50)).toBe(true);
  });

  it('prevents buildings and trees from spawning on city roads, intersections, parks, lakes, or depots', () => {
    const cityMapCfg = validateCityMapConfig(
      JSON.parse(readFileSync(join(root, 'configs/city-map.json'), 'utf8'))
    );
    const debugCitySettings = validateSimSettingsConfig(
      JSON.parse(readFileSync(join(root, 'configs/sim-settings.debug-city.json'), 'utf8'))
    );
    const blockers = buildRoadsideBlockersFromCityMap(cityMapCfg);
    const descriptors = generateRoadsideDescriptors(
      roadsideCfg,
      roadsideCfg.seed,
      debugCitySettings.graphics!.roadsideBudget,
      blockers
    );

    expect(descriptors.length).toBeGreaterThan(20);
    // В городском режиме примитивные бордюры отключены (тротуары рисует city-road-renderer)
    expect(descriptors.some((d) => d.category === 'curb')).toBe(false);
    // Дома и деревья есть по обе стороны от Свердловского проспекта
    expect(descriptors.some((d) => d.category === 'building' && d.position.x > 10)).toBe(true);
    expect(descriptors.some((d) => d.category === 'building' && d.position.x < -19)).toBe(true);

    // Строгое доказательство: ни один объект не пересекается с дорогами/зонами/депо
    for (const d of descriptors) {
      expect(
        isBlockedByCityLayout(d.position.x, d.position.z, d.scale.x, d.scale.z, blockers)
      ).toBe(false);
    }
  });
});
