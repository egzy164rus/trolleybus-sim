import type { AxleType, Quat, Side, Vec3 } from './math';

export type PoleContactState = 'on_wire' | 'dewired' | 'stowed' | 'reattaching';

export type PoleDewireReason =
  | 'none'
  | 'excessive_lateral_angle'
  | 'excessive_speed_bump'
  | 'wrong_switch_direction'
  | 'reverse_with_poles_up'
  | 'wire_gap';

export interface PoleSnapshot {
  /** 'left' (X < 0) или 'right' (X > 0) по ходу движения. */
  readonly side: Side;
  readonly contactState: PoleContactState;
  readonly lastDewireReason: PoleDewireReason;
  readonly baseWorld: Vec3;
  readonly shoeWorld: Vec3;
  readonly shoeLocal: Vec3;
  /** Угол поворота штанги по курсу относительно оси +Z (+ влево / - вправо). */
  readonly yawOffsetRad: number;
  /** Угол подъёма штанги над горизонталью крыши, рад. */
  readonly pitchRad: number;
  /** Вертикальная сила прижима башмака к проводу, Н. */
  readonly contactForceN: number;
  /** Поперечное смещение башмака от основания (X < 0 влево, X > 0 вправо), м. */
  readonly lateralDeviationM: number;
  readonly wireId: string | null;
}

export interface WheelSnapshot {
  readonly id: string;
  readonly side: Side;
  readonly axle: AxleType;
  readonly worldPosition: Vec3;
  readonly steerAngleRad: number;
  readonly spinAngleRad: number;
  readonly suspensionCompressionM: number;
  readonly isGrounded: boolean;
}

export interface DoorSnapshot {
  readonly id: string;
  /** 0 = полностью закрыта, 1 = полностью открыта. */
  readonly openRatio: number;
  readonly isBlocked: boolean;
}

export type StopAccuracyResult = 'none' | 'perfect' | 'ok' | 'missed';

export interface StopPassengerSnapshot {
  readonly activeStopId: string | null;
  readonly activeStopName: string | null;
  readonly inStopZone: boolean;
  readonly waitingPassengers: number;
  readonly passengersOnBoard: number;
  readonly maxPassengers?: number;
  readonly passengerMassKg: number;
  readonly bumperErrorM: number;
  readonly lastStopResult: StopAccuracyResult;
  readonly ratingScore: number;
  readonly doorInterlockActive: boolean;
  readonly doorBlockReason: string | null;
}

export type SwitchTraversalReason =
  | 'out_of_tolerance'
  | 'too_slow'
  | 'too_fast'
  | 'no_edge';

export type SimEvent =
  | {
      readonly type: 'pole_dewired';
      readonly simTimeSec: number;
      readonly side: Side;
      readonly reason: PoleDewireReason;
    }
  | {
      readonly type: 'pole_reattached';
      readonly simTimeSec: number;
      readonly side: Side;
    }
  | {
      readonly type: 'passenger_jolt';
      readonly simTimeSec: number;
      readonly jerkMps3: number;
      readonly direction: 'forward' | 'backward' | 'lateral';
    }
  | {
      readonly type: 'switch_passed';
      readonly simTimeSec: number;
      readonly switchId: string;
      readonly selectedBranch: 'main' | 'branch';
      readonly success: boolean;
    }
  | {
      readonly type: 'pantograph_derail';
      readonly simTimeSec: number;
      readonly switchNodeId: string;
      readonly selectedEdgeId: string | null;
      readonly reason: SwitchTraversalReason;
    }
  | {
      readonly type: 'stop_perfect';
      readonly simTimeSec: number;
      readonly stopId: string;
      readonly bumperErrorM: number;
    }
  | {
      readonly type: 'stop_missed';
      readonly simTimeSec: number;
      readonly stopId: string;
      readonly bumperErrorM: number;
      readonly passedWithoutStopping: boolean;
    }
  | {
      readonly type: 'door_open_rejected';
      readonly simTimeSec: number;
      readonly reason: string;
    }
  | {
      readonly type: 'door_traction_penalty';
      readonly simTimeSec: number;
    }
  | {
      readonly type: 'door_pinch_penalty';
      readonly simTimeSec: number;
    }
  | {
      readonly type: 'route_completed';
      readonly simTimeSec: number;
      readonly routeId: string;
      readonly elapsedTimeSec: number;
      readonly ratingScore: number;
      readonly finalGrade: RouteGrade;
    };

export interface ComfortSnapshot {
  readonly joltCount: number;
  readonly hardBrakeCount: number;
  readonly hardTurnCount: number;
  readonly comfortPenaltyTotal: number;
  readonly comfortIndex: number;
  readonly lastAlertMessage: string | null;
}

export type RouteStatus = 'active' | 'completed';
export type RouteGrade = 'A' | 'B' | 'C' | 'D';

