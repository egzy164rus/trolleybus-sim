export type {
  CatenaryConfig,
  CatenarySegmentConfig,
  CatenarySwitchConfig,
  SwitchMode
} from './types/catenary';
export type { RouteConfig, RouteStopScheduleConfig } from './types/route';
export type {
  ComfortThresholdsConfig,
  GraphicsSettingsConfig,
  PoleReverseRuleConfig,
  ScoringWeightsConfig,
  ShadowMapTypeSetting,
  SimSettingsConfig
} from './types/sim-settings';
export type { StopConfig, StopsConfig } from './types/stops';
export type {
  BrakesConfig,
  CabinConfig,
  DoorConfig,
  DrivetrainConfig,
  PolesConfig,
  SteeringConfig,
  TrolleybusConfig,
  TrolleybusDimensionsConfig,
  TrolleybusMassConfig,
  WheelConfig
} from './types/trolleybus';

export { validateCatenaryConfig } from './loaders/validate-catenary';
export { validateRouteConfig } from './loaders/validate-route';
export { validateSimSettingsConfig } from './loaders/validate-sim-settings';
export { validateStopsConfig } from './loaders/validate-stops';
export { validateTrolleybusConfig } from './loaders/validate-trolleybus';
export { ConfigValidationError } from './loaders/validation-error';
