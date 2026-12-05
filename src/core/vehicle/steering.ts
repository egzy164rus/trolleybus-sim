import type { SteeringConfig } from '@config/index';

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Подсистема рулевого управления:
 * - Сохраняет математическую конвенцию core: +steerNorm => +steerAngleRad => поворот ВЛЕВО (+Δyaw).
 * - Нелинейная характеристика around center (nonLinearityExponent >= 1).
 * - Снижение максимального угла на высокой скорости и конечная скорость вращения руля.
 */
export class SteeringSubsystem {
  private readonly cfg: SteeringConfig;
  private readonly maxSpeedMps: number;
  private currentSteerAngleRad = 0;
  private speedMultiplier = 1;

  public constructor(cfg: SteeringConfig, maxSpeedKmh: number) {
    this.cfg = cfg;
    this.maxSpeedMps = Math.max(1, maxSpeedKmh / 3.6);
  }

  public setSpeedMultiplier(mult: number): void {
    this.speedMultiplier = clamp(mult, 0.5, 3.0);
  }

  public reset(): void {
    this.currentSteerAngleRad = 0;
  }

  public getCurrentAngleRad(): number {
    return this.currentSteerAngleRad;
  }

  public step(dt: number, steerNorm: number, forwardSpeedMps: number): number {
    const clamped = clamp(steerNorm, -1, 1);
    const shaped =
      Math.sign(clamped) * Math.pow(Math.abs(clamped), this.cfg.nonLinearityExponent);

    const speedRatio = clamp(Math.abs(forwardSpeedMps) / this.maxSpeedMps, 0, 1);
    const speedFactor = 1 - this.cfg.highSpeedReductionFactor * speedRatio;
    const targetAngleRad = shaped * this.cfg.maxSteerAngleRad * speedFactor;

    const maxDelta = this.cfg.steerSpeedRadPerSec * this.speedMultiplier * dt;
    const diff = targetAngleRad - this.currentSteerAngleRad;
    if (Math.abs(diff) <= maxDelta) {
      this.currentSteerAngleRad = targetAngleRad;
    } else {
      this.currentSteerAngleRad += Math.sign(diff) * maxDelta;
    }

    return this.currentSteerAngleRad;
  }
}
