import type { AxleType, Side, Vec3 } from '@shared/index';

export interface TrolleybusDimensionsConfig {
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly wheelbase: number;
  /** Координата передней оси по Z относительно CoM (< 0, ближе к переду). */
  readonly frontAxleZ: number;
  /** Координата задней оси по Z относительно CoM (> 0, ближе к заду). */
  readonly rearAxleZ: number;
  readonly frontOverhang: number;
  readonly rearOverhang: number;
  /** Левая кромка кузова по X (< 0). */
  readonly leftSideX: number;
  /** Правая кромка кузова по X (> 0). */
  readonly rightSideX: number;
  readonly frontTrackWidth: number;
  readonly rearTrackWidth: number;
  /** Высота пола салона над уровнем дороги Y = 0. */
  readonly floorHeight: number;
  /** Высота крыши над уровнем дороги Y = 0. */
  readonly roofHeight: number;
  /** Высота центра масс над уровнем дороги Y = 0. */
  readonly centerOfMassY: number;
}

export interface TrolleybusMassConfig {
  readonly emptyMassKg: number;
  readonly maxPassengerMassKg: number;
  /** Диагональ тензора инерции [Ixx, Iyy, Izz], кг*м^2. */
  readonly inertiaDiagonal: Vec3;
}

export interface WheelConfig {
  readonly id: string;
  readonly side: Side;
  readonly axle: AxleType;
  /** Позиция точки крепления подвески относительно локального нуля (CoM_XZ, Y=0). */
  readonly position: Vec3;
  readonly radius: number;
  readonly width: number;
  readonly steerable: boolean;
  readonly driven: boolean;
  /** Только для визуала в render (задняя ось двускатная); в Rapier — 1 точка контакта. */
  readonly visualDual?: boolean;
  readonly suspensionRestLengthM: number;
  readonly suspensionStiffness: number;
  readonly suspensionDampingCompression: number;
  readonly suspensionDampingRebound: number;
  readonly maxSuspensionTravelM: number;
  readonly maxSuspensionForceN: number;
  readonly frictionSlip: number;
}

export interface DrivetrainConfig {
  readonly maxMotorTorqueNm: number;
  readonly maxPowerKw: number;
  readonly maxSpeedKmh: number;
  readonly maxReverseSpeedKmh: number;
  readonly gearRatio: number;
  /** Скорость нарастания тяги (имитация задержки ТЭД/ТСУ), 1/с. */
  readonly throttleRiseRatePerSec: number;
  readonly throttleFallRatePerSec: number;
  readonly regenMaxTorqueNm: number;
  readonly regenMinSpeedMps: number;
}

export interface BrakesConfig {
  readonly maxPneumaticTorqueNm: number;
  /** Задержка нарастания давления в пневмоприводе, с. */
  readonly pneumaticBuildDelaySec: number;
  readonly pneumaticReleaseDelaySec: number;
  readonly maxPressureBar: number;
  readonly handbrakeTorqueNm: number;
}

export interface SteeringConfig {
  readonly maxSteerAngleRad: number;
  readonly steerSpeedRadPerSec: number;
  /** Показатель нелинейности руля (>= 1.0; > 1.0 даёт мягкий околонулевой сектор). */
  readonly nonLinearityExponent: number;
  readonly highSpeedReductionFactor: number;
}

export interface DoorConfig {
  readonly id: string;
  /** Позиция центра проёма двери относительно (0,0,0); строго X > 0 (правый борт). */
  readonly position: Vec3;
  readonly width: number;
  readonly height: number;
  readonly openDurationSec: number;
  readonly closeDurationSec: number;
}

export interface CabinConfig {
  /** Позиция места водителя относительно (0,0,0); строго X < 0, Z < 0. */
  readonly driverSeat: Vec3;
  readonly doors: readonly DoorConfig[];
}

export interface PolesConfig {
  /** Основание левой штанги на крыше; строго X < 0. */
  readonly leftBase: Vec3;
  /** Основание правой штанги на крыше; строго X > 0. */
  readonly rightBase: Vec3;
  readonly poleLengthM: number;
  readonly shoeMassKg: number;
  readonly nominalWireHeightM: number;
  readonly upwardSpringForceN: number;
  readonly lateralCenteringStiffnessNmPerRad: number;
  readonly lateralDampingNmsPerRad: number;
  readonly maxYawDeviationRad: number;
  readonly maxLateralDisplacementM: number;
  readonly reattachDurationSec: number;
}

export interface TrolleybusConfig {
  readonly id: string;
  readonly name: string;
  /**
   * Есть ли у троллейбуса режим автономного хода (Синара): тяга от
   * виртуального аккумулятора, штанги убираются. Кнопка «Автономный ход»
   * в HUD показывается только при true (по умолчанию скрыта).
   */
  readonly hasAutonomousMode?: boolean;
  readonly dimensions: TrolleybusDimensionsConfig;
  readonly mass: TrolleybusMassConfig;
  readonly wheels: readonly WheelConfig[];
  readonly drivetrain: DrivetrainConfig;
  readonly brakes: BrakesConfig;
  readonly steering: SteeringConfig;
  readonly cabin: CabinConfig;
  readonly poles: PolesConfig;
}
