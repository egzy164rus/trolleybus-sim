import RAPIER from '@dimforge/rapier3d-compat';
import type { SimSettingsConfig, TrolleybusConfig } from '@config/index';
import type { Quat, Vec3, WheelSnapshot } from '@shared/index';

/**
 * Единая конвенция осей Rapier <-> Simulation Core:
 * - Мировая и локальная система: +Y вверх, -Z вперёд, +X вправо.
 * - Rapier DynamicRayCastVehicleController: indexUpAxis = 1 (+Y), indexForwardAxis = 2 (Z).
 * - Ось вращения колёс WHEEL_AXLE_CS = (-1, 0, 0): (-X) × (+Y) = (-Z), что соответствует движению вперёд.
 *   Если меняем WHEEL_AXLE_CS — перепроверить unit-тестами «газ -> -Z» и «steerNorm > 0 -> +Δyaw»!
 */
export const WHEEL_AXLE_CS = { x: -1, y: 0, z: 0 } as const;
export const WHEEL_DIRECTION_CS = { x: 0, y: -1, z: 0 } as const;
export const INDEX_UP_AXIS = 1;
export const INDEX_FORWARD_AXIS = 2;

/**
 * В Rapier положительная ось индекса 2 (Z) — это +Z, а у нас вперёд — это -Z.
 * Поэтому прямая тяга вперёд в Rapier имеет знак -1.
 */
export const FORWARD_AXIS_SIGN = -1;

/**
 * Пол мира Rapier: квадрат [-H, H] × [-H, H] (верхняя грань на y = groundY).
 * Карта «Челяба 2» занимает X ∈ [-4631, 12500], Z ∈ [-8648, 10445], а маршруты
 * vehicle_paths доходят до X = 11700 и Z = ±8300 — пол обязан покрывать всю проезжую
 * часть с запасом, иначе троллейбус проваливается сквозь текстуры дороги за краем коллайдера.
 */
export const RAPIER_GROUND_HALF_EXTENT_M = 15000;

/**
 * Производный знак поворота руля, зависящий от WHEEL_AXLE_CS:
 * при WHEEL_AXLE_CS = (-1, 0, 0) положительный угол steering в Rapier поворачивает нос к -X (+Δyaw, влево).
 * Если меняем WHEEL_AXLE_CS — перепроверить тестом steerNorm > 0 -> +Δyaw.
 */
export const STEERING_SIGN = WHEEL_AXLE_CS.x < 0 ? 1 : -1;

/**
 * Конвертация vehicle-local Y (где 0 = уровень дороги под ТС) в мировую Y центра масс Rapier RigidBody.
 */
export function vehicleLocalYToRapierBodyY(vehicleLocalY: number, centerOfMassY: number): number {
  return vehicleLocalY + centerOfMassY;
}

/**
 * Конвертация точки крепления подвески колеса из vehicle-local (Y=0 дорога) в CoM-local Rapier.
 */
export function vehicleLocalWheelYToRapier(wheelLocalY: number, centerOfMassY: number): number {
  return wheelLocalY - centerOfMassY;
}

/**
 * Конвертация позиции RigidBody (CoM) обратно в vehicle-local уровень дороги (Y_road).
 */
export function rapierBodyYToVehicleLocal(rapierBodyY: number, centerOfMassY: number): number {
  return rapierBodyY - centerOfMassY;
}

export interface MutableWheelOutput {
  id: string;
  side: 'left' | 'right';
  axle: 'front' | 'rear';
  worldPosition: { x: number; y: number; z: number };
  steerAngleRad: number;
  spinAngleRad: number;
  suspensionCompressionM: number;
  isGrounded: boolean;
}

export interface RapierVehiclePose {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number; w: number };
  linearVelocity: { x: number; y: number; z: number };
  angularVelocity: { x: number; y: number; z: number };
  forwardSpeedMps: number;
  yawRad: number;
  pitchRad: number;
  rollRad: number;
}

/**
 * Адаптер физического мира Rapier для одного троллейбуса.
 * Инкапсулирует WASM-объекты и конвертацию систем координат Rapier <-> Core.
 */
