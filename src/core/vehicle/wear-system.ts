export type WearComponent = 'bearings' | 'brakePads' | 'poleInserts';
export type UpgradeId = 'poleInserts' | 'powerSteering' | 'soundproofing';

export interface WearStateSnapshot {
  readonly bearingsWearPct: number;
  readonly brakePadsWearPct: number;
  readonly poleInsertsWearPct: number;
  readonly upgrades: {
    readonly poleInserts: boolean;
    readonly powerSteering: boolean;
    readonly soundproofing: boolean;
  };
}

export interface WearPhysicsModifiers {
  /** Множитель максимальной скорости [0.65..1.0]. */
  readonly maxSpeedScale: number;
  /** Паразитное сопротивление качению от изношенных подшипников, Н. */
  readonly rollingResistanceForceN: number;
  /** Множитель эффективности рабочего тормоза [0.85..1.0]. */
  readonly brakeEfficiencyScale: number;
  /** Множитель допуска бокового угла/смещения штанг (увеличивается при покупке вставок). */
  readonly poleLateralToleranceMultiplier: number;
  /** Множитель скорости вращения и возврата руля (увеличивается при гидроусилителе). */
  readonly steeringSpeedMultiplier: number;
  /** Множитель громкости звуков износа (снижается при шумоизоляции). */
  readonly wearAudioMultiplier: number;
}

export interface WearStepInput {
  readonly dtSec: number;
  readonly forwardSpeedMps: number;
  readonly brakePedal: number;
  readonly longitudinalAccelMps2: number;
  readonly hasTractionPower: boolean;
  readonly poleDewiredCountDelta: number;
  readonly joltCountDelta: number;
}

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Система технического состояния и износа троллейбуса (Фаза 18.1).
 * Скрытые параметры (0-100%): подшипники, тормозные колодки, штанговые вставки.
 * Влияет на максимальную скорость, сопротивление качению, сход штанг и диагностические звуки.
 */
export class WearSystem {
  private bearingsWearPct = 0;
  private brakePadsWearPct = 0;
  private poleInsertsWearPct = 0;

  private poleInsertsUpgrade = false;
  private powerSteeringUpgrade = false;
  private soundproofingUpgrade = false;
  private enabled = true;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getSnapshot(): WearStateSnapshot {
    return {
      bearingsWearPct: this.bearingsWearPct,
      brakePadsWearPct: this.brakePadsWearPct,
      poleInsertsWearPct: this.poleInsertsWearPct,
      upgrades: {
        poleInserts: this.poleInsertsUpgrade,
        powerSteering: this.powerSteeringUpgrade,
        soundproofing: this.soundproofingUpgrade
      }
    };
  }

  public setWearLevels(levels: Partial<Record<WearComponent, number>>): void {
    if (levels.bearings !== undefined) {
      this.bearingsWearPct = clamp(levels.bearings, 0, 100);
    }
    if (levels.brakePads !== undefined) {
      this.brakePadsWearPct = clamp(levels.brakePads, 0, 100);
    }
    if (levels.poleInserts !== undefined) {
      this.poleInsertsWearPct = clamp(levels.poleInserts, 0, 100);
    }
  }

  public hasUpgrade(id: UpgradeId): boolean {
    switch (id) {
      case 'poleInserts':
        return this.poleInsertsUpgrade;
      case 'powerSteering':
        return this.powerSteeringUpgrade;
      case 'soundproofing':
        return this.soundproofingUpgrade;
    }
  }

  public applyUpgrade(id: UpgradeId): void {
    switch (id) {
      case 'poleInserts':
        this.poleInsertsUpgrade = true;
        this.poleInsertsWearPct = 0;
        break;
      case 'powerSteering':
        this.powerSteeringUpgrade = true;
        break;
      case 'soundproofing':
        this.soundproofingUpgrade = true;
        break;
    }
  }

  public repair(target: WearComponent | 'all'): void {
    if (target === 'all' || target === 'bearings') this.bearingsWearPct = 0;
    if (target === 'all' || target === 'brakePads') this.brakePadsWearPct = 0;
    if (target === 'all' || target === 'poleInserts') this.poleInsertsWearPct = 0;
  }

  public resetWearOnly(): void {
    this.repair('all');
  }

  public getModifiers(): WearPhysicsModifiers {
    const bearingRatio = this.bearingsWearPct / 100;
    const brakeRatio = this.brakePadsWearPct / 100;
    const wornInsertsPenalty = Math.max(0, (this.poleInsertsWearPct - 55) / 45) * 0.18;

    return {
      maxSpeedScale: 1 - 0.35 * bearingRatio,
      rollingResistanceForceN: bearingRatio * 2800,
      brakeEfficiencyScale: 1 - 0.15 * brakeRatio,
      poleLateralToleranceMultiplier:
        (this.poleInsertsUpgrade ? 1.28 : 1.0) * (1 - wornInsertsPenalty),
      steeringSpeedMultiplier: this.powerSteeringUpgrade ? 1.55 : 1.0,
      wearAudioMultiplier: this.soundproofingUpgrade ? 0.25 : 1.0
    };
  }

  public step(input: WearStepInput): void {
    if (!this.enabled) return;
    const dt = Math.max(0, input.dtSec);
    const absSpeed = Math.abs(input.forwardSpeedMps);

    // 1. Износ от времени и пробега
    // Базовая усталость на линии + износ подшипников пропорционально скорости
    const movingFactor = absSpeed > 0.3 ? 1 + absSpeed / 12 : 0.05;
    this.bearingsWearPct = clamp(
      this.bearingsWearPct + 0.055 * movingFactor * dt,
      0,
      100
    );

    if (input.hasTractionPower && absSpeed > 0.3) {
      const insertWearRate = this.poleInsertsUpgrade ? 0.025 : 0.065;
      this.poleInsertsWearPct = clamp(
        this.poleInsertsWearPct + insertWearRate * (absSpeed / 10) * dt,
        0,
        100
      );
    }

    // 2. Износ колодок от торможений и резких торможений / толчков
    if (input.brakePedal > 0.05 && absSpeed > 0.4) {
      const harshFactor =
        input.brakePedal > 0.65 && absSpeed > 3.0 ? 3.5 : 1.0;
      this.brakePadsWearPct = clamp(
        this.brakePadsWearPct + 0.18 * input.brakePedal * harshFactor * dt,
        0,
        100
      );
    }
    if (Math.abs(input.longitudinalAccelMps2) > 2.4 && input.brakePedal > 0.4) {
      this.brakePadsWearPct = clamp(this.brakePadsWearPct + 0.45 * dt, 0, 100);
      this.bearingsWearPct = clamp(this.bearingsWearPct + 0.2 * dt, 0, 100);
    }
    if (input.joltCountDelta > 0) {
      this.brakePadsWearPct = clamp(
        this.brakePadsWearPct + 1.4 * input.joltCountDelta,
        0,
        100
      );
      this.bearingsWearPct = clamp(
        this.bearingsWearPct + 0.6 * input.joltCountDelta,
        0,
        100
      );
    }

    // 3. Повреждение вставок при сходе штанг
    if (input.poleDewiredCountDelta > 0) {
      const dewireStep = this.poleInsertsUpgrade ? 2.2 : 5.5;
      this.poleInsertsWearPct = clamp(
        this.poleInsertsWearPct + dewireStep * input.poleDewiredCountDelta,
        0,
        100
      );
    }
  }
}
