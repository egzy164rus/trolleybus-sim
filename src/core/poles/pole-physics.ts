import type { PoleReverseRuleConfig, PolesConfig } from '@config/index';
import type {
  PoleContactState,
  PoleDewireReason,
  Quat,
  Side,
  Vec3
} from '@shared/index';
import type { StraightWireModel, WireContactHit } from '../catenary/wire-model';
import type { MutablePoleSnapshot } from '../simulation/snapshot-buffer';

const STOWED_PITCH_RAD = 0.04;
const FREE_DEWIRED_PITCH_RAD = 0.82;
const REATTACH_MAX_SPEED_MPS = 0.6;

function rotateVecByQuat(v: Vec3, q: Quat): { x: number; y: number; z: number } {
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;

  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;

  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx
  };
}

function rotateVecByInvQuat(
  vx: number,
  vy: number,
  vz: number,
  q: Quat
): { x: number; y: number; z: number } {
  const qx = -q.x;
  const qy = -q.y;
  const qz = -q.z;
  const qw = q.w;

  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;

  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx
  };
}

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

export interface PoleStepResult {
  readonly stateChangedToDewired: PoleDewireReason | null;
  readonly dewiredOnSwitchId: string | null;
  readonly stateChangedToReattached: boolean;
}

/**
 * Физико-геометрическая модель одной штанги токоприёмника.
 * Конвенция углов:
 * - yawOffsetRad > 0 => башмак уходит ВЛЕВО (local X < 0);
 * - yawOffsetRad < 0 => башмак уходит ВПРАВО (local X > 0);
 * - pitchRad > 0     => штанга поднята над крышей, тянется назад (+Z_local).
 */
export class PoleSimulation {
  public readonly side: Side;
  private readonly cfg: PolesConfig;
  private readonly reverseRule: PoleReverseRuleConfig;
  private readonly baseLocal: Vec3;
  private readonly pivotInertiaKgM2: number;

  private contactState: PoleContactState;
  private lastDewireReason: PoleDewireReason = 'none';
  private yawOffsetRad = 0;
  private yawVelRadPerSec = 0;
  private pitchRad = STOWED_PITCH_RAD;
  private pitchVelRadPerSec = 0;
  private contactForceN = 0;
  private lateralDeviationM = 0;
  private wireId: string | null = null;
  private reverseTravelM = 0;
  private reattachTimerSec = 0;
  private hasPrevOnWireSample = false;
  private activeSwitchId: string | null = null;
  private activeSwitchBranch: 'main' | 'branch' | null = null;
  private lastShoeWorld: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  private hasLastShoeWorld = false;
  private lateralToleranceMultiplier = 1.0;

  public setLateralToleranceMultiplier(mult: number): void {
    this.lateralToleranceMultiplier = clamp(mult, 0.7, 1.6);
  }

  public constructor(
    side: Side,
    cfg: PolesConfig,
    reverseRule: PoleReverseRuleConfig,
    initialState: PoleContactState
  ) {
    this.side = side;
    this.cfg = cfg;
    this.reverseRule = reverseRule;
    this.baseLocal = side === 'left' ? cfg.leftBase : cfg.rightBase;
    // Эквивалентный момент инерции штанги с башмаком вокруг основания на крыше.
    this.pivotInertiaKgM2 = cfg.shoeMassKg * cfg.poleLengthM * cfg.poleLengthM + 12;
    this.contactState = initialState;

    if (initialState === 'on_wire') {
      const dy = Math.max(0.2, cfg.nominalWireHeightM - this.baseLocal.y);
      this.pitchRad = Math.asin(clamp(dy / cfg.poleLengthM, -0.95, 0.95));
      this.contactForceN = cfg.upwardSpringForceN;
    }
  }

  public isOnWire(): boolean {
    return this.contactState === 'on_wire';
  }

  public getState(): PoleContactState {
    return this.contactState;
  }

