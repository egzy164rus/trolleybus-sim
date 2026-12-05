export type ScheduleStatus = 'ahead' | 'on_time' | 'late_warn' | 'late_penalty';

export interface ScheduleSnapshot {
  readonly enabled: boolean;
  readonly elapsedSec: number;
  readonly nextScheduledSec: number;
  /** deltaSec < 0 => опережение, deltaSec > 0 => опоздание */
  readonly deltaSec: number;
  readonly status: ScheduleStatus;
  readonly formattedText: string;
}

export interface ScheduleArrivalOutcome {
  readonly stopId: string;
  readonly deltaSec: number;
  readonly bonusRub: number;
  readonly fineRub: number;
}

export const SCHEDULE_ON_TIME_TOLERANCE_SEC = 60; // ±1 мин = бонус +10 ₽
export const SCHEDULE_LATE_PENALTY_THRESHOLD_SEC = 180; // >3 мин = штраф
export const SCHEDULE_ON_TIME_BONUS_RUB = 10;
export const SCHEDULE_LATE_FINE_RUB = 30;

export function formatScheduleDelta(deltaSec: number): string {
  const sign = deltaSec >= 0 ? '+' : '-';
  const abs = Math.max(0, Math.round(Math.abs(deltaSec)));
  const mm = Math.floor(abs / 60)
    .toString()
    .padStart(2, '0');
  const ss = (abs % 60).toString().padStart(2, '0');
  return `${sign}${mm}:${ss}`;
}

/**
 * Система расписания (Фаза 21.3):
 * - Отслеживает опережение/опоздание относительно планового графика остановок;
 * - Прибытие вовремя (±1 мин) => бонус +10 ₽;
 * - Опоздание > 3 мин => штраф -30 ₽.
 */
export class ScheduleSystem {
  private readonly settledStops = new Set<string>();
  private enabled = true;

  public reset(): void {
    this.settledStops.clear();
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public evaluateSnapshot(
    elapsedSec: number,
    nextScheduledSec: number,
    hasActiveRoute: boolean
  ): ScheduleSnapshot {
    if (!this.enabled || !hasActiveRoute) {
      return {
        enabled: false,
        elapsedSec,
        nextScheduledSec,
        deltaSec: 0,
        status: 'on_time',
        formattedText: 'Свободно'
      };
    }

    const deltaSec = elapsedSec - nextScheduledSec;
    let status: ScheduleStatus = 'on_time';
    if (deltaSec < -SCHEDULE_ON_TIME_TOLERANCE_SEC) {
      status = 'ahead';
    } else if (deltaSec > SCHEDULE_LATE_PENALTY_THRESHOLD_SEC) {
      status = 'late_penalty';
    } else if (deltaSec > SCHEDULE_ON_TIME_TOLERANCE_SEC) {
      status = 'late_warn';
    }

    const prefix = deltaSec > 5 ? 'Опозд.' : deltaSec < -5 ? 'Опер.' : 'График';
    return {
      enabled: true,
      elapsedSec,
      nextScheduledSec,
      deltaSec,
      status,
      formattedText: `${prefix} ${formatScheduleDelta(deltaSec)}`
    };
  }

  /**
   * Оценивает прибытие на остановку (вызывается при остановке и открытии дверей в зоне остановки).
   * На каждой остановке срабатывает максимум 1 раз за рейс.
   */
  public evaluateStopArrival(
    stopId: string,
    elapsedSec: number,
    scheduledSec: number
  ): ScheduleArrivalOutcome | null {
    if (!this.enabled || !stopId || this.settledStops.has(stopId)) {
      return null;
    }
    this.settledStops.add(stopId);

    const deltaSec = elapsedSec - scheduledSec;
    if (Math.abs(deltaSec) <= SCHEDULE_ON_TIME_TOLERANCE_SEC) {
      return {
        stopId,
        deltaSec,
        bonusRub: SCHEDULE_ON_TIME_BONUS_RUB,
        fineRub: 0
      };
    }
    if (deltaSec > SCHEDULE_LATE_PENALTY_THRESHOLD_SEC) {
      return {
        stopId,
        deltaSec,
        bonusRub: 0,
        fineRub: SCHEDULE_LATE_FINE_RUB
      };
    }
    return {
      stopId,
      deltaSec,
      bonusRub: 0,
      fineRub: 0
    };
  }
}
