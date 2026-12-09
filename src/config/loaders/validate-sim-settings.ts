import type {
  GraphicsSettingsConfig,
  RoadsideBudgetConfig,
  SimSettingsConfig,
  SwitchTraversalConfig
} from '../types/sim-settings';
import {
  assertFiniteNonNegative,
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

export const DEFAULT_CROSSING_ZONE_M = 0.5;
export const MAX_CROSSING_ZONE_M = 5.0;

// Консервативные дефолты и верхние пределы бюджета придорожной среды под мобильный WebGL2 (iPhone WebView):
// - <= 20 draw calls (InstancedMesh батчи по категориям/вариантам, чтобы не раздувать CPU overhead в WebGL2);
// - <= 5000 суммарных инстансов для удержания матриц/геометрии в лимите памяти iOS;
// - <= 2000 инстансов на категорию (две плотные категории дают 4000 < 5000, плюс защита от перекоса в одной категории).
export const DEFAULT_ROADSIDE_BUDGET: RoadsideBudgetConfig = {
  maxInstancesPerCategory: 600,
  maxDrawCalls: 12,
  maxTotalInstances: 1500
};
export const MAX_ROADSIDE_INSTANCES_PER_CATEGORY = 2000;
export const MAX_ROADSIDE_DRAW_CALLS = 20;
export const MAX_ROADSIDE_TOTAL_INSTANCES = 5000;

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
      if (graphics['debugHud'] !== undefined && typeof graphics['debugHud'] !== 'boolean') {
        issues.push('graphics.debugHud должен быть boolean');
      }
      if (graphics['roadside'] !== undefined && typeof graphics['roadside'] !== 'boolean') {
        issues.push('graphics.roadside должен быть boolean');
      }
      if (graphics['cityRoads'] !== undefined && typeof graphics['cityRoads'] !== 'boolean') {
        issues.push('graphics.cityRoads должен быть boolean');
      }
      if (graphics['cityDetails'] !== undefined && typeof graphics['cityDetails'] !== 'boolean') {
        issues.push('graphics.cityDetails должен быть boolean');
      }
      if (graphics['staticCity'] !== undefined && typeof graphics['staticCity'] !== 'boolean') {
        issues.push('graphics.staticCity должен быть boolean');
      }
      if (graphics['postFx'] !== undefined && typeof graphics['postFx'] !== 'boolean') {
        issues.push('graphics.postFx должен быть boolean');
      }
      if (graphics['chunkRadius'] !== undefined) {
        const cr = graphics['chunkRadius'];
        if (typeof cr !== 'number' || !Number.isInteger(cr) || cr < 1 || cr > 5) {
          issues.push('graphics.chunkRadius должен быть целым числом в [1..5]');
        }
      }
      const rb = graphics['roadsideBudget'];
      if (rb !== undefined) {
        if (!isRecord(rb)) {
          issues.push('graphics.roadsideBudget должен быть объектом');
        } else {
          const checkBudgetField = (
            val: unknown,
            label: string,
            maxLimit: number
          ): void => {
            if (!assertFinitePositive(val, label, issues)) return;
            if (!Number.isInteger(val)) {
              issues.push(`${label} должен быть целым числом (получено: ${val})`);
              return;
            }
            if (val > maxLimit) {
              issues.push(`${label} превышает допустимый предел ${maxLimit} (получено: ${val})`);
            }
          };

          checkBudgetField(
            rb['maxInstancesPerCategory'],
            'graphics.roadsideBudget.maxInstancesPerCategory',
            MAX_ROADSIDE_INSTANCES_PER_CATEGORY
          );
          checkBudgetField(
            rb['maxDrawCalls'],
            'graphics.roadsideBudget.maxDrawCalls',
            MAX_ROADSIDE_DRAW_CALLS
          );
          checkBudgetField(
            rb['maxTotalInstances'],
            'graphics.roadsideBudget.maxTotalInstances',
            MAX_ROADSIDE_TOTAL_INSTANCES
          );
        }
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

  const vehicleRaw = raw['vehicle'];
  if (vehicleRaw !== undefined) {
    if (!isRecord(vehicleRaw)) {
      issues.push('vehicle должен быть объектом');
    } else {
      const modelOk = [
        'ziu9',
        'ziu682_blue',
        'btz5276',
        'ziu682',
        'trolza5265',
        'trollino12',
        'sinara_v2',
        'cityliner',
        'ikarus260t',
        'ikarus280t',
        'sinara'
      ].includes(vehicleRaw['model'] as string);
      if (!modelOk) {
        issues.push(
          "vehicle.model должен быть 'ziu9', 'ziu682_blue', 'btz5276', 'ziu682', 'trolza5265', 'trollino12', 'sinara_v2', 'cityliner', 'ikarus260t', 'ikarus280t' или 'sinara'"
        );
      }
      if (
        vehicleRaw['livery'] !== undefined &&
        vehicleRaw['livery'] !== 'classic' &&
        vehicleRaw['livery'] !== 'modern' &&
        vehicleRaw['livery'] !== 'eco'
      ) {
        issues.push("vehicle.livery должен быть 'classic', 'modern' или 'eco'");
      }
      if (
        vehicleRaw['customModelUrl'] !== undefined &&
        (typeof vehicleRaw['customModelUrl'] !== 'string' ||
          vehicleRaw['customModelUrl'].trim().length === 0)
      ) {
        issues.push('vehicle.customModelUrl должен быть непустой строкой');
      }
    }
  }

  const envRaw = raw['environment'];
  if (envRaw !== undefined) {
    if (!isRecord(envRaw)) {
      issues.push('environment должен быть объектом');
    } else {
      if (
        envRaw['timeScale'] !== undefined &&
        (typeof envRaw['timeScale'] !== 'number' ||
          !Number.isFinite(envRaw['timeScale']) ||
          envRaw['timeScale'] < 0 ||
          envRaw['timeScale'] > 120)
      ) {
        issues.push('environment.timeScale должен быть числом в [0, 120]');
      }
      if (
        envRaw['dynamicWeather'] !== undefined &&
        typeof envRaw['dynamicWeather'] !== 'boolean'
      ) {
        issues.push('environment.dynamicWeather должен быть boolean');
      }
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('sim-settings', issues);
  }

  const parsed = raw as unknown as SimSettingsConfig;
  const normalizedGraphics: GraphicsSettingsConfig | undefined = parsed.graphics
    ? {
        ...parsed.graphics,
        debugHud: parsed.graphics.debugHud ?? false,
        roadside: parsed.graphics.roadside ?? false,
        cityRoads: parsed.graphics.cityRoads ?? false,
        cityDetails: parsed.graphics.cityDetails ?? false,
        roadsideBudget: parsed.graphics.roadsideBudget ?? DEFAULT_ROADSIDE_BUDGET
      }
    : undefined;
  const normalizedSwitchTraversal: SwitchTraversalConfig | undefined = parsed.switchTraversal
    ? {
        ...parsed.switchTraversal,
        crossingZoneM: parsed.switchTraversal.crossingZoneM ?? DEFAULT_CROSSING_ZONE_M
      }
    : undefined;
  return {
    ...parsed,
    ...(normalizedGraphics ? { graphics: normalizedGraphics } : {}),
    ...(normalizedSwitchTraversal ? { switchTraversal: normalizedSwitchTraversal } : {}),
    sound: parsed.sound ?? { enabled: true },
    vehicle: {
      model: parsed.vehicle?.model ?? 'ziu9',
      livery: parsed.vehicle?.livery ?? 'classic',
      ...(parsed.vehicle?.customModelUrl !== undefined
        ? { customModelUrl: parsed.vehicle.customModelUrl.trim() }
        : {})
    },
    environment: {
      timeScale: parsed.environment?.timeScale ?? 0.0018,
      dynamicWeather: parsed.environment?.dynamicWeather ?? true
    }
  };
}