export interface RouteSnapshot {
  readonly routeId: string;
  readonly routeName: string;
  readonly status: RouteStatus;
  readonly elapsedTimeSec: number;
  readonly currentStopIndex: number;
  readonly totalStops: number;
  readonly nextStopId: string | null;
  readonly nextStopName: string | null;
  readonly nextStopScheduledTimeSec: number;
  readonly scheduleDeltaSec: number;
  readonly distanceToNextStopM: number;
  readonly dewireCount: number;
  readonly joltCount: number;
  readonly switchesOk: number;
  readonly switchesTotal: number;
  readonly stopsPerfect: number;
  readonly stopsMissed: number;
  readonly totalPassengersServed: number;
  readonly finalGrade: RouteGrade;
}

export type SwitchPreviewDirection = 'neutral' | 'left' | 'right';

export type SwitchTraversalStatus = 'ok' | 'derail' | 'locked';

export interface SwitchTraversalDiagnostics {
  readonly usedVehicleForwardFallback: boolean;
}

export type SwitchTraversalResult =
  | {
      readonly status: 'ok';
      readonly selectedEdgeId: string;
      readonly diagnostics?: SwitchTraversalDiagnostics;
    }
  | {
      readonly status: 'locked';
      readonly selectedEdgeId: string;
      readonly diagnostics?: SwitchTraversalDiagnostics;
    }
  | {
      readonly status: 'derail';
      readonly selectedEdgeId: string | null;
      readonly reason: SwitchTraversalReason;
      readonly diagnostics?: SwitchTraversalDiagnostics;
    };

export type PantographDerailEvent = Extract<SimEvent, { readonly type: 'pantograph_derail' }>;

export interface SwitchSnapshot {
  readonly id: string;
  readonly inApproachZone: boolean;
  readonly previewDirection: SwitchPreviewDirection;
  readonly selectedBranch: 'main' | 'branch';
  readonly status: 'approaching' | 'ok' | 'fail';
}

export interface VehicleStateSnapshot {
  /** Позиция центра масс в мире, Y=0 — плоскость дороги в статике. */
  readonly position: Vec3;
  /** Ориентация в правой системе координат (Three.js-совместимая, без конвертаций). */
  readonly rotation: Quat;
  readonly linearVelocity: Vec3;
  readonly angularVelocity: Vec3;
  /** Проекция скорости на локальное направление вперёд (-Z), м/с (+ = вперёд). */
  readonly forwardSpeedMps: number;
  readonly lateralAccelMps2: number;
  readonly longitudinalAccelMps2: number;
  readonly longitudinalJerkMps3: number;
  /** Текущий угол поворота управляемых передних колёс (+ = влево), рад. */
  readonly steerAngleRad: number;
  readonly reverseGear: boolean;
  readonly handbrakeActive: boolean;
  /** Есть ли тяговое напряжение (обе штанги на проводе). */
  readonly hasTractionPower: boolean;
  readonly motorTorqueNm: number;
  readonly regenBrakeTorqueNm: number;
  readonly pneumaticBrakePressureBar: number;
  /** Текущее нажатие педали тормоза [0..1] для мгновенной индикации стоп-сигналов. */
  readonly brakePedal?: number;
  /** Углы Эйлера для HUD/отладки: yaw (+ влево), pitch, roll (+ крен вправо). */
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly rollRad: number;
  /** Мировая позиция токоприёмника (середина башмаков поднятых штанг), м. */
  readonly pantographWorldPos?: Vec3;
}

export type TrafficLightColor = 'green' | 'yellow' | 'red';

export interface TrafficLightPostView {
  readonly id: string;
  readonly postX: number;
  readonly postZ: number;
  readonly approachDirX: number;
  readonly approachDirZ: number;
}

export interface TrafficLightProvider {
  getPostColor(post: TrafficLightPostView): TrafficLightColor;
}

export interface TrafficVehicleView {
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
  readonly colorIndex: number;
}

/**
 * Снимок состояния симуляции на границе core -> render / HUD.
 * Строго readonly снаружи; в core переиспользуется без аллокаций на тик.
 */
export interface SimSnapshot {
  readonly tick: number;
  readonly simTimeSec: number;
  readonly vehicle: VehicleStateSnapshot;
  /** Всегда 2 штанги: [0] = левая (X < 0), [1] = правая (X > 0). */
  readonly poles: readonly [PoleSnapshot, PoleSnapshot];
  readonly wheels: readonly WheelSnapshot[];
  readonly doors: readonly DoorSnapshot[];
  readonly switches: readonly SwitchSnapshot[];
  readonly stopState: StopPassengerSnapshot;
  readonly comfort: ComfortSnapshot;
  readonly route: RouteSnapshot;
  readonly events: readonly SimEvent[];
  /** Результат оценки прохождения ближайшей стрелки WireGraph на текущем тике (если впереди есть стрелка). */
  readonly switchTraversal?: SwitchTraversalResult | null;
  /** Причина последнего схода штанг на стрелке (для HUD и диагностики). */
  readonly lastDerailReason?: SwitchTraversalReason | null;
  /** Симуляционное время последнего схода штанг на стрелке, с. */
  readonly lastDerailAtS?: number | null;
}
