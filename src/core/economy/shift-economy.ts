import type { SimEvent } from '@shared/index';

export interface ShiftEconomySnapshot {
  readonly shiftActive: boolean;
  readonly freeRoam: boolean;
  readonly passengersServed: number;
  readonly passengerRevenueRub: number;
  readonly bonusesRub: number;
  readonly energyConsumedKwh: number;
  readonly energyCostRub: number;
  readonly finesRub: number;
  readonly dewireFinesCount: number;
  readonly doorFinesCount: number;
  readonly stopMissedFinesCount: number;
  readonly redLightFinesCount: number;
  readonly collisionFinesCount: number;
  readonly driverRating: number;
  readonly netShiftEarningsRub: number;
  readonly walletBalanceRub: number;
  readonly availableTotalRub: number;
}

export const TICKET_PRICE_RUB = 5;
export const ENERGY_PRICE_PER_KWH_RUB = 0.5;
export const FINE_POLE_DEWIRE_RUB = 50;
export const FINE_DOOR_VIOLATION_RUB = 30;
export const FINE_DOOR_PINCH_RUB = 20;
export const FINE_STOP_MISSED_RUB = 40;
export const FINE_STOP_REQUEST_IGNORED_RUB = 35;
export const FINE_RED_LIGHT_RUB = 100;
export const FINE_TRAFFIC_COLLISION_RUB = 80;

/**
 * Расчёт дохода смены по точной формуле Фазы 18.2 (+ бонусы Фазы 21):
 *   Доход = (Пассажиры * 5 руб) + Бонусы - Штрафы - (Расход энергии кВт*ч * 0.5 руб)
 */
export function computeShiftNetEarningsRub(
  passengersServed: number,
  finesRub: number,
  energyConsumedKwh: number,
  bonusesRub = 0
): number {
  const gross = Math.max(0, passengersServed) * TICKET_PRICE_RUB + Math.max(0, bonusesRub);
  const energyCost = Math.max(0, energyConsumedKwh) * ENERGY_PRICE_PER_KWH_RUB;
  return Number((gross - Math.max(0, finesRub) - energyCost).toFixed(2));
}

export interface ShiftStepInput {
  readonly dtSec: number;
  readonly totalPassengersServed: number;
  readonly forwardSpeedMps: number;
  readonly motorTorqueNm: number;
  readonly hasTractionPower: boolean;
  readonly wheelRadiusM: number;
  readonly gearRatio: number;
  readonly events: readonly SimEvent[];
}

/**
 * Экономика смены и баланс игрока (Фаза 18.2).
 */
export class ShiftEconomySystem {
  private shiftActive = true;
  private freeRoam = false;
  private baselinePassengersServed = 0;
  private shiftPassengersServed = 0;
  private bonusesRub = 0;
  private energyConsumedKwh = 0;
  private finesRub = 0;
  private dewireFinesCount = 0;
  private doorFinesCount = 0;
  private stopMissedFinesCount = 0;
  private redLightFinesCount = 0;
  private collisionFinesCount = 0;
  private driverRating = 100;
  private walletBalanceRub = 0;
  private hasBaseline = false;

  public constructor(initialWalletRub = 0) {
    this.walletBalanceRub = Math.max(0, initialWalletRub);
  }

  public setFreeRoam(enabled: boolean): void {
    this.freeRoam = enabled;
  }

  public isFreeRoam(): boolean {
    return this.freeRoam;
  }

  public startNewShift(currentTotalPassengersServed = 0): void {
    this.shiftActive = true;
    this.baselinePassengersServed = Math.max(0, currentTotalPassengersServed);
    this.hasBaseline = true;
    this.shiftPassengersServed = 0;
    this.bonusesRub = 0;
    this.energyConsumedKwh = 0;
    this.finesRub = 0;
    this.dewireFinesCount = 0;
    this.doorFinesCount = 0;
    this.stopMissedFinesCount = 0;
    this.redLightFinesCount = 0;
    this.collisionFinesCount = 0;
    this.driverRating = 100;
  }

  public addManualPassengers(count: number): void {
    if (!this.shiftActive || this.freeRoam || count <= 0) return;
    this.shiftPassengersServed += count;
  }

  public recordDerailPenalty(): void {
    if (!this.shiftActive || this.freeRoam) return;
    this.finesRub += FINE_POLE_DEWIRE_RUB;
    this.dewireFinesCount += 1;
    this.driverRating = Math.max(0, this.driverRating - 5);
  }

  public recordStopRequestIgnored(): void {
    if (!this.shiftActive || this.freeRoam) return;
    this.finesRub += FINE_STOP_REQUEST_IGNORED_RUB;
    this.stopMissedFinesCount += 1;
    this.driverRating = Math.max(0, this.driverRating - 10);
  }

  public recordRedLightViolation(): void {
    if (!this.shiftActive || this.freeRoam) return;
    this.finesRub += FINE_RED_LIGHT_RUB;
    this.redLightFinesCount += 1;
    this.driverRating = Math.max(0, this.driverRating - 15);
  }

  public recordTrafficCollision(): void {
    if (!this.shiftActive || this.freeRoam) return;
    this.finesRub += FINE_TRAFFIC_COLLISION_RUB;
    this.collisionFinesCount += 1;
    this.driverRating = Math.max(0, this.driverRating - 12);
  }

