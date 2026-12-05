export {
  buildStaticCityData,
  chunkCoord,
  chunkKey,
  pointToSegmentDistSq,
  STATIC_CITY_CHUNK_SIZE_M,
  STATIC_CITY_HALF_ROAD_M,
  STATIC_CITY_LANE_OFFSET_M,
  STATIC_CITY_ROAD_WIDTH_M,
  STATIC_CITY_WIRE_HEIGHT_M,
  STATIC_CITY_WIRE_SPACING_M,
  type StaticCityBuildResult
} from './city/static-city';
export { SimulationCore, type InitialVehiclePose } from './simulation/step';
export type { SnapshotPair } from './simulation/snapshot-buffer';

export {
  buildCityWireNetwork,
  type CityIntersection,
  type CityWireNetworkResult,
  type DepotStartPose,
  type DepotTurnaroundLoopSummary,
  generateWireFromMap,
  getDepotStartPose
} from './catenary/generate-wire-from-map';
export { wireGraphToCatenaryConfig } from './catenary/wire-graph-to-catenary';

export {
  evaluateSwitchTraversal,
  resetSwitchDerailCooldowns,
  SwitchTraversalEvaluator
} from './catenary/switch-traversal';
export {
  computeShiftNetEarningsRub,
  ENERGY_PRICE_PER_KWH_RUB,
  FINE_DOOR_PINCH_RUB,
  FINE_DOOR_VIOLATION_RUB,
  FINE_POLE_DEWIRE_RUB,
  FINE_RED_LIGHT_RUB,
  FINE_STOP_MISSED_RUB,
  FINE_STOP_REQUEST_IGNORED_RUB,
  FINE_TRAFFIC_COLLISION_RUB,
  ShiftEconomySystem,
  type ShiftEconomySnapshot,
  type ShiftStepInput,
  TICKET_PRICE_RUB
} from './economy/shift-economy';
export { computeWetRoadGrip, type WetRoadGripResult } from './physics/rapier-vehicle';
export {
  formatScheduleDelta,
  SCHEDULE_LATE_FINE_RUB,
  SCHEDULE_LATE_PENALTY_THRESHOLD_SEC,
  SCHEDULE_ON_TIME_BONUS_RUB,
  SCHEDULE_ON_TIME_TOLERANCE_SEC,
  type ScheduleArrivalOutcome,
  type ScheduleSnapshot,
  type ScheduleStatus,
  ScheduleSystem
} from './route/schedule-system';
export {
  AITrafficSystem,
  type AITrafficVehicleState,
  type TrafficCollisionEvent,
  type TrafficLanePath
} from './traffic/ai-traffic';
export {
  buildTrafficLightPosts,
  evaluateTrafficLightColor,
  TRAFFIC_LIGHT_CYCLE_SEC,
  TRAFFIC_LIGHT_GREEN_SEC,
  TRAFFIC_LIGHT_RED_SEC,
  TRAFFIC_LIGHT_YELLOW_SEC,
  TrafficLightSystem,
  type RedLightViolationEvent,
  type TrafficLightColor,
  type TrafficLightPost,
  type TrafficLightSnapshot
} from './traffic/traffic-lights';
export {
  WearSystem,
  type UpgradeId,
  type WearComponent,
  type WearPhysicsModifiers,
  type WearStateSnapshot,
  type WearStepInput
} from './vehicle/wear-system';
export type {
  EvaluateSwitchTraversalFn,
  PantographDerailEvent,
  SwitchTraversalDiagnostics,
  SwitchTraversalEvalOptions,
  SwitchTraversalInput,
  SwitchTraversalResult,
  SwitchTraversalStatus
} from './catenary/switch-traversal';

export type {
  CatenaryConfig,
  SimSettingsConfig,
  SwitchTraversalConfig,
  TrolleybusConfig
} from '@config/index';
export type {
  AxleType,
  DoorCommand,
  DoorSnapshot,
  PoleContactState,
  PoleDewireReason,
  PoleSnapshot,
  Quat,
  Side,
  SimControlCommand,
  SimEvent,
  SimSnapshot,
  SwitchTraversalReason,
  Vec2XZ,
  Vec3,
  VehicleStateSnapshot,
  WheelSnapshot
} from '@shared/index';
