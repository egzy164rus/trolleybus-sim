import type { ComfortThresholdsConfig, ScoringWeightsConfig } from '@config/index';
import type { SimEvent } from '@shared/index';
import type { MutableComfortSnapshot } from '../simulation/snapshot-buffer';

const START_DEADZONE_SPEED_MPS = 3.0 / 3.6; // 3 км/ч: мёртвая зона плавного трогания

/**
 * Монитор комфорта пассажиров и плавности вождения (ШАГ 11).
 * Использует экспоненциальный фильтр (EMA) ускорения/рывка и кулдаун 1.5 с
 * для подавления численного шума физики на 120 Гц.
 * Штрафы начисляются только при наличии пассажиров на борту (passengersOnBoard > 0).
 */
export class ComfortMonitor {
  private readonly thresholds: ComfortThresholdsConfig;
  private readonly scoring: ScoringWeightsConfig;

  private smoothedLongAccel = 0;
  private prevSmoothedLongAccel = 0;
  private smoothedJerk = 0;
  private smoothedLatAccel = 0;
  private hasInit = false;

  private nextTriggerAllowedAtSec = 0;
  private alertUntilSec = 0;
  private lastAlertMessage: string | null = null;

  private joltCount = 0;
  private hardBrakeCount = 0;
  private hardTurnCount = 0;
  private comfortPenaltyTotal = 0;

  public constructor(thresholds: ComfortThresholdsConfig, scoring: ScoringWeightsConfig) {
    this.thresholds = thresholds;
    this.scoring = scoring;
  }

  public step(
    dt: number,
    simTimeSec: number,
    forwardSpeedMps: number,
    rawLongAccelMps2: number,
    rawLatAccelMps2: number,
    passengersOnBoard: number,
    comfortOut: MutableComfortSnapshot,
    eventsOut: SimEvent[]
  ): { penaltyApplied: number; smoothedJerkMps3: number } {
    const absSpeed = Math.abs(forwardSpeedMps);

    if (!this.hasInit || dt <= 0) {
      this.smoothedLongAccel = rawLongAccelMps2;
      this.prevSmoothedLongAccel = rawLongAccelMps2;
      this.smoothedLatAccel = rawLatAccelMps2;
      this.smoothedJerk = 0;
      this.hasInit = true;
    } else {
      const alphaAccel = dt / (0.16 + dt);
      const alphaLat = dt / (0.12 + dt);
      const alphaJerk = dt / (0.10 + dt);

      this.prevSmoothedLongAccel = this.smoothedLongAccel;
      this.smoothedLongAccel += alphaAccel * (rawLongAccelMps2 - this.smoothedLongAccel);
      this.smoothedLatAccel += alphaLat * (rawLatAccelMps2 - this.smoothedLatAccel);

      // В стартовой мёртвой зоне (< 3 км/ч) не накапливаем рывок от трогания с места.
      if (absSpeed < START_DEADZONE_SPEED_MPS) {
        this.smoothedJerk = 0;
      } else {
        const derivJerk = (this.smoothedLongAccel - this.prevSmoothedLongAccel) / dt;
        this.smoothedJerk += alphaJerk * (derivJerk - this.smoothedJerk);
      }
    }

    if (simTimeSec > this.alertUntilSec) {
      this.lastAlertMessage = null;
    }

    let penaltyApplied = 0;

    // События и штрафы фиксируем только после прогрева физики (>0.4с), при скорости >= 3 км/ч и наличии пассажиров.
    if (
      simTimeSec > 0.4 &&
      absSpeed >= START_DEADZONE_SPEED_MPS &&
      passengersOnBoard > 0 &&
      simTimeSec >= this.nextTriggerAllowedAtSec
    ) {
      const hardBrake = this.smoothedLongAccel < -this.thresholds.hardBrakeAccelMps2;
      const absJerk = Math.abs(this.smoothedJerk);
      const jolt = absJerk > this.thresholds.passengerJoltJerkMps3;
      const hardTurn =
        absSpeed > 1.5 && Math.abs(this.smoothedLatAccel) > this.thresholds.hardLateralAccelMps2;

      if (hardBrake || jolt || hardTurn) {
        this.nextTriggerAllowedAtSec = simTimeSec + 1.5;
        this.joltCount += 1;
        penaltyApplied = this.scoring.passengerJoltPenalty;
        this.comfortPenaltyTotal += penaltyApplied;

        let direction: 'forward' | 'backward' | 'lateral' = 'forward';
        let alertText = `Резкий рывок! (-${penaltyApplied})`;
        let jerkValue = this.smoothedJerk;

        if (hardBrake) {
          this.hardBrakeCount += 1;
          direction = 'backward';
          alertText = `Резкое торможение! (-${penaltyApplied})`;
          jerkValue = Math.max(absJerk, Math.abs(this.smoothedLongAccel));
        } else if (hardTurn) {
          this.hardTurnCount += 1;
          direction = 'lateral';
          alertText = `Сильный крен в повороте! (-${penaltyApplied})`;
          jerkValue = Math.abs(this.smoothedLatAccel);
        } else {
          direction = this.smoothedJerk >= 0 ? 'forward' : 'backward';
        }

        this.lastAlertMessage = alertText;
        this.alertUntilSec = simTimeSec + 1.8;

        eventsOut.push({
          type: 'passenger_jolt',
          simTimeSec,
          jerkMps3: jerkValue,
          direction
        });
      }
    }

    comfortOut.joltCount = this.joltCount;
    comfortOut.hardBrakeCount = this.hardBrakeCount;
    comfortOut.hardTurnCount = this.hardTurnCount;
    comfortOut.comfortPenaltyTotal = this.comfortPenaltyTotal;
    comfortOut.comfortIndex = Math.max(0, 100 - this.joltCount * 10);
    comfortOut.lastAlertMessage = this.lastAlertMessage;

    return {
      penaltyApplied,
      smoothedJerkMps3: this.smoothedJerk
    };
  }
}
