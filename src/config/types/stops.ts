import type { Vec3 } from '@shared/index';

export interface StopConfig {
  readonly id: string;
  readonly name: string;
  /** Координата переднего знака остановки (ориентир для переднего бампера), справа (X > 0). */
  readonly position: Vec3;
  /** Длина посадочной платформы назад от знака, м. */
  readonly lengthM: number;
  /** По правилам правостороннего движения двери и остановки всегда справа ('right'). */
  readonly side: 'right';
  /** Направление движения через остановку (0 = Север -Z, + влево). */
  readonly forwardYawRad: number;
  readonly waitingPassengers: number;
  readonly alightRatio: number;
}

export interface StopsConfig {
  readonly id: string;
  readonly passengerMassKgPerPerson: number;
  readonly boardingRatePerSec: number;
  readonly stops: readonly StopConfig[];
}
