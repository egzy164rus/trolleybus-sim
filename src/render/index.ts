export { CrowdAudioPlayer } from './audio/crowd-audio';
export {
  type DerailAudioContextLike,
  type DerailSoundOptions,
  DerailSoundPlayer
} from './audio/derail-sound';
export {
  computeWearDiagnosticLevels,
  type WearAudioOptions,
  WearAudioPlayer,
  type WearAudioUpdateInput,
  type WearDiagnosticLevels
} from './audio/wear-audio';
export {
  CameraController,
  type CameraControllerOptions,
  isUiControlEventTarget
} from './camera/camera-controller';
export {
  CAMERA_AUTO_RETURN_DELAY_S,
  CAMERA_AUTO_RETURN_MIN_SPEED_KMH,
  CAMERA_COCKPIT_MAX_PITCH_RAD,
  CAMERA_COCKPIT_MAX_YAW_RAD,
  CAMERA_MAX_DISTANCE_M,
  CAMERA_MAX_PITCH_RAD,
  CAMERA_MIN_DISTANCE_M,
  CAMERA_MIN_PITCH_RAD,
  type CameraMode,
  CameraRig
} from './camera/camera-rig';
export {
  LIVERY_PALETTE,
  PARK_MODEL_META,
  type TurnSignalState,
  type VehicleLiveryType,
  type VehicleModelType
} from './vehicle/trolleybus-mesh';
export {
  type DayNightMode,
  EnvironmentSystem,
  type WeatherMode
} from './world/environment-system';
export {
  OriginShiftManager,
  type OriginShiftStepResult
} from './world/origin-shift';
export { StaticCityChunkStreamer } from './world/static-city-chunks';
export { TileManager } from './world/tiles/tile-manager';
export type { TileManagerEvent, TileManagerStats, TileManifest } from './world/tiles/tile-manager';
export {
  createTileSource,
  FallbackTileSource,
  fetchWithTimeout,
  LocalTileSource,
  YandexDiskTileSource,
  yandexResourceUrl,
  YANDEX_PUBLIC_KEY
} from './world/tiles/tile-source';
export type { TileSource, TileSourceMode } from './world/tiles/tile-source';
export { buildTileGroup, createTileMaterials } from './world/tiles/tile-geometry';
export {
  DERAIL_REASON_MESSAGES,
  DERAIL_TOAST_DURATION_S,
  DerailToast,
  getDerailToastMessage
} from './hud/derail-toast';
export {
  POLE_DERAIL_ANIM_DURATION_S,
  POLE_STOWED_PITCH_RAD,
  PoleVisualAnimator
} from './trolleybus/pole-visual';
export {
  buildRoadsideBlockersFromCityMap,
  type GenerateRoadsideFn,
  isBlockedByCityLayout,
  RoadsideBudgetExceededError,
  type RoadsideBlockers,
  type RoadsideCityCorridor,
  type RoadsideObjectDescriptor,
  type RoadsideRoadSegmentBlocker,
  type RoadsideZoneBlocker,
  generateRoadsideDescriptors,
  generateRoadsideIfEnabled
} from './world/roadside-generator';
export { createRoadsideMesh, ROADSIDE_CATEGORIES } from './world/roadside-renderer';
export {
  buildCityRenderDescriptors,
  type CityQuadDescriptor,
  type CityRenderLayer
} from './world/city-map-geometry';
export { createCityRoadMesh } from './world/city-road-renderer';
export {
  CITY_ZONE_DETAILS_BUDGET,
  type CityDepotHangarDescriptor,
  type CityParkTreeDescriptor,
  type CityZoneDetailsPlan,
  type CityZonePlaneDescriptor,
  DEFAULT_CITY_DETAILS_SEED,
  generateCityZoneDetails
} from './world/city-zone-details';
export { createCityZoneMesh } from './world/city-zone-renderer';
export { DepotUpgradeRenderer } from './world/depot-renderer';
export { PassengerRenderer } from './world/passenger-renderer';
export { StreetLightSystem } from './world/street-light-renderer';
export { TrafficLightRenderer } from './world/traffic-light-renderer';
export { TrafficVehicleRenderer } from './world/traffic-vehicle-renderer';
export { buildSafeSidewalkPaths } from './world/sidewalk-path-collector';
export type {
  SidewalkRoadFeatureInput,
  SidewalkTileBounds
} from './world/sidewalk-path-collector';
export { WheelSplashSystem } from './world/wheel-splash-system';
export { TrolleybusRenderer } from './trolleybus-renderer';
export type { TrafficCorridorInput } from './world/newmap-traffic';
export type { SidewalkPathInput } from './world/pedestrian-system';
