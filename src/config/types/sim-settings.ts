export interface PoleReverseRuleConfig {
  /**
   * Стартовый допуск отката назад с поднятыми штангами, м.
   * TODO [ШАГ 6-7]: затюнить по результатам физики штанг.
   */
  readonly reverseMaxTravelMeters: number;
  readonly reverseMaxSpeedMps: number;
}

export interface ComfortThresholdsConfig {
  readonly passengerJoltJerkMps3: number;
  readonly hardBrakeAccelMps2: number;
  readonly hardLateralAccelMps2: number;
}

export interface ScoringWeightsConfig {
  readonly stopPrecisionMeters: number;
  readonly poleDewirePenalty: number;
  readonly passengerJoltPenalty: number;
  readonly scheduleLatePenaltyPerSec: number;
}

export type ShadowMapTypeSetting = 'basic' | 'pcf' | 'auto';

export interface RoadsideBudgetConfig {
  readonly maxInstancesPerCategory: number;
  readonly maxDrawCalls: number;
  readonly maxTotalInstances: number;
}

export interface GraphicsSettingsConfig {
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowMapType: ShadowMapTypeSetting;
  readonly debugWireGraph?: boolean;
  readonly debugHud?: boolean;
  readonly roadside?: boolean;
  readonly cityRoads?: boolean;
  readonly cityDetails?: boolean;
  readonly staticCity?: boolean;
  /** Блок5: пост-обработка (SMAA + Bloom на десктопе, MSAA на мобильном). По умолчанию true. */
  readonly postFx?: boolean;
  readonly chunkRadius?: number;
  readonly roadsideBudget?: RoadsideBudgetConfig;
}

export interface SwitchTraversalConfig {
  /** Допуск по поперечному смещению башмака штанги относительно оси стрелки, м. */
  readonly lateralToleranceM: number;
  /** Порог поперечного смещения (м), за пределами которого выбирается ответвление в сторону branchDirection. */
  readonly branchSelectThresholdM: number;
  /** Минимальная допустимая скорость прохождения стрелки, м/с. */
  readonly minSpeedMps: number;
  /** Максимальная допустимая скорость прохождения стрелки, м/с. */
  readonly maxSpeedMps: number;
  /**
   * Дистанция до узла стрелки (м), на которой стрелка фиксируется.
   * По умолчанию берётся из switchConfig.lockDistanceM узла WireGraph.
   */
  readonly lockDistanceM?: number;
  /** Половина зоны фактического пересечения узла стрелки (|distanceToSwitchM| <= crossingZoneM), м. */
  readonly crossingZoneM: number;
  /** Длительность блокировки/восстановления после схода штанги, с. */
  readonly derailCooldownS: number;
}

export interface SoundConfig {
  readonly enabled: boolean;
}

export type VehicleModelSetting =
  | 'ziu9'
  | 'ziu682_blue'
  | 'btz5276'
  | 'ziu682'
  | 'trolza5265'
  | 'trollino12'
  | 'sinara_v2'
  | 'cityliner'
  | 'ikarus260t'
  | 'ikarus280t'
  | 'sinara';
export type VehicleLiverySetting = 'classic' | 'modern' | 'eco';

export interface VehicleVisualSettingsConfig {
  readonly model: VehicleModelSetting;
  readonly livery?: VehicleLiverySetting;
  readonly customModelUrl?: string;
}

export interface EnvironmentSettingsConfig {
  readonly timeScale: number;
  readonly dynamicWeather: boolean;
}

export interface SimSettingsConfig {
  /** Частота фиксированного шага симуляции (120..240 Гц). */
  readonly fixedHz: number;
  readonly maxFrameDeltaSec: number;
  readonly gravityMps2: number;
  /** Высота плоскости дороги (по умолчанию 0). */
  readonly groundY: number;
  readonly poleReverseRule: PoleReverseRuleConfig;
  readonly comfort: ComfortThresholdsConfig;
  readonly scoring: ScoringWeightsConfig;
  readonly graphics?: GraphicsSettingsConfig;
  readonly switchTraversal?: SwitchTraversalConfig;
  readonly sound?: SoundConfig;
  readonly vehicle?: VehicleVisualSettingsConfig;
  readonly environment?: EnvironmentSettingsConfig;
}
