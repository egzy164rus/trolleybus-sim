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
  FINE_STOP_MISSED_RUB,
  ShiftEconomySystem,
  type ShiftEconomySnapshot,
  type ShiftStepInput,
  TICKET_PRICE_RUB
} from './economy/shift-economy';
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
