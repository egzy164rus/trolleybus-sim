import type { SimSettingsConfig, SwitchTraversalConfig } from '../types/sim-settings';
import {
  assertFiniteNonNegative,
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

export const DEFAULT_CROSSING_ZONE_M = 0.5;
export const MAX_CROSSING_ZONE_M = 5.0;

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
      if (graphics['debugWireGraph'] !== undefined && typeof graphics['debugWireGraph'] !== 'boolean') {
        issues.push('graphics.debugWireGraph должен быть boolean');
      }
    }
  }

  const switchTraversal = raw['switchTraversal'];
  if (switchTraversal !== undefined) {
    if (!isRecord(switchTraversal)) {
      issues.push('switchTraversal должен быть объектом');
    } else {
      const tolOk = assertFinitePositive(
        switchTraversal['lateralToleranceM'],
        'switchTraversal.lateralToleranceM',
        issues
      );
      const branchThreshOk = assertFinitePositive(
        switchTraversal['branchSelectThresholdM'],
        'switchTraversal.branchSelectThresholdM',
        issues
      );
      if (
        tolOk &&
        branchThreshOk &&
        (switchTraversal['branchSelectThresholdM'] as number) >=
          (switchTraversal['lateralToleranceM'] as number)
      ) {
        issues.push(
          'switchTraversal.branchSelectThresholdM должен быть строго меньше switchTraversal.lateralToleranceM'
        );
      }
      const minSpeedOk = assertFiniteNonNegative(
        switchTraversal['minSpeedMps'],
        'switchTraversal.minSpeedMps',
        issues
      );
      const maxSpeedOk = assertFinitePositive(
        switchTraversal['maxSpeedMps'],
        'switchTraversal.maxSpeedMps',
        issues
      );
      if (
        minSpeedOk &&
        maxSpeedOk &&
        (switchTraversal['maxSpeedMps'] as number) <= (switchTraversal['minSpeedMps'] as number)
      ) {
        issues.push('switchTraversal.maxSpeedMps должен быть строго больше switchTraversal.minSpeedMps');
      }
      let lockDistanceOk = false;
      if (switchTraversal['lockDistanceM'] !== undefined) {
        lockDistanceOk = assertFiniteNonNegative(
          switchTraversal['lockDistanceM'],
          'switchTraversal.lockDistanceM',
          issues
        );
      }
      const crossingZoneRaw = switchTraversal['crossingZoneM'];
      if (crossingZoneRaw !== undefined) {
        const crossingZoneOk = assertFinitePositive(
          crossingZoneRaw,
          'switchTraversal.crossingZoneM',
          issues
        );
        if (crossingZoneOk) {
          const cz = crossingZoneRaw as number;
          if (cz >= MAX_CROSSING_ZONE_M) {
            issues.push(
              `switchTraversal.crossingZoneM должен быть строго меньше ${MAX_CROSSING_ZONE_M} м (получено: ${cz})`
            );
          }
          if (lockDistanceOk && cz >= (switchTraversal['lockDistanceM'] as number)) {
            issues.push(
              'switchTraversal.crossingZoneM должен быть строго меньше switchTraversal.lockDistanceM'
            );
          }
        }
      } else if (
        lockDistanceOk &&
        DEFAULT_CROSSING_ZONE_M >= (switchTraversal['lockDistanceM'] as number)
      ) {
        issues.push(
          'switchTraversal.crossingZoneM (по умолчанию 0.5) должен быть строго меньше switchTraversal.lockDistanceM'
        );
      }
      assertFinitePositive(
        switchTraversal['derailCooldownS'],
        'switchTraversal.derailCooldownS',
        issues
      );
    }
  }

  const sound = raw['sound'];
  if (sound !== undefined) {
    if (!isRecord(sound)) {
      issues.push('sound должен быть объектом');
    } else if (typeof sound['enabled'] !== 'boolean') {
      issues.push('sound.enabled должен быть boolean');
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('sim-settings', issues);
  }

  const parsed = raw as unknown as SimSettingsConfig;
  const normalizedSwitchTraversal: SwitchTraversalConfig | undefined = parsed.switchTraversal
    ? {
        ...parsed.switchTraversal,
        crossingZoneM: parsed.switchTraversal.crossingZoneM ?? DEFAULT_CROSSING_ZONE_M
      }
    : undefined;
  return {
    ...parsed,
    ...(normalizedSwitchTraversal ? { switchTraversal: normalizedSwitchTraversal } : {}),
    sound: parsed.sound ?? { enabled: true }
  };
}
