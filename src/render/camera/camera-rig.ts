import * as THREE from 'three';
import type { TrolleybusConfig } from '@config/index';

export type CameraMode = 'chase' | 'free-look' | 'cockpit' | 'top-down';

const CYCLE_CAMERA_MODES: readonly CameraMode[] = ['chase', 'free-look', 'cockpit'];

export const CAMERA_MIN_PITCH_RAD = (-5 * Math.PI) / 180;
export const CAMERA_MAX_PITCH_RAD = (70 * Math.PI) / 180;
export const CAMERA_COCKPIT_MAX_YAW_RAD = (80 * Math.PI) / 180;
export const CAMERA_COCKPIT_MAX_PITCH_RAD = (40 * Math.PI) / 180;
export const CAMERA_MIN_DISTANCE_M = 5;
export const CAMERA_MAX_DISTANCE_M = 40;
export const CAMERA_AUTO_RETURN_DELAY_S = 3.5;
export const CAMERA_AUTO_RETURN_MIN_SPEED_KMH = 5;

const DEFAULT_CHASE_DISTANCE_M = 13.8;
const DEFAULT_CHASE_PITCH_RAD = (10 * Math.PI) / 180;
const DEFAULT_CHASE_YAW_OFFSET_RAD = 0.16;

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Камерная установка с орбитальной камерой и 4 режимами:
 * - 'chase': следящая за спиной (+Z -> -Z), временный Free Look с плавным автовозвратом при движении > 5 км/ч;
 * - 'free-look': постоянная орбита (Yaw + Pitch + Zoom), без автовозврата;
 * - 'cockpit': из кабины водителя (driverSeat, взгляд в -Z);
 * - 'top-down': строго сверху на XZ-плоскость, Север (-Z) вверху экрана.
 */
export class CameraRig {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly driverSeat: THREE.Vector3;
  private readonly groundY: number;
  private mode: CameraMode = 'chase';

  // Орбитальные параметры (сглаживание без аллокаций в update())
  private targetYawOffsetRad = DEFAULT_CHASE_YAW_OFFSET_RAD;
  private currentYawOffsetRad = DEFAULT_CHASE_YAW_OFFSET_RAD;
  private targetPitchRad = DEFAULT_CHASE_PITCH_RAD;
  private currentPitchRad = DEFAULT_CHASE_PITCH_RAD;
  private targetDistanceM = DEFAULT_CHASE_DISTANCE_M;
  private currentDistanceM = DEFAULT_CHASE_DISTANCE_M;
  private targetCockpitYawRad = 0;
  private currentCockpitYawRad = 0;
  private targetCockpitPitchRad = 0;
  private currentCockpitPitchRad = 0;
  private idleMovingSec = 0;
  private hasUserOrbit = false;
  private lastStepTimeS = 0;
  private topDownHeightM = 34;

  // Scratch-векторы (без аллокаций в update()).
  private readonly chaseTargetOffset = new THREE.Vector3(0, 2.35, -3.5);
  private readonly orbitTargetOffset = new THREE.Vector3(0, 2.1, 0);
  private readonly cockpitTargetOffset = new THREE.Vector3(0, -0.1, -25.0);
  private readonly worldPos = new THREE.Vector3();
  private readonly worldTarget = new THREE.Vector3();
  private readonly rotatedOffset = new THREE.Vector3();
  private readonly localOrbitOffset = new THREE.Vector3();