  public recordScheduleOutcome(bonusRub: number, fineRub: number): void {
    if (!this.shiftActive || this.freeRoam) return;
    if (bonusRub > 0) {
      this.bonusesRub += bonusRub;
      this.driverRating = Math.min(100, this.driverRating + 2);
    }
    if (fineRub > 0) {
      this.finesRub += fineRub;
      this.driverRating = Math.max(0, this.driverRating - 5);
    }
  }

  public step(input: ShiftStepInput): void {
    if (!this.shiftActive) return;

    if (!this.hasBaseline) {
      this.baselinePassengersServed = Math.max(0, input.totalPassengersServed);
      this.hasBaseline = true;
    }
    if (!this.freeRoam) {
      const deltaServed = Math.max(
        0,
        input.totalPassengersServed - this.baselinePassengersServed
      );
      if (deltaServed > this.shiftPassengersServed) {
        this.shiftPassengersServed = deltaServed;
      }
    }

    // Расход электроэнергии кВт*ч при работе тягового двигателя (с учётом КПД ~0.86)
    if (input.hasTractionPower && Math.abs(input.motorTorqueNm) > 1) {
      const wheelOmega = Math.max(0.5, Math.abs(input.forwardSpeedMps) / Math.max(0.2, input.wheelRadiusM));
      const motorOmega = wheelOmega * Math.max(1, input.gearRatio);
      const mechPowerW = Math.abs(input.motorTorqueNm) * motorOmega;
      const elecPowerKw = (mechPowerW / 0.86) / 1000;
      this.energyConsumedKwh += elecPowerKw * (Math.max(0, input.dtSec) / 3600);
    }

    if (!this.freeRoam) {
      for (const ev of input.events) {
        if (ev.type === 'pole_dewired') {
          this.finesRub += FINE_POLE_DEWIRE_RUB;
          this.dewireFinesCount += 1;
          this.driverRating = Math.max(0, this.driverRating - 5);
        } else if (ev.type === 'door_traction_penalty') {
          this.finesRub += FINE_DOOR_VIOLATION_RUB;
          this.doorFinesCount += 1;
          this.driverRating = Math.max(0, this.driverRating - 4);
        } else if (ev.type === 'door_pinch_penalty') {
          this.finesRub += FINE_DOOR_PINCH_RUB;
          this.doorFinesCount += 1;
          this.driverRating = Math.max(0, this.driverRating - 3);
        } else if (ev.type === 'stop_missed') {
          this.finesRub += FINE_STOP_MISSED_RUB;
          this.stopMissedFinesCount += 1;
          this.driverRating = Math.max(0, this.driverRating - 8);
        }
      }
    }
  }

  public finishShift(): ShiftEconomySnapshot {
    if (this.shiftActive) {
      const net = computeShiftNetEarningsRub(
        this.shiftPassengersServed,
        this.finesRub,
        this.energyConsumedKwh,
        this.bonusesRub
      );
      this.walletBalanceRub = Number(Math.max(0, this.walletBalanceRub + net).toFixed(2));
      this.shiftActive = false;
    }
    return this.getSnapshot();
  }

  public getWalletBalanceRub(): number {
    return this.walletBalanceRub;
  }

  public addWalletRub(amount: number): void {
    this.walletBalanceRub = Number(Math.max(0, this.walletBalanceRub + amount).toFixed(2));
  }

  public spendFromWallet(costRub: number): boolean {
    if (costRub < 0) return false;
    const snap = this.getSnapshot();
    if (snap.availableTotalRub + 1e-6 < costRub) return false;

    // Если деньги тратятся из текущей ещё не закрытой смены или из кошелька
    if (this.walletBalanceRub >= costRub) {
      this.walletBalanceRub = Number((this.walletBalanceRub - costRub).toFixed(2));
      return true;
    }

    // При активной смене добираем из текущего положительного заработка за смену, фиксируя остаток
    const shortage = costRub - this.walletBalanceRub;
    this.walletBalanceRub = 0;
    this.finesRub = Number((this.finesRub + shortage).toFixed(2));
    return true;
  }

  public getSnapshot(): ShiftEconomySnapshot {
    const netShift = computeShiftNetEarningsRub(
      this.shiftPassengersServed,
      this.finesRub,
      this.energyConsumedKwh,
      this.bonusesRub
    );
    const availableTotalRub = this.shiftActive
      ? Number(Math.max(0, this.walletBalanceRub + netShift).toFixed(2))
      : this.walletBalanceRub;

    return {
      shiftActive: this.shiftActive,
      freeRoam: this.freeRoam,
      passengersServed: this.shiftPassengersServed,
      passengerRevenueRub: this.shiftPassengersServed * TICKET_PRICE_RUB,
      bonusesRub: Number(this.bonusesRub.toFixed(2)),
      energyConsumedKwh: Number(this.energyConsumedKwh.toFixed(3)),
      energyCostRub: Number((this.energyConsumedKwh * ENERGY_PRICE_PER_KWH_RUB).toFixed(2)),
      finesRub: Number(this.finesRub.toFixed(2)),
      dewireFinesCount: this.dewireFinesCount,
      doorFinesCount: this.doorFinesCount,
      stopMissedFinesCount: this.stopMissedFinesCount,
      redLightFinesCount: this.redLightFinesCount,
      collisionFinesCount: this.collisionFinesCount,
      driverRating: this.driverRating,
      netShiftEarningsRub: netShift,
      walletBalanceRub: this.walletBalanceRub,
      availableTotalRub
    };
  }
}
