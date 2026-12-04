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

export interface GraphicsSettingsConfig {
  readonly shadowsEnabled: boolean;
  readonly shadowMapSize: number;
  readonly shadowMapType: ShadowMapTypeSetting;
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
}