  /**
   * Идемпотентный принудительный сброс штанги в состояние 'dewired' (например, при сходе на стрелке WireGraph).
   */
  public forceDewire(reason: PoleDewireReason, snapshotOut?: MutablePoleSnapshot): boolean {
    if (this.contactState === 'dewired') {
      if (snapshotOut && snapshotOut.contactState !== 'dewired') {
        snapshotOut.contactState = 'dewired';
        snapshotOut.contactForceN = 0;
        snapshotOut.wireId = null;
      }
      return false;
    }
    this.dewire(reason, null);
    if (snapshotOut) {
      snapshotOut.contactState = 'dewired';
      snapshotOut.lastDewireReason = reason;
      snapshotOut.contactForceN = 0;
      snapshotOut.wireId = null;
    }
    return true;
  }

  private computeLocalShoeFromAngles(
    yawOffsetRad: number,
    pitchRad: number
  ): { x: number; y: number; z: number } {
    const horiz = this.cfg.poleLengthM * Math.cos(pitchRad);
    // yawOffsetRad > 0 => dx < 0 (влево), yawOffsetRad < 0 => dx > 0 (вправо).
    const dx = -horiz * Math.sin(yawOffsetRad);
    const dy = this.cfg.poleLengthM * Math.sin(pitchRad);
    const dz = horiz * Math.cos(yawOffsetRad);
    return {
      x: this.baseLocal.x + dx,
      y: this.baseLocal.y + dy,
      z: this.baseLocal.z + dz
    };
  }

  private computeBaseAndBackwardWorld(
    vehPos: Vec3,
    vehRot: Quat
  ): { baseWorld: Vec3; backwardWorld: Vec3 } {
    const baseRotated = rotateVecByQuat(this.baseLocal, vehRot);
    const backwardWorld = rotateVecByQuat({ x: 0, y: 0, z: 1 }, vehRot);
    return {
      baseWorld: {
        x: vehPos.x + baseRotated.x,
        y: vehPos.y + baseRotated.y,
        z: vehPos.z + baseRotated.z
      },
      backwardWorld
    };
  }

  private dewire(reason: PoleDewireReason, switchId: string | null = null): PoleStepResult {
    this.contactState = 'dewired';
    this.lastDewireReason = reason;
    this.contactForceN = 0;
    this.wireId = null;
    this.reverseTravelM = 0;
    this.reattachTimerSec = 0;
    this.hasPrevOnWireSample = false;
    this.activeSwitchId = null;
    this.activeSwitchBranch = null;
    // Небольшой начальный импульс подброса вверх при срыве с провода.
    this.pitchVelRadPerSec = Math.max(this.pitchVelRadPerSec, 0.8);
    return {
      stateChangedToDewired: reason,
      dewiredOnSwitchId: switchId,
      stateChangedToReattached: false
    };
  }

