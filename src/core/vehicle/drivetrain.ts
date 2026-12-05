import type { DrivetrainConfig } from '@config/index';

export interface DrivetrainOutput {
  readonly driveForceN: number;
  readonly regenBrakeForceN: number;
  readonly motorTorqueNm: number;
  readonly regenBrakeTorqueNm: number;
  readonly hasTractionPower: boolean;
}

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Подсистема тягового электродвигателя и рекуперативного торможения.
 * Не зависит от Rapier; флаг hasTractionPower живёт здесь (электрика КС -> ТЭД).
 */
export class DrivetrainSubsystem {
  private readonly cfg: DrivetrainConfig;
  private readonly drivenWheelRadiusM: number;
  private effectiveThrottle = 0;
  private hasTractionPower = true;
  private doorInterlock = false;
  private maxSpeedMultiplier = 1;

  public constructor(cfg: DrivetrainConfig, drivenWheelRadiusM: number) {
    this.cfg = cfg;
    this.drivenWheelRadiusM = drivenWheelRadiusM;
  }

  public setMaxSpeedMultiplier(mult: number): void {
    this.maxSpeedMultiplier = clamp(mult, 0.5, 1.2);
  }

  public setTractionPower(hasPower: boolean): void {
    this.hasTractionPower = hasPower;
    if (!hasPower) {
      this.effectiveThrottle = 0;
    }
  }

  public getTractionPower(): boolean {
    return this.hasTractionPower;
  }

  public setDoorInterlock(active: boolean): void {
    this.doorInterlock = active;
    if (active) {
      this.effectiveThrottle = 0;
    }
  }

  public getDoorInterlock(): boolean {
    return this.doorInterlock;
  }

  public reset(): void {
    this.effectiveThrottle = 0;
    this.hasTractionPower = true;
    this.doorInterlock = false;
  }

  public step(
    dt: number,
    rawThrottle: number,
    rawBrake: number,
    reverseGear: boolean,
    forwardSpeedMps: number
  ): DrivetrainOutput {
    const canDrive = this.hasTractionPower && !this.doorInterlock;
    const targetThrottle = canDrive ? clamp(rawThrottle, 0, 1) : 0;

    // Задержка отклика ТЭД: плавный рост при нажатии и плавный спад при сбросе газа.
    if (targetThrottle > this.effectiveThrottle) {
      this.effectiveThrottle = Math.min(
        targetThrottle,
        this.effectiveThrottle + this.cfg.throttleRiseRatePerSec * dt
      );
    } else if (targetThrottle < this.effectiveThrottle) {
      this.effectiveThrottle = Math.max(
        targetThrottle,
        this.effectiveThrottle - this.cfg.throttleFallRatePerSec * dt
      );
    }

    const maxSpeedMps =
      ((reverseGear ? this.cfg.maxReverseSpeedKmh : this.cfg.maxSpeedKmh) *
        this.maxSpeedMultiplier) /
      3.6;
    const absSpeed = Math.abs(forwardSpeedMps);
    const dirSign = reverseGear ? -1 : 1;
    const speedAlongGear = forwardSpeedMps * dirSign;

    let motorTorqueNm = 0;
    let driveForceN = 0;

    if (canDrive && this.effectiveThrottle > 1e-4) {
      // Ограничение мощности P = T_wheel * v / r => ограничиваем момент на высокой скорости.
      const maxPowerW = this.cfg.maxPowerKw * 1000;
      const wheelAngularVel = Math.max(1.0, absSpeed / this.drivenWheelRadiusM);
      const motorAngularVel = wheelAngularVel * this.cfg.gearRatio;
      const powerLimitedMotorTorque = maxPowerW / motorAngularVel;

      const availableMotorTorque = Math.min(this.cfg.maxMotorTorqueNm, powerLimitedMotorTorque);
      motorTorqueNm = availableMotorTorque * this.effectiveThrottle;

      // Плавная отсечка тяги у ограничителя максимальной скорости.
      let speedLimiter = 1;
      if (speedAlongGear > maxSpeedMps * 0.9) {
        speedLimiter = clamp(
          (maxSpeedMps - speedAlongGear) / (maxSpeedMps * 0.1),
          0,
          1
        );
      }

      const wheelTorqueNm = motorTorqueNm * this.cfg.gearRatio * speedLimiter;
      driveForceN = (wheelTorqueNm / this.drivenWheelRadiusM) * dirSign;
    }

    // Рекуперативное торможение при отпущенной педали газа (и при нажатии тормоза) выше порога скорости.
    let regenBrakeTorqueNm = 0;
    let regenBrakeForceN = 0;
    if (
      this.hasTractionPower &&
      this.effectiveThrottle < 0.05 &&
      absSpeed > this.cfg.regenMinSpeedMps
    ) {
      const regenRatio = rawBrake > 0.02 ? clamp(0.45 + rawBrake * 0.55, 0, 1) : 0.45;
      regenBrakeTorqueNm = this.cfg.regenMaxTorqueNm * regenRatio;
      const wheelRegenTorqueNm = regenBrakeTorqueNm * this.cfg.gearRatio;
      regenBrakeForceN = wheelRegenTorqueNm / this.drivenWheelRadiusM;
    }

    return {
      driveForceN,
      regenBrakeForceN,
      motorTorqueNm,
      regenBrakeTorqueNm,
      hasTractionPower: this.hasTractionPower
    };
  }
}
