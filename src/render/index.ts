export {
  type DerailAudioContextLike,
  type DerailSoundOptions,
  DerailSoundPlayer
} from './audio/derail-sound';
export type { CameraMode } from './camera/camera-rig';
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
export { TrolleybusRenderer } from './trolleybus-renderer';
