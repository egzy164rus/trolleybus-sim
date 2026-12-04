import type { RoadsideCategory, RoadsideConfig } from '../types/roadside';
import {
  assertFiniteNonNegative,
  assertFiniteNumber,
  assertFinitePositive,
  assertNonEmptyString,
  ConfigValidationError,
  isRecord
} from './validation-error';

const ROADSIDE_CATEGORIES: readonly RoadsideCategory[] = ['building', 'curb', 'tree'];
const ROADSIDE_SIDES = new Set(['left', 'right', 'both']);

function isRoadsideCategory(val: unknown): val is RoadsideCategory {
  return val === 'building' || val === 'curb' || val === 'tree';
}

export function validateRoadsideConfig(raw: unknown): RoadsideConfig {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('roadside', ['Корень конфига должен быть объектом']);
  }

  assertNonEmptyString(raw['id'], 'id', issues);
  const seed = raw['seed'];
  if (typeof seed !== 'number' || !Number.isInteger(seed)) {
    issues.push(`seed должен быть целым числом (получено: ${String(seed)})`);
  }
  assertFiniteNumber(raw['groundY'], 'groundY', issues);

  const categoriesRaw = raw['categories'];
  if (!isRecord(categoriesRaw)) {
    issues.push('categories обязателен и должен быть объектом');
  } else {
    for (const cat of ROADSIDE_CATEGORIES) {
      const rule = categoriesRaw[cat];
      const prefix = `categories.${cat}`;
      if (!isRecord(rule)) {
        issues.push(`${prefix} обязателен`);
        continue;
      }

      assertFiniteNonNegative(rule['densityPerMeter'], `${prefix}.densityPerMeter`, issues);
      assertFinitePositive(rule['blockLengthM'], `${prefix}.blockLengthM`, issues);

      const variantsCount = rule['variantsCount'];
      if (typeof variantsCount !== 'number' || !Number.isInteger(variantsCount) || variantsCount < 1) {
        issues.push(`${prefix}.variantsCount должен быть целым числом >= 1`);
      }

      const latMinOk = assertFinitePositive(
        rule['lateralDistanceMinM'],
        `${prefix}.lateralDistanceMinM`,
        issues
      );
      const latMaxOk = assertFinitePositive(
        rule['lateralDistanceMaxM'],
        `${prefix}.lateralDistanceMaxM`,
        issues
      );
      if (
        latMinOk &&
        latMaxOk &&
        (rule['lateralDistanceMinM'] as number) > (rule['lateralDistanceMaxM'] as number)
      ) {
        issues.push(`${prefix}.lateralDistanceMinM не может быть больше lateralDistanceMaxM`);
      }

      const sizeRange = rule['sizeRange'];
      if (!isRecord(sizeRange)) {
        issues.push(`${prefix}.sizeRange обязателен`);
      } else {
        const minW = assertFinitePositive(sizeRange['minWidthM'], `${prefix}.sizeRange.minWidthM`, issues);
        const maxW = assertFinitePositive(sizeRange['maxWidthM'], `${prefix}.sizeRange.maxWidthM`, issues);
        if (minW && maxW && (sizeRange['minWidthM'] as number) > (sizeRange['maxWidthM'] as number)) {
          issues.push(`${prefix}.sizeRange.minWidthM <= maxWidthM нарушено`);
        }

        const minH = assertFinitePositive(sizeRange['minHeightM'], `${prefix}.sizeRange.minHeightM`, issues);
        const maxH = assertFinitePositive(sizeRange['maxHeightM'], `${prefix}.sizeRange.maxHeightM`, issues);
        if (minH && maxH && (sizeRange['minHeightM'] as number) > (sizeRange['maxHeightM'] as number)) {
          issues.push(`${prefix}.sizeRange.minHeightM <= maxHeightM нарушено`);
        }

        const minD = assertFinitePositive(sizeRange['minDepthM'], `${prefix}.sizeRange.minDepthM`, issues);
        const maxD = assertFinitePositive(sizeRange['maxDepthM'], `${prefix}.sizeRange.maxDepthM`, issues);
        if (minD && maxD && (sizeRange['minDepthM'] as number) > (sizeRange['maxDepthM'] as number)) {
          issues.push(`${prefix}.sizeRange.minDepthM <= maxDepthM нарушено`);
        }
      }
    }
  }

  const zonesRaw = raw['zones'];
  if (!Array.isArray(zonesRaw) || zonesRaw.length === 0) {
    issues.push('zones должен быть непустым массивом');
  } else {
    const zoneIds = new Set<string>();
    for (let i = 0; i < zonesRaw.length; i++) {
      const z = zonesRaw[i];
      const prefix = `zones[${i}]`;
      if (!isRecord(z)) {
        issues.push(`${prefix} должен быть объектом`);
        continue;
      }
      if (assertNonEmptyString(z['id'], `${prefix}.id`, issues)) {
        if (zoneIds.has(z['id'])) {
          issues.push(`Дублирующийся id зоны: ${z['id']}`);
        }
        zoneIds.add(z['id']);
      }
      if (typeof z['side'] !== 'string' || !ROADSIDE_SIDES.has(z['side'])) {
        issues.push(`${prefix}.side должен быть 'left', 'right' или 'both'`);
      }
      const zStartOk = assertFiniteNumber(z['zStartM'], `${prefix}.zStartM`, issues);
      const zEndOk = assertFiniteNumber(z['zEndM'], `${prefix}.zEndM`, issues);
      if (zStartOk && zEndOk && z['zStartM'] === z['zEndM']) {
        issues.push(`${prefix}.zStartM и zEndM не должны совпадать`);
      }

      const offMinOk = assertFinitePositive(
        z['lateralOffsetMinM'],
        `${prefix}.lateralOffsetMinM`,
        issues
      );
      const offMaxOk = assertFinitePositive(
        z['lateralOffsetMaxM'],
        `${prefix}.lateralOffsetMaxM`,
        issues
      );
      if (
        offMinOk &&
        offMaxOk &&
        (z['lateralOffsetMinM'] as number) > (z['lateralOffsetMaxM'] as number)
      ) {
        issues.push(`${prefix}.lateralOffsetMinM не может быть больше lateralOffsetMaxM`);
      }

      const allowed = z['allowedCategories'];
      if (!Array.isArray(allowed) || allowed.length === 0) {
        issues.push(`${prefix}.allowedCategories должен быть непустым массивом`);
      } else {
        for (let j = 0; j < allowed.length; j++) {
          if (!isRoadsideCategory(allowed[j])) {
            issues.push(`${prefix}.allowedCategories[${j}] имеет недопустимую категорию`);
          }
        }
      }
    }
  }

  const exclusionsRaw = raw['exclusions'];
  if (exclusionsRaw !== undefined) {
    if (!Array.isArray(exclusionsRaw)) {
      issues.push('exclusions должен быть массивом');
    } else {
      for (let i = 0; i < exclusionsRaw.length; i++) {
        const ex = exclusionsRaw[i];
        const prefix = `exclusions[${i}]`;
        if (!isRecord(ex)) {
          issues.push(`${prefix} должен быть объектом`);
          continue;
        }
        assertNonEmptyString(ex['id'], `${prefix}.id`, issues);
        if (typeof ex['side'] !== 'string' || !ROADSIDE_SIDES.has(ex['side'])) {
          issues.push(`${prefix}.side должен быть 'left', 'right' или 'both'`);
        }
        const zMinOk = assertFiniteNumber(ex['zMinM'], `${prefix}.zMinM`, issues);
        const zMaxOk = assertFiniteNumber(ex['zMaxM'], `${prefix}.zMaxM`, issues);
        if (zMinOk && zMaxOk && (ex['zMinM'] as number) >= (ex['zMaxM'] as number)) {
          issues.push(`${prefix}.zMinM должен быть строго меньше zMaxM`);
        }
      }
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('roadside', issues);
  }

  return raw as unknown as RoadsideConfig;
}