  public constructor(
    camera: THREE.PerspectiveCamera,
    vehicleCfg: TrolleybusConfig,
    groundY = 0
  ) {
    this.camera = camera;
    this.groundY = groundY;
    this.driverSeat = new THREE.Vector3(
      vehicleCfg.cabin.driverSeat.x,
      vehicleCfg.cabin.driverSeat.y + 0.45,
      vehicleCfg.cabin.driverSeat.z
    );
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public setTopDownHeightM(heightM: number): void {
    this.topDownHeightM = Math.max(20, heightM);
  }

  public getTopDownHeightM(): number {
    return this.topDownHeightM;
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
    if (mode === 'chase' && !this.hasUserOrbit) {
      this.resetOrbitTargets();
    } else if (mode === 'cockpit') {
      this.resetCockpitLook();
    }
  }

  public cycleMode(): CameraMode {
    const idx = CYCLE_CAMERA_MODES.indexOf(this.mode);
    const next = CYCLE_CAMERA_MODES[(idx + 1) % CYCLE_CAMERA_MODES.length] ?? 'chase';
    this.mode = next;
    if (next === 'chase') {
      this.hasUserOrbit = false;
      this.idleMovingSec = 0;
      this.resetOrbitTargets();
    } else if (next === 'cockpit') {
      this.resetCockpitLook();
    }
    return next;
  }

  public resetCockpitLook(): void {
    this.targetCockpitYawRad = 0;
    this.currentCockpitYawRad = 0;
    this.targetCockpitPitchRad = 0;
    this.currentCockpitPitchRad = 0;
  }

  public resetOrbitTargets(): void {
    this.targetYawOffsetRad = DEFAULT_CHASE_YAW_OFFSET_RAD;
    this.targetPitchRad = DEFAULT_CHASE_PITCH_RAD;
    this.targetDistanceM = DEFAULT_CHASE_DISTANCE_M;
  }

  public applyOrbitDelta(deltaYawRad: number, deltaPitchRad: number): void {
    if (this.mode === 'top-down') return;
    if (this.mode === 'cockpit') {
      this.targetCockpitYawRad = clamp(
        this.targetCockpitYawRad + deltaYawRad,
        -CAMERA_COCKPIT_MAX_YAW_RAD,
        CAMERA_COCKPIT_MAX_YAW_RAD
      );
      this.targetCockpitPitchRad = clamp(
        this.targetCockpitPitchRad - deltaPitchRad,
        -CAMERA_COCKPIT_MAX_PITCH_RAD,
        CAMERA_COCKPIT_MAX_PITCH_RAD
      );
      return;
    }
    this.targetYawOffsetRad += deltaYawRad;
    this.targetPitchRad = clamp(
      this.targetPitchRad + deltaPitchRad,
      CAMERA_MIN_PITCH_RAD,
      CAMERA_MAX_PITCH_RAD
    );
    this.hasUserOrbit = true;
    this.idleMovingSec = 0;
  }

  public applyZoomDelta(deltaDistanceM: number): void {
    if (this.mode === 'cockpit' || this.mode === 'top-down') return;
    this.targetDistanceM = clamp(
      this.targetDistanceM + deltaDistanceM,
      CAMERA_MIN_DISTANCE_M,
      CAMERA_MAX_DISTANCE_M
    );
    this.hasUserOrbit = true;
    this.idleMovingSec = 0;
  }

  public getOrbitState(): {
    readonly yawOffsetRad: number;
    readonly pitchRad: number;
    readonly distanceM: number;
    readonly hasUserOrbit: boolean;
  } {
    return {
      yawOffsetRad: this.currentYawOffsetRad,
      pitchRad: this.currentPitchRad,
      distanceM: this.currentDistanceM,
      hasUserOrbit: this.hasUserOrbit
    };
  }

  public getCockpitLookState(): {
    readonly yawRad: number;
    readonly pitchRad: number;
  } {
    return {
      yawRad: this.currentCockpitYawRad,
      pitchRad: this.currentCockpitPitchRad
    };
  }

  /**
   * Продвигает таймер автовозврата и плавное сглаживание (можно вызывать с явным dtSec в тестах).
   */
  public stepOrbit(dtSec: number, forwardSpeedMps: number): void {
    const safeDt = clamp(dtSec, 0, 0.25);
    const speedKmh = Math.abs(forwardSpeedMps) * 3.6;

    if (this.mode === 'chase' && this.hasUserOrbit) {
      if (speedKmh > CAMERA_AUTO_RETURN_MIN_SPEED_KMH) {
        this.idleMovingSec += safeDt;
        if (this.idleMovingSec >= CAMERA_AUTO_RETURN_DELAY_S) {
          this.targetYawOffsetRad = DEFAULT_CHASE_YAW_OFFSET_RAD;
          this.targetPitchRad = DEFAULT_CHASE_PITCH_RAD;
          this.targetDistanceM = DEFAULT_CHASE_DISTANCE_M;

          const err =
            Math.abs(this.currentYawOffsetRad - DEFAULT_CHASE_YAW_OFFSET_RAD) +
            Math.abs(this.currentPitchRad - DEFAULT_CHASE_PITCH_RAD) +
            Math.abs(this.currentDistanceM - DEFAULT_CHASE_DISTANCE_M);
          if (err < 0.02) {
            this.hasUserOrbit = false;
            this.idleMovingSec = 0;
          }
        }
      } else {
        // При остановке камера остаётся там, куда её повернул пользователь
        this.idleMovingSec = 0;
      }
    }

    const smooth = 1 - Math.exp(-10 * safeDt);
    this.currentYawOffsetRad += (this.targetYawOffsetRad - this.currentYawOffsetRad) * smooth;
    this.currentPitchRad += (this.targetPitchRad - this.currentPitchRad) * smooth;
    this.currentDistanceM += (this.targetDistanceM - this.currentDistanceM) * smooth;
    this.currentCockpitYawRad += (this.targetCockpitYawRad - this.currentCockpitYawRad) * smooth;
    this.currentCockpitPitchRad += (this.targetCockpitPitchRad - this.currentCockpitPitchRad) * smooth;
  }

  public update(
    vehiclePos: THREE.Vector3,
    vehicleQuat: THREE.Quaternion,
    forwardSpeedMps = 0,
    nowS?: number
  ): void {
    const timeS =
      nowS !== undefined
        ? nowS
        : typeof performance !== 'undefined'
          ? performance.now() / 1000
          : this.lastStepTimeS + 1 / 60;
    const dtSec = this.lastStepTimeS > 0 ? Math.max(0, timeS - this.lastStepTimeS) : 1 / 60;
    this.lastStepTimeS = timeS;

    this.stepOrbit(dtSec, forwardSpeedMps);

    if (this.mode === 'top-down') {
      // В top-down Север (-Z_world) должен быть вверху экрана, +X_world справа.
      this.camera.up.set(0, 0, -1);
      this.camera.position.set(vehiclePos.x, vehiclePos.y + this.topDownHeightM, vehiclePos.z);
      this.camera.lookAt(vehiclePos.x, vehiclePos.y, vehiclePos.z);
      return;
    }

    this.camera.up.set(0, 1, 0);

    if (this.mode === 'cockpit') {
      this.rotatedOffset.copy(this.driverSeat).applyQuaternion(vehicleQuat);
      this.worldPos.copy(vehiclePos).add(this.rotatedOffset);

      const cosP = Math.cos(this.currentCockpitPitchRad);
      this.cockpitTargetOffset.set(
        -Math.sin(this.currentCockpitYawRad) * cosP * 25.0,
        -0.1 + Math.sin(this.currentCockpitPitchRad) * 25.0,
        -Math.cos(this.currentCockpitYawRad) * cosP * 25.0
      );
      this.rotatedOffset
        .copy(this.driverSeat)
        .add(this.cockpitTargetOffset)
        .applyQuaternion(vehicleQuat);
      this.worldTarget.copy(vehiclePos).add(this.rotatedOffset);

      this.camera.position.copy(this.worldPos);
      this.camera.lookAt(this.worldTarget);
      return;
    }

    // Режимы 'chase' и 'free-look': орбита вокруг троллейбуса.
    // При yawOffset = 0, pitch > 0 камера находится позади (+Z) и чуть выше кузова.
    const cosP = Math.cos(this.currentPitchRad);
    const sinP = Math.sin(this.currentPitchRad);
    this.localOrbitOffset.set(
      this.currentDistanceM * cosP * Math.sin(this.currentYawOffsetRad),
      2.1 + this.currentDistanceM * sinP,
      this.currentDistanceM * cosP * Math.cos(this.currentYawOffsetRad)
    );

    if (this.mode === 'chase') {
      this.rotatedOffset.copy(this.localOrbitOffset).applyQuaternion(vehicleQuat);
      this.worldPos.copy(vehiclePos).add(this.rotatedOffset);

      if (!this.hasUserOrbit) {
        this.rotatedOffset.copy(this.chaseTargetOffset).applyQuaternion(vehicleQuat);
      } else {
        this.rotatedOffset.copy(this.orbitTargetOffset).applyQuaternion(vehicleQuat);
      }
      this.worldTarget.copy(vehiclePos).add(this.rotatedOffset);
    } else {
      // 'free-look': мировая орбита вокруг текущей позиции троллейбуса (без привязки к повороту кузова и без автовозврата)
      this.worldPos.copy(vehiclePos).add(this.localOrbitOffset);
      this.worldTarget.copy(vehiclePos).add(this.orbitTargetOffset);
    }

    const minCamY = this.groundY + 0.45;
    if (this.worldPos.y < minCamY) {
      this.worldPos.y = minCamY;
    }

    this.camera.position.copy(this.worldPos);
    this.camera.lookAt(this.worldTarget);
  }
}