  public step(
    dt: number,
    vehPos: Vec3,
    vehRot: Quat,
    forwardSpeedMps: number,
    verticalVelMps: number,
    wireModel: StraightWireModel | null,
    reattachRequested: boolean,
    lowerRequested: boolean,
    snapshotOut: MutablePoleSnapshot,
    isDrawingCurrent = false
  ): PoleStepResult {
    const { baseWorld, backwardWorld } = this.computeBaseAndBackwardWorld(vehPos, vehRot);
    let result: PoleStepResult = {
      stateChangedToDewired: null,
      dewiredOnSwitchId: null,
      stateChangedToReattached: false
    };

    if (lowerRequested && this.contactState !== 'stowed') {
      this.contactState = 'stowed';
      this.lastDewireReason = 'none';
      this.contactForceN = 0;
      this.wireId = null;
      this.reverseTravelM = 0;
      this.reattachTimerSec = 0;
      this.hasPrevOnWireSample = false;
      this.activeSwitchId = null;
      this.activeSwitchBranch = null;
    }

    if (
      reattachRequested &&
      (this.contactState === 'dewired' || this.contactState === 'stowed') &&
      Math.abs(forwardSpeedMps) <= REATTACH_MAX_SPEED_MPS &&
      wireModel !== null
    ) {
      const hit = wireModel.findTrailingContact(
        baseWorld,
        this.cfg.poleLengthM,
        this.side,
        backwardWorld
      );
      console.log(
        `[poles] reattach attempt (${this.side}): ${hit ? 'HIT' : 'MISS'}` +
          ` | base=(${baseWorld.x.toFixed(1)}, ${baseWorld.z.toFixed(1)})` +
          ` | poleLen=${this.cfg.poleLengthM}`
      );
      if (hit) {
        this.contactState = 'reattaching';
        this.reattachTimerSec = this.cfg.reattachDurationSec;
        this.lastDewireReason = 'none';
        this.reverseTravelM = 0;
      }
    } else if (reattachRequested) {
      console.log(
        `[poles] reattach skipped (${this.side}): state=${this.contactState}` +
          ` speed=${forwardSpeedMps.toFixed(2)} wireModel=${wireModel !== null}`
      );
    }

    let shoeLocal: { x: number; y: number; z: number };
    let shoeWorld: { x: number; y: number; z: number };

    if (this.contactState === 'on_wire') {
      if (wireModel && this.hasLastShoeWorld) {
        wireModel.evaluatePoleSwitchCrossing(
          this.side,
          baseWorld,
          this.lastShoeWorld,
          forwardSpeedMps,
          isDrawingCurrent
        );
      }

      const hit: WireContactHit | null = wireModel
        ? wireModel.findTrailingContact(
            baseWorld,
            this.cfg.poleLengthM,
            this.side,
            backwardWorld
          )
        : null;

      if (!hit) {
        if (
          this.activeSwitchId !== null &&
          wireModel !== null &&
          !wireModel.isSwitchCompleted(this.activeSwitchId)
        ) {
          result = this.dewire('wrong_switch_direction', this.activeSwitchId);
        } else {
          result = this.dewire('wire_gap', null);
        }
        shoeLocal = this.computeLocalShoeFromAngles(this.yawOffsetRad, this.pitchRad);
        const shoeRot = rotateVecByQuat(shoeLocal, vehRot);
        shoeWorld = {
          x: vehPos.x + shoeRot.x,
          y: vehPos.y + shoeRot.y,
          z: vehPos.z + shoeRot.z
        };
      } else {
        const relWorldX = hit.shoeWorld.x - vehPos.x;
        const relWorldY = hit.shoeWorld.y - vehPos.y;
        const relWorldZ = hit.shoeWorld.z - vehPos.z;
        shoeLocal = rotateVecByInvQuat(relWorldX, relWorldY, relWorldZ, vehRot);
        shoeWorld = hit.shoeWorld;
        this.lastShoeWorld.x = shoeWorld.x;
        this.lastShoeWorld.y = shoeWorld.y;
        this.lastShoeWorld.z = shoeWorld.z;
        this.hasLastShoeWorld = true;

        this.activeSwitchId = hit.switchId;
        this.activeSwitchBranch = hit.switchBranch;

        const dx = shoeLocal.x - this.baseLocal.x;
        const dy = shoeLocal.y - this.baseLocal.y;
        const dz = shoeLocal.z - this.baseLocal.z;

        const prevYaw = this.yawOffsetRad;
        const prevPitch = this.pitchRad;
        // yawOffsetRad > 0 при dx < 0 (влево), < 0 при dx > 0 (вправо).
        this.yawOffsetRad = Math.atan2(-dx, Math.max(0.05, dz));
        this.pitchRad = Math.atan2(dy, Math.hypot(dx, dz));
        if (this.hasPrevOnWireSample) {
          this.yawVelRadPerSec = (this.yawOffsetRad - prevYaw) / dt;
          this.pitchVelRadPerSec = (this.pitchRad - prevPitch) / dt;
        } else {
          this.yawVelRadPerSec = 0;
          this.pitchVelRadPerSec = 0;
          this.hasPrevOnWireSample = true;
        }
        this.lateralDeviationM = dx;
        this.wireId = hit.segmentId;

        // Сила прижима пружиной вверх с учётом угла и вертикальных толчков.
        const bumpLoad = verticalVelMps * 12;
        this.contactForceN = Math.max(
          0,
          this.cfg.upwardSpringForceN * Math.cos(this.yawOffsetRad) - bumpLoad
        );

        // Проверка схода при заднем ходе с поднятыми штангами.
        if (forwardSpeedMps < -0.02) {
          this.reverseTravelM += -forwardSpeedMps * dt;
        } else if (forwardSpeedMps > 0.05) {
          this.reverseTravelM = 0;
        }

        if (
          forwardSpeedMps < -this.reverseRule.reverseMaxSpeedMps ||
          this.reverseTravelM > this.reverseRule.reverseMaxTravelMeters
        ) {
          result = this.dewire('reverse_with_poles_up', null);
        } else if (
          Math.abs(this.yawOffsetRad) >
            this.cfg.maxYawDeviationRad * this.lateralToleranceMultiplier ||
          Math.abs(this.lateralDeviationM) >
            this.cfg.maxLateralDisplacementM * this.lateralToleranceMultiplier
        ) {
          if (
            this.activeSwitchId !== null &&
            this.activeSwitchBranch !== null &&
            wireModel !== null &&
            !wireModel.isSwitchCompleted(this.activeSwitchId)
          ) {
            result = this.dewire('wrong_switch_direction', this.activeSwitchId);
          } else {
            result = this.dewire('excessive_lateral_angle', null);
          }
        } else if (this.contactForceN <= 0) {
          result = this.dewire('excessive_speed_bump', null);
        }
      }
    } else if (this.contactState === 'reattaching') {
      const hit = wireModel
        ? wireModel.findTrailingContact(
            baseWorld,
            this.cfg.poleLengthM,
            this.side,
            backwardWorld
          )
        : null;

      if (!hit || Math.abs(forwardSpeedMps) > REATTACH_MAX_SPEED_MPS * 1.5) {
        result = this.dewire(hit ? 'excessive_lateral_angle' : 'wire_gap');
      } else {
        const rel = rotateVecByInvQuat(
          hit.shoeWorld.x - vehPos.x,
          hit.shoeWorld.y - vehPos.y,
          hit.shoeWorld.z - vehPos.z,
          vehRot
        );
        const dx = rel.x - this.baseLocal.x;
        const dy = rel.y - this.baseLocal.y;
        const dz = rel.z - this.baseLocal.z;
        const targetYaw = Math.atan2(-dx, Math.max(0.05, dz));
        const targetPitch = Math.atan2(dy, Math.hypot(dx, dz));

        this.reattachTimerSec = Math.max(0, this.reattachTimerSec - dt);
        const blend = clamp(dt / Math.max(dt, this.reattachTimerSec + dt), 0, 1);
        this.yawOffsetRad += (targetYaw - this.yawOffsetRad) * blend;
        this.pitchRad += (targetPitch - this.pitchRad) * blend;

        if (this.reattachTimerSec <= 0) {
          this.contactState = 'on_wire';
          this.yawOffsetRad = targetYaw;
          this.pitchRad = targetPitch;
          this.yawVelRadPerSec = 0;
          this.pitchVelRadPerSec = 0;
          this.lateralDeviationM = dx;
          this.contactForceN = this.cfg.upwardSpringForceN;
          this.wireId = hit.segmentId;
          this.activeSwitchId = hit.switchId;
          this.activeSwitchBranch = hit.switchBranch;
          this.lastShoeWorld.x = hit.shoeWorld.x;
          this.lastShoeWorld.y = hit.shoeWorld.y;
          this.lastShoeWorld.z = hit.shoeWorld.z;
          this.hasLastShoeWorld = true;
          this.hasPrevOnWireSample = false;
          result = {
            stateChangedToDewired: null,
            dewiredOnSwitchId: null,
            stateChangedToReattached: true
          };
        }
      }

      shoeLocal = this.computeLocalShoeFromAngles(this.yawOffsetRad, this.pitchRad);
      const shoeRot = rotateVecByQuat(shoeLocal, vehRot);
      shoeWorld = {
        x: vehPos.x + shoeRot.x,
        y: vehPos.y + shoeRot.y,
        z: vehPos.z + shoeRot.z
      };
    } else if (this.contactState === 'dewired') {
      // Центрирующая пружина тянет yawOffsetRad к 0 (при dx>0/yaw<0 тянет в -X; при dx<0/yaw>0 тянет в +X).
      const yawTorque =
        -this.cfg.lateralCenteringStiffnessNmPerRad * this.yawOffsetRad -
        this.cfg.lateralDampingNmsPerRad * this.yawVelRadPerSec;
      const yawAccel = yawTorque / this.pivotInertiaKgM2;
      this.yawVelRadPerSec += yawAccel * dt;
      this.yawOffsetRad = clamp(this.yawOffsetRad + this.yawVelRadPerSec * dt, -1.2, 1.2);

      // Подъёмная пружина уводит сорвавшуюся штангу вверх к FREE_DEWIRED_PITCH_RAD.
      const pitchError = FREE_DEWIRED_PITCH_RAD - this.pitchRad;
      const pitchAccel = (65 * pitchError - 14 * this.pitchVelRadPerSec) / this.pivotInertiaKgM2;
      this.pitchVelRadPerSec += pitchAccel * dt;
      this.pitchRad = clamp(this.pitchRad + this.pitchVelRadPerSec * dt, 0.02, 1.15);

      shoeLocal = this.computeLocalShoeFromAngles(this.yawOffsetRad, this.pitchRad);
      this.lateralDeviationM = shoeLocal.x - this.baseLocal.x;
      this.contactForceN = 0;
      this.wireId = null;

      const shoeRot = rotateVecByQuat(shoeLocal, vehRot);
      shoeWorld = {
        x: vehPos.x + shoeRot.x,
        y: vehPos.y + shoeRot.y,
        z: vehPos.z + shoeRot.z
      };
    } else {
      // 'stowed' — плавно сложена на крышу.
      this.yawOffsetRad += (0 - this.yawOffsetRad) * Math.min(1, 5 * dt);
      this.pitchRad += (STOWED_PITCH_RAD - this.pitchRad) * Math.min(1, 5 * dt);
      this.yawVelRadPerSec = 0;
      this.pitchVelRadPerSec = 0;
      this.contactForceN = 0;
      this.wireId = null;

      shoeLocal = this.computeLocalShoeFromAngles(this.yawOffsetRad, this.pitchRad);
      this.lateralDeviationM = shoeLocal.x - this.baseLocal.x;

      const shoeRot = rotateVecByQuat(shoeLocal, vehRot);
      shoeWorld = {
        x: vehPos.x + shoeRot.x,
        y: vehPos.y + shoeRot.y,
        z: vehPos.z + shoeRot.z
      };
    }

    snapshotOut.side = this.side;
    snapshotOut.contactState = this.contactState;
    snapshotOut.lastDewireReason = this.lastDewireReason;
    snapshotOut.baseWorld.x = baseWorld.x;
    snapshotOut.baseWorld.y = baseWorld.y;
    snapshotOut.baseWorld.z = baseWorld.z;
    snapshotOut.shoeWorld.x = shoeWorld.x;
    snapshotOut.shoeWorld.y = shoeWorld.y;
    snapshotOut.shoeWorld.z = shoeWorld.z;
    snapshotOut.shoeLocal.x = shoeLocal.x;
    snapshotOut.shoeLocal.y = shoeLocal.y;
    snapshotOut.shoeLocal.z = shoeLocal.z;
    snapshotOut.yawOffsetRad = this.yawOffsetRad;
    snapshotOut.pitchRad = this.pitchRad;
    snapshotOut.contactForceN = this.contactForceN;
    snapshotOut.lateralDeviationM = this.lateralDeviationM;
    snapshotOut.wireId = this.wireId;

    return result;
  }

  public resetState(state: PoleContactState): void {
    this.contactState = state;
    this.lastDewireReason = 'none';
    this.yawOffsetRad = 0;
    this.yawVelRadPerSec = 0;
    this.pitchVelRadPerSec = 0;
    this.lateralDeviationM = 0;
    this.wireId = null;
    this.reverseTravelM = 0;
    this.reattachTimerSec = 0;
    this.hasPrevOnWireSample = false;
    this.activeSwitchId = null;
    this.activeSwitchBranch = null;
    this.hasLastShoeWorld = false;

    if (state === 'on_wire') {
      const dy = Math.max(0.2, this.cfg.nominalWireHeightM - this.baseLocal.y);
      this.pitchRad = Math.asin(clamp(dy / this.cfg.poleLengthM, -0.95, 0.95));
      this.contactForceN = this.cfg.upwardSpringForceN;
    } else {
      this.pitchRad = STOWED_PITCH_RAD;
      this.contactForceN = 0;
    }
  }
}