export class RapierVehicleAdapter {
  private readonly vehicleCfg: TrolleybusConfig;
  private readonly simSettings: SimSettingsConfig;
  private readonly world: RAPIER.World;
  private readonly chassisBody: RAPIER.RigidBody;
  private readonly controller: RAPIER.DynamicRayCastVehicleController;
  private readonly drivenWheelIndices: number[] = [];
  private readonly steerableWheelIndices: number[] = [];
  private currentTotalMassKg: number;
  private surfaceGripMultiplier = 1.0;
  private rearGripMultiplier = 1.0;
  private disposed = false;

  public constructor(
    vehicleCfg: TrolleybusConfig,
    simSettings: SimSettingsConfig,
    initialPassengerMassKg = 0,
    initialPose?: { readonly x: number; readonly z: number; readonly yawRad?: number }
  ) {
    this.vehicleCfg = vehicleCfg;
    this.simSettings = simSettings;
    this.currentTotalMassKg =
      vehicleCfg.mass.emptyMassKg + Math.max(0, initialPassengerMassKg);

    this.world = new RAPIER.World({ x: 0, y: -simSettings.gravityMps2, z: 0 });

    // 1. Плоская дорога: верхняя грань коллайдера лежит строго на y = simSettings.groundY.
    // Размер пола — RAPIER_GROUND_HALF_EXTENT_M: покрывает всю карту «Челяба 2»
    // (маршруты уходят за ±5000 м), чтобы троллейбус не проваливался за краем текстур.
    const groundHalfThickness = 0.5;
    const groundBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, simSettings.groundY - groundHalfThickness, 0)
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(
        RAPIER_GROUND_HALF_EXTENT_M,
        groundHalfThickness,
        RAPIER_GROUND_HALF_EXTENT_M
      ).setFriction(1.0),
      groundBody
    );

    // 2. Шасси троллейбуса: RigidBody в центре масс (groundY + centerOfMassY), без сна.
    const comY = vehicleCfg.dimensions.centerOfMassY;
    const initialBodyY = vehicleLocalYToRapierBodyY(simSettings.groundY, comY);
    const startX = initialPose?.x ?? 0;
    const startZ = initialPose?.z ?? 0;
    const startYaw = initialPose?.yawRad ?? 0;
    const halfYaw = startYaw * 0.5;
    this.chassisBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(startX, initialBodyY, startZ)
        .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
        .setCanSleep(false)
    );

    // Коллайдер кузова: нулевая плотность, чтобы не смещать CoM и инерцию из конфига.
    const dim = vehicleCfg.dimensions;
    const bodyCenterX = (dim.leftSideX + dim.rightSideX) * 0.5;
    const frontBumperZ = dim.frontAxleZ - dim.frontOverhang;
    const rearBumperZ = dim.rearAxleZ + dim.rearOverhang;
    const bodyCenterZ = (frontBumperZ + rearBumperZ) * 0.5;
    const clearanceY = Math.max(0.35, dim.floorHeight - 0.2);
    const bodyCenterLocalY = (clearanceY + dim.roofHeight) * 0.5;
    const bodyHalfHeight = (dim.roofHeight - clearanceY) * 0.5;

    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(dim.width * 0.5, bodyHalfHeight, dim.length * 0.5)
        .setTranslation(bodyCenterX, bodyCenterLocalY - comY, bodyCenterZ)
        .setDensity(0)
        .setFriction(0.3),
      this.chassisBody
    );

    this.applyMassProperties(this.currentTotalMassKg);

    // 3. Ray-cast контроллер подвески и колёс.
    this.controller = this.world.createVehicleController(this.chassisBody);
    this.controller.indexUpAxis = INDEX_UP_AXIS;
    this.controller.setIndexForwardAxis = INDEX_FORWARD_AXIS;

    const massPerWheel = this.currentTotalMassKg / vehicleCfg.wheels.length;

    for (let i = 0; i < vehicleCfg.wheels.length; i++) {
      const w = vehicleCfg.wheels[i]!;
      const rapierWheelY = vehicleLocalWheelYToRapier(w.position.y, comY);

      this.controller.addWheel(
        { x: w.position.x, y: rapierWheelY, z: w.position.z },
        WHEEL_DIRECTION_CS,
        WHEEL_AXLE_CS,
        w.suspensionRestLengthM,
        w.radius
      );

      // В Rapier stiffness/damping масштабируются относительно массы на колесо.
      this.controller.setWheelSuspensionStiffness(i, w.suspensionStiffness / massPerWheel);
      this.controller.setWheelSuspensionCompression(
        i,
        w.suspensionDampingCompression / massPerWheel
      );
      this.controller.setWheelSuspensionRelaxation(
        i,
        w.suspensionDampingRebound / massPerWheel
      );
      this.controller.setWheelMaxSuspensionTravel(i, w.maxSuspensionTravelM);
      this.controller.setWheelMaxSuspensionForce(i, w.maxSuspensionForceN);
      this.controller.setWheelFrictionSlip(i, w.frictionSlip);
      this.controller.setWheelSideFrictionStiffness(i, 1.0);

      if (w.driven) {
        this.drivenWheelIndices.push(i);
      }
      if (w.steerable) {
        this.steerableWheelIndices.push(i);
      }
    }
  }

  private applyMassProperties(totalMassKg: number): void {
    const inertia = this.vehicleCfg.mass.inertiaDiagonal;
    const massRatio = totalMassKg / this.vehicleCfg.mass.emptyMassKg;
    this.chassisBody.setAdditionalMassProperties(
      totalMassKg,
      { x: 0, y: 0, z: 0 },
      {
        x: inertia.x * massRatio,
        y: inertia.y * massRatio,
        z: inertia.z * massRatio
      },
      { x: 0, y: 0, z: 0, w: 1 },
      true
    );
  }

  public setPassengerMassKg(passengerMassKg: number): void {
    const clampedPassenger = Math.max(
      0,
      Math.min(passengerMassKg, this.vehicleCfg.mass.maxPassengerMassKg)
    );
    const nextTotal = this.vehicleCfg.mass.emptyMassKg + clampedPassenger;
    if (Math.abs(nextTotal - this.currentTotalMassKg) > 1e-3) {
      this.currentTotalMassKg = nextTotal;
      this.applyMassProperties(nextTotal);
    }
  }

  public getTotalMassKg(): number {
    return this.currentTotalMassKg;
  }

  /**
   * Устанавливает коэффициент сцепления шин с дорожным покрытием (сухой асфальт = 1.0,
   * мокрый асфальт и аквапланирование в дождь = 0.32..0.75).
   * rearGripScale < 1 усиливает занос задней оси при резком рулении в дождь.
   */
  public setSurfaceGripMultiplier(grip: number, rearGripScale = 1.0): void {
    const clamped = Math.max(0.25, Math.min(1.0, grip));
    const clampedRear = Math.max(0.55, Math.min(1.0, rearGripScale));
    if (
      Math.abs(clamped - this.surfaceGripMultiplier) < 1e-4 &&
      Math.abs(clampedRear - this.rearGripMultiplier) < 1e-4
    ) {
      return;
    }
    this.surfaceGripMultiplier = clamped;
    this.rearGripMultiplier = clampedRear;

    for (let i = 0; i < this.vehicleCfg.wheels.length; i++) {
      const w = this.vehicleCfg.wheels[i]!;
      const axleScale = w.steerable ? 1.0 : clampedRear;
      const eff = clamped * axleScale;
      this.controller.setWheelFrictionSlip(i, w.frictionSlip * eff);
      this.controller.setWheelSideFrictionStiffness(i, eff);
    }
  }

  public getSurfaceGripMultiplier(): number {
    return this.surfaceGripMultiplier;
  }

  public getRapierBodyPositionY(): number {
    return this.chassisBody.translation().y;
  }

  public step(
    dt: number,
    driveForceN: number,
    totalBrakeForceN: number,
    steerAngleRad: number
  ): void {
    if (this.disposed) return;

    const drivenCount = Math.max(1, this.drivenWheelIndices.length);
    const perDrivenWheelForce = (driveForceN / drivenCount) * FORWARD_AXIS_SIGN;
    for (let i = 0; i < this.drivenWheelIndices.length; i++) {
      this.controller.setWheelEngineForce(this.drivenWheelIndices[i]!, perDrivenWheelForce);
    }

    // В Rapier setWheelBrake принимает тормозной импульс (N * s) за шаг dt, а не силу (N)!
    const wheelCount = this.vehicleCfg.wheels.length;
    const perWheelBrakeImpulse = (totalBrakeForceN * dt) / wheelCount;
    for (let i = 0; i < wheelCount; i++) {
      this.controller.setWheelBrake(i, perWheelBrakeImpulse);
    }

    // Единая точка конвертации угла руля в угол поворота колеса Rapier.
    const rapierSteeringAngle = steerAngleRad * STEERING_SIGN;
    for (let i = 0; i < this.steerableWheelIndices.length; i++) {
      this.controller.setWheelSteering(this.steerableWheelIndices[i]!, rapierSteeringAngle);
    }

    this.world.timestep = dt;
    this.controller.updateVehicle(dt);
    this.world.step();
  }

  public readState(poseOut: RapierVehiclePose, wheelsOut: MutableWheelOutput[]): void {
    const pos = this.chassisBody.translation();
    const rot = this.chassisBody.rotation();
    const linVel = this.chassisBody.linvel();
    const angVel = this.chassisBody.angvel();
    const comY = this.vehicleCfg.dimensions.centerOfMassY;

    poseOut.position.x = pos.x;
    poseOut.position.y = rapierBodyYToVehicleLocal(pos.y, comY);
    poseOut.position.z = pos.z;

    poseOut.rotation.x = rot.x;
    poseOut.rotation.y = rot.y;
    poseOut.rotation.z = rot.z;
    poseOut.rotation.w = rot.w;

    poseOut.linearVelocity.x = linVel.x;
    poseOut.linearVelocity.y = linVel.y;
    poseOut.linearVelocity.z = linVel.z;

    poseOut.angularVelocity.x = angVel.x;
    poseOut.angularVelocity.y = angVel.y;
    poseOut.angularVelocity.z = angVel.z;

    // Локальный вектор вперёд (-Z), повёрнутый кватернионом rot:
    const qx = rot.x;
    const qy = rot.y;
    const qz = rot.z;
    const qw = rot.w;

    // R * (0, 0, -1):
    const fwdX = -2 * (qx * qz + qw * qy);
    const fwdY = -2 * (qy * qz - qw * qx);
    const fwdZ = -(1 - 2 * (qx * qx + qy * qy));

    poseOut.forwardSpeedMps = linVel.x * fwdX + linVel.y * fwdY + linVel.z * fwdZ;

    // Извлекаем yaw (+ влево), pitch (+ нос вверх), roll (+ крен вправо) в YXZ порядке:
    poseOut.yawRad = Math.atan2(-fwdX, -fwdZ);
    poseOut.pitchRad = Math.asin(Math.max(-1, Math.min(1, fwdY)));
    // Локальный вектор вправо (+X) = R * (1, 0, 0):
    const rightY = 2 * (qx * qy + qw * qz);
    poseOut.rollRad = Math.asin(Math.max(-1, Math.min(1, -rightY)));

    for (let i = 0; i < this.vehicleCfg.wheels.length; i++) {
      const cfgW = this.vehicleCfg.wheels[i]!;
      const outW = wheelsOut[i]!;
      const hardPoint = this.controller.wheelHardPoint(i);
      const suspLen = this.controller.wheelSuspensionLength(i) ?? cfgW.suspensionRestLengthM;
      const isGrounded = this.controller.wheelIsInContact(i);
      const steer = this.controller.wheelSteering(i) ?? 0;
      const spin = this.controller.wheelRotation(i) ?? 0;

      // Центр колеса смещён вдоль луча подвески (-Y_local) на длину suspLen.
      const dirX = 2 * (qx * qy - qw * qz);
      const dirY = 1 - 2 * (qx * qx + qz * qz);
      const dirZ = 2 * (qy * qz + qw * qx);

      if (hardPoint) {
        outW.worldPosition.x = hardPoint.x - dirX * suspLen;
        outW.worldPosition.y = hardPoint.y - dirY * suspLen;
        outW.worldPosition.z = hardPoint.z - dirZ * suspLen;
      }
      outW.steerAngleRad = steer * STEERING_SIGN;
      outW.spinAngleRad = spin;
      outW.suspensionCompressionM = Math.max(0, cfgW.suspensionRestLengthM - suspLen);
      outW.isGrounded = isGrounded;
    }
  }

  public resetPose(pose: {
    readonly x: number;
    readonly z: number;
    readonly yawRad?: number;
  }): void {
    const initialBodyY = vehicleLocalYToRapierBodyY(
      this.simSettings.groundY,
      this.vehicleCfg.dimensions.centerOfMassY
    );
    const yaw = pose.yawRad ?? 0;
    const halfYaw = yaw * 0.5;
    this.chassisBody.setTranslation({ x: pose.x, y: initialBodyY, z: pose.z }, true);
    this.chassisBody.setRotation(
      { x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) },
      true
    );
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (let i = 0; i < this.vehicleCfg.wheels.length; i++) {
      this.controller.setWheelBrake(i, 0);
      this.controller.setWheelEngineForce(i, 0);
      this.controller.setWheelSteering(i, 0);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.free();
  }
}

