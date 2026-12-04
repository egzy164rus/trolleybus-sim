import type { StopsConfig } from '../types/stops';
import {
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

export function validateStopsConfig(raw: unknown): StopsConfig {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('stops', ['Корень конфига должен быть объектом']);
  }

  if (typeof raw['id'] !== 'string' || raw['id'].length === 0) {
    issues.push('id должен быть непустой строкой');
  }
  assertFinitePositive(raw['passengerMassKgPerPerson'], 'passengerMassKgPerPerson', issues);
  assertFinitePositive(raw['boardingRatePerSec'], 'boardingRatePerSec', issues);

  const stops = raw['stops'];
  if (!Array.isArray(stops) || stops.length === 0) {
    issues.push('stops должен содержать хотя бы 1 остановку');
  } else {
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      if (!isRecord(s)) {
        issues.push(`stops[${i}] должен быть объектом`);
        continue;
      }
      if (typeof s['id'] !== 'string' || s['id'].length === 0) {
        issues.push(`stops[${i}].id обязателен`);
      }
      if (typeof s['name'] !== 'string' || s['name'].length === 0) {
        issues.push(`stops[${i}].name обязателен`);
      }
      const pos = s['position'];
      if (!isRecord(pos)) {
        issues.push(`stops[${i}].position должен быть объектом { x, y, z }`);
      } else {
        assertFiniteNumber(pos['x'], `stops[${i}].position.x`, issues);
        assertFiniteNumber(pos['y'], `stops[${i}].position.y`, issues);
        assertFiniteNumber(pos['z'], `stops[${i}].position.z`, issues);
      }

      assertFinitePositive(s['lengthM'], `stops[${i}].lengthM`, issues);

      if (s['side'] !== 'right') {
        issues.push(`stops[${i}].side должен быть 'right' (двери только справа)`);
      }

      assertFiniteNumber(s['forwardYawRad'], `stops[${i}].forwardYawRad`, issues);

      const wait = s['waitingPassengers'];
      if (
        typeof wait !== 'number' ||
        !Number.isInteger(wait) ||
        wait < 0
      ) {
        issues.push(`stops[${i}].waitingPassengers должен быть целым >= 0`);
      }

      const alight = s['alightRatio'];
      if (
        assertFiniteNumber(alight, `stops[${i}].alightRatio`, issues) &&
        (alight < 0 || alight > 1)
      ) {
        issues.push(`stops[${i}].alightRatio должен быть в [0..1]`);
      }
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('stops', issues);
  }

  return raw as unknown as StopsConfig;
}
