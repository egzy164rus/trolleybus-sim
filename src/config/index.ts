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
  SimSettingsConfig,
  SoundConfig,
  SwitchTraversalConfig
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

export type {
  FeedNodeConfig,
  FeedZoneConfig,
  SectionInsulatorConfig,
  WireBranchDirection,
  WireEdge,
  WireEdgeType,
  WireGraph,
  WireNode,
  WireNodeType,
  WireSwitchConfig,
  WireSwitchMode,
  WireZigzagConfig,
  WorldVec3
} from './types/wire-graph';

export { validateCatenaryConfig } from './loaders/validate-catenary';
export { validateRouteConfig } from './loaders/validate-route';
export { validateSimSettingsConfig } from './loaders/validate-sim-settings';
export { validateStopsConfig } from './loaders/validate-stops';
export { validateTrolleybusConfig } from './loaders/validate-trolleybus';
export { validateWireGraphConfig } from './loaders/validate-wire-graph';
export { ConfigValidationError } from './loaders/validation-error';
