import type { SimSettingsConfig } from '../types/sim-settings';
import {
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

export function validateSimSettingsConfig(raw: unknown): SimSettingsConfig {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('sim-settings', ['Корень конфига должен быть объектом']);
  }

  const fixedHz = raw['fixedHz'];
  if (assertFinitePositive(fixedHz, 'fixedHz', issues)) {
    if (fixedHz < 120 || fixedHz > 240) {
      issues.push(`fixedHz должен быть в диапазоне [120..240] (получено: ${fixedHz})`);
    }
  }

  assertFinitePositive(raw['maxFrameDeltaSec'], 'maxFrameDeltaSec', issues);
  assertFinitePositive(raw['gravityMps2'], 'gravityMps2', issues);
  assertFiniteNumber(raw['groundY'], 'groundY', issues);

  const rev = raw['poleReverseRule'];
  if (!isRecord(rev)) {
    issues.push('poleReverseRule обязателен');
  } else {
    assertFinitePositive(
      rev['reverseMaxTravelMeters'],
      'poleReverseRule.reverseMaxTravelMeters',
      issues
    );
    assertFinitePositive(
      rev['reverseMaxSpeedMps'],
      'poleReverseRule.reverseMaxSpeedMps',
      issues
    );
  }

  const comfort = raw['comfort'];
  if (!isRecord(comfort)) {
    issues.push('comfort обязателен');
  } else {
    assertFinitePositive(comfort['passengerJoltJerkMps3'], 'comfort.passengerJoltJerkMps3', issues);
    assertFinitePositive(comfort['hardBrakeAccelMps2'], 'comfort.hardBrakeAccelMps2', issues);
    assertFinitePositive(comfort['hardLateralAccelMps2'], 'comfort.hardLateralAccelMps2', issues);
  }

  const scoring = raw['scoring'];
  if (!isRecord(scoring)) {
    issues.push('scoring обязателен');
  } else {
    assertFinitePositive(scoring['stopPrecisionMeters'], 'scoring.stopPrecisionMeters', issues);
    assertFiniteNumber(scoring['poleDewirePenalty'], 'scoring.poleDewirePenalty', issues);
    assertFiniteNumber(scoring['passengerJoltPenalty'], 'scoring.passengerJoltPenalty', issues);
    assertFiniteNumber(
      scoring['scheduleLatePenaltyPerSec'],
      'scoring.scheduleLatePenaltyPerSec',
      issues
    );
  }

  const graphics = raw['graphics'];
  if (graphics !== undefined) {
    if (!isRecord(graphics)) {
      issues.push('graphics должен быть объектом');
    } else {
      if (typeof graphics['shadowsEnabled'] !== 'boolean') {
        issues.push('graphics.shadowsEnabled должен быть boolean');
      }
      const size = graphics['shadowMapSize'];
      if (size !== 512 && size !== 1024 && size !== 2048 && size !== 4096) {
        issues.push('graphics.shadowMapSize должен быть одним из [512, 1024, 2048, 4096]');
      }
      const type = graphics['shadowMapType'];
      if (type !== 'basic' && type !== 'pcf' && type !== 'auto') {
        issues.push("graphics.shadowMapType должен быть 'basic', 'pcf' или 'auto'");
      }
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('sim-settings', issues);
  }

  return raw as unknown as SimSettingsConfig;
}
