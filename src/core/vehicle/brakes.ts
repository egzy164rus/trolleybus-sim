import type { BrakesConfig } from '@config/index';

export interface BrakesOutput {
  /** Нормализованное усилие рабочего пневмотормоза [0..1]. */
  readonly effectiveBrake: number;
  /** Давление в тормозных камерах, бар. */
  readonly pneumaticPressureBar: number;
  /** Итоговый суммарный тормозной момент (рабочий + стояночный) на все колёса, Н*м. */
  readonly totalBrakeTorqueNm: number;
  readonly handbrakeActive: boolean;
}

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Пневматический тормозной привод и стояночный тормоз.
 * Не зависит от Rapier; преобразует rawBrake -> pneumaticPressure -> effectiveBrake.
 */
export class BrakesSubsystem {
  private readonly cfg: BrakesConfig;
  private normalizedPressure = 0;
  private efficiencyMultiplier = 1;

  public constructor(cfg: BrakesConfig) {
    this.cfg = cfg;
  }

  public setEfficiencyMultiplier(mult: number): void {
    this.efficiencyMultiplier = clamp(mult, 0.5, 1.1);
  }

  public reset(): void {
    this.normalizedPressure = 0;
  }

  public step(dt: number, rawBrake: number, handbrake: boolean): BrakesOutput {
    const target = clamp(rawBrake, 0, 1);

    if (target > this.normalizedPressure) {
      const buildRate = 1 / this.cfg.pneumaticBuildDelaySec;
      this.normalizedPressure = Math.min(target, this.normalizedPressure + buildRate * dt);
    } else if (target < this.normalizedPressure) {
      const releaseRate = 1 / this.cfg.pneumaticReleaseDelaySec;
      this.normalizedPressure = Math.max(target, this.normalizedPressure - releaseRate * dt);
    }

    const effectiveBrake = this.normalizedPressure;
    const pneumaticPressureBar = effectiveBrake * this.cfg.maxPressureBar;
    const pneumaticTorqueNm =
      effectiveBrake * this.cfg.maxPneumaticTorqueNm * this.efficiencyMultiplier;
    const handbrakeTorqueNm = handbrake ? this.cfg.handbrakeTorqueNm : 0;

    return {
      effectiveBrake,
      pneumaticPressureBar,
      totalBrakeTorqueNm: Math.max(pneumaticTorqueNm, handbrakeTorqueNm),
      handbrakeActive: handbrake
    };
  }
}
