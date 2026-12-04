import type { CatenaryConfig } from '../types/catenary';
import {
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

function normalizeAngleRad(angle: number): number {
  let a = angle;
  while (a <= -Math.PI) a += Math.PI * 2;
  while (a > Math.PI) a -= Math.PI * 2;
  return a;
}

function assertVec3(
  raw: unknown,
  label: string,
  issues: string[]
): raw is { x: number; y: number; z: number } {
  if (!isRecord(raw)) {
    issues.push(`${label} должен быть объектом { x, y, z }`);
    return false;
  }
  const okX = assertFiniteNumber(raw['x'], `${label}.x`, issues);
  const okY = assertFiniteNumber(raw['y'], `${label}.y`, issues);
  const okZ = assertFiniteNumber(raw['z'], `${label}.z`, issues);
  return okX && okY && okZ;
}

export function validateCatenaryConfig(raw: unknown): CatenaryConfig {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('catenary', ['Корень конфига должен быть объектом']);
  }

  if (typeof raw['id'] !== 'string' || raw['id'].length === 0) {
    issues.push('id должен быть непустой строкой');
  }
  assertFinitePositive(raw['nominalWireHeightM'], 'nominalWireHeightM', issues);
  assertFinitePositive(raw['defaultWireSpacingM'], 'defaultWireSpacingM', issues);

  if (raw['zigzagAmplitudeM'] !== undefined) {
    const zigAmp = raw['zigzagAmplitudeM'];
    if (assertFiniteNumber(zigAmp, 'zigzagAmplitudeM', issues) && zigAmp < 0) {
      issues.push('zigzagAmplitudeM не может быть < 0');
    }
  }
  if (raw['zigzagPeriodM'] !== undefined) {
    const zigPer = raw['zigzagPeriodM'];
    if (assertFiniteNumber(zigPer, 'zigzagPeriodM', issues)) {
      const topAmp = raw['zigzagAmplitudeM'];
      if (typeof topAmp === 'number' && topAmp > 0 && zigPer <= 0) {
        issues.push('zigzagPeriodM должен быть > 0 при zigzagAmplitudeM > 0');
      }
    }
  }

  const segments = raw['segments'];
  if (!Array.isArray(segments) || segments.length === 0) {
    issues.push('segments должен содержать хотя бы 1 сегмент');
  } else {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!isRecord(seg)) {
        issues.push(`segments[${i}] должен быть объектом`);
        continue;
      }
      if (typeof seg['id'] !== 'string' || seg['id'].length === 0) {
        issues.push(`segments[${i}].id обязателен`);
      }
      const okStart = assertVec3(seg['start'], `segments[${i}].start`, issues);
      const okEnd = assertVec3(seg['end'], `segments[${i}].end`, issues);
      assertFinitePositive(seg['wireSpacingM'], `segments[${i}].wireSpacingM`, issues);
      const zigAmp = seg['zigzagAmplitudeM'];
      if (assertFiniteNumber(zigAmp, `segments[${i}].zigzagAmplitudeM`, issues) && zigAmp < 0) {
        issues.push(`segments[${i}].zigzagAmplitudeM не может быть < 0`);
      }
      const zigPer = seg['zigzagPeriodM'];
      if (assertFiniteNumber(zigPer, `segments[${i}].zigzagPeriodM`, issues)) {
        if (typeof zigAmp === 'number' && zigAmp > 0 && zigPer <= 0) {
          issues.push(
            `segments[${i}].zigzagPeriodM должен быть > 0 при zigzagAmplitudeM > 0`
          );
        }
      }

      if (okStart && okEnd) {
        const s = seg['start'] as { x: number; z: number };
        const e = seg['end'] as { x: number; z: number };
        const lenXZ = Math.hypot(e.x - s.x, e.z - s.z);
        if (lenXZ < 0.1) {
          issues.push(`segments[${i}] имеет нулевую длину в горизонтальной плоскости XZ`);
        }
      }
    }
  }

  const switches = raw['switches'];
  if (!Array.isArray(switches)) {
    issues.push('switches должен быть массивом');
  } else {
    for (let i = 0; i < switches.length; i++) {
      const sw = switches[i];
      if (!isRecord(sw)) {
        issues.push(`switches[${i}] должен быть объектом`);
        continue;
      }
      if (typeof sw['id'] !== 'string' || sw['id'].length === 0) {
        issues.push(`switches[${i}].id обязателен`);
      }
      const mode = sw['switchMode'];
      if (mode !== 'positionPole' && mode !== 'currentDraw' && mode !== 'manual') {
        issues.push(
          `switches[${i}].switchMode должен быть 'positionPole' | 'currentDraw' | 'manual'`
        );
      }
      const branchSide = sw['branchSide'];
      if (branchSide !== 'left' && branchSide !== 'right') {
        issues.push(`switches[${i}].branchSide должен быть 'left' или 'right'`);
      }

      const okIn = assertVec3(sw['inputNode'], `switches[${i}].inputNode`, issues);
      const okSplit = assertVec3(sw['splitNode'], `switches[${i}].splitNode`, issues);
      const okMain = assertVec3(sw['mainBranchEnd'], `switches[${i}].mainBranchEnd`, issues);
      const okBranch = assertVec3(sw['branchEnd'], `switches[${i}].branchEnd`, issues);

      assertFinitePositive(sw['wireSpacingM'], `switches[${i}].wireSpacingM`, issues);
      assertFinitePositive(sw['maxPassSpeedKmh'], `switches[${i}].maxPassSpeedKmh`, issues);
      assertFinitePositive(
        sw['lateralSelectThresholdM'],
        `switches[${i}].lateralSelectThresholdM`,
        issues
      );

      if (sw['branchSides'] !== undefined) {
        const bs = sw['branchSides'];
        if (!Array.isArray(bs) || bs.length === 0 || bs.length > 2) {
          issues.push(`switches[${i}].branchSides должен быть непустым массивом из 1..2 сторон`);
        } else {
          for (const item of bs) {
            if (item !== 'left' && item !== 'right') {
              issues.push(`switches[${i}].branchSides содержит недопустимую сторону`);
            }
          }
        }
      }

      if (okIn && okSplit && okMain && okBranch) {
        const inp = sw['inputNode'] as { x: number; z: number };
        const spl = sw['splitNode'] as { x: number; z: number };
        const main = sw['mainBranchEnd'] as { x: number; z: number };
        const br = sw['branchEnd'] as { x: number; z: number };

        const fwdX = spl.x - inp.x;
        const fwdZ = spl.z - inp.z;
        const fwdLen = Math.hypot(fwdX, fwdZ);
        if (fwdLen < 0.1) {
          issues.push(`switches[${i}] имеет нулевой входной участок (inputNode -> splitNode)`);
        } else {
          const mainVecX = main.x - spl.x;
          const mainVecZ = main.z - spl.z;
          const brVecX = br.x - spl.x;
          const brVecZ = br.z - spl.z;

          if (Math.hypot(mainVecX, mainVecZ) < 0.1) {
            issues.push(`switches[${i}].mainBranchEnd совпадает со splitNode`);
          }
          if (Math.hypot(brVecX, brVecZ) < 0.1) {
            issues.push(`switches[${i}].branchEnd совпадает со splitNode`);
          }

          if (mainVecX * fwdX + mainVecZ * fwdZ <= 0) {
            issues.push(`switches[${i}].mainBranchEnd направлен назад относительно входа`);
          }
          if (brVecX * fwdX + brVecZ * fwdZ <= 0) {
            issues.push(`switches[${i}].branchEnd направлен назад относительно входа`);
          }

          // В системе (X+ восток, Z+ юг, Y+ вверх, вид сверху):
          // delta = normalize(atan2(br.z, br.x) - atan2(main.z, main.x)) в (-π, π].
          // delta < 0 => ответвление ВЛЕВО по ходу движения; delta > 0 => ВПРАВО.
          const mainAngle = Math.atan2(mainVecZ, mainVecX);
          const branchAngle = Math.atan2(brVecZ, brVecX);
          const delta = normalizeAngleRad(branchAngle - mainAngle);

          if (Math.abs(delta) < 1e-4 || Math.abs(Math.abs(delta) - Math.PI) < 1e-4) {
            issues.push(
              `switches[${i}]: ветка branchEnd совпадает с main или противоположна (delta=${delta.toFixed(4)} рад)`
            );
          } else {
            const actualSide = delta < 0 ? 'left' : 'right';
            if (actualSide !== branchSide) {
              issues.push(
                `switches[${i}]: branchSide='${branchSide}', но геометрия уходит в '${actualSide}' (delta=${delta.toFixed(3)} рад, риск зеркалирования!)`
              );
            }
          }
        }
      }
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('catenary', issues);
  }

  return raw as unknown as CatenaryConfig;
}