export function toReadonlyQuat(q: Quat): Quat {
  return q;
}

export function toReadonlyVec3(v: Vec3): Vec3 {
  return v;
}

export function toReadonlyWheelSnapshot(w: WheelSnapshot): WheelSnapshot {
  return w;
}

export interface WetRoadGripResult {
  readonly gripMultiplier: number;
  readonly rearSkidScale: number;
  readonly brakeEfficiencyScale: number;
  readonly isAquaplaning: boolean;
}

/**
 * Расчёт сцепления шин на мокрой дороге и аквапланирования (Фаза 22.2).
 * - При дожде снижается frictionSlip (увеличивается тормозной путь).
 * - На высокой скорости (> 30 км/ч) и при резком рулении возникает аквапланирование и занос задней оси.
 */
export function computeWetRoadGrip(
  rainIntensity: number,
  forwardSpeedMps: number,
  steerNorm: number
): WetRoadGripResult {
  const rain = Math.max(0, Math.min(1, rainIntensity));
  if (rain <= 0.05) {
    return {
      gripMultiplier: 1.0,
      rearSkidScale: 1.0,
      brakeEfficiencyScale: 1.0,
      isAquaplaning: false
    };
  }

  const speedKmh = Math.abs(forwardSpeedMps) * 3.6;
  // Базовое снижение сцепления на мокром асфальте: при rain=1 -> 0.62
  let grip = 1.0 - 0.38 * rain;
  // Фактор аквапланирования на скорости > 28 км/ч
  const speedHydroFactor = Math.max(0, Math.min(1, (speedKmh - 28) / 36));
  const hydroDrop = 0.24 * rain * speedHydroFactor;
  grip = Math.max(0.34, grip - hydroDrop);

  // Риск заноса при резком рулении на мокром покрытии
  const steerSharpness = Math.abs(steerNorm);
  const rearSkidScale =
    steerSharpness > 0.45 && speedKmh > 22
      ? Math.max(0.62, 1.0 - 0.34 * rain * steerSharpness * Math.min(1, speedKmh / 45))
      : Math.max(0.85, 1.0 - 0.12 * rain);

  // Увеличенный тормозной путь на мокрой дороге
  const brakeEfficiencyScale = Math.max(0.56, 1.0 - 0.36 * rain - 0.08 * speedHydroFactor * rain);

  return {
    gripMultiplier: Number(grip.toFixed(4)),
    rearSkidScale: Number(rearSkidScale.toFixed(4)),
    brakeEfficiencyScale: Number(brakeEfficiencyScale.toFixed(4)),
    isAquaplaning: rain > 0.35 && speedKmh > 30
  };
}

