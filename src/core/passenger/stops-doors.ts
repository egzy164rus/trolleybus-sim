import type { DoorConfig, StopConfig, StopsConfig, TrolleybusConfig } from '@config/index';
import type {
  DoorCommand,
  Quat,
  SimEvent,
  StopAccuracyResult,
  Vec3
} from '@shared/index';
import type {
  MutableDoorSnapshot,
  MutableStopPassengerSnapshot
} from '../simulation/snapshot-buffer';

interface StopRuntime {
  readonly cfg: StopConfig;
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly rightX: number;
  readonly rightZ: number;
  waitingPassengers: number;
  visitedApproach: boolean;
  serviced: boolean;
  missedReported: boolean;
}

interface DoorRuntime {
  readonly cfg: DoorConfig;
  openRatio: number;
  isBlocked: boolean;
}

function rotateVecByQuat(vx: number, vy: number, vz: number, q: Quat): Vec3 {
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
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

/**
 * Подсистема остановок, дверей и пассажиропотока (ШАГ 9).
 * Координаты переднего и заднего бамперов вычисляются динамически из TrolleybusConfig.
 */
export class StopsAndDoorsSubsystem {
  private readonly frontBumperLocalZ: number;
  private readonly rearBumperLocalZ: number;
  private readonly passengerMassKgPerPerson: number;
  private readonly boardingRatePerSec: number;
  private readonly maxPassengers: number;
  private readonly stopPrecisionMeters: number;
  private readonly doors: DoorRuntime[];
  private readonly stops: StopRuntime[];

  private targetOpenRatio: 0 | 1 = 0;
  private passengersOnBoard = 0;
  private totalPassengersServed = 0;
  private pendingAlight = 0;
  private pendingBoard = 0;
  private exchangeAccumulator = 0;
  private ratingScore = 100;
  private lastStopResult: StopAccuracyResult = 'none';
  private lastBumperErrorM = 0;
  private doorBlockReason: string | null = null;
  private doorBlockReasonUntilSec = 0;
  private nextTractionPenaltyAtSec = 0;
  private passengerExchangeEnabled = true;

  public setPassengerExchangeEnabled(enabled: boolean): void {
    this.passengerExchangeEnabled = enabled;
    if (!enabled) {
      this.passengersOnBoard = 0;
      this.pendingAlight = 0;
      this.pendingBoard = 0;
      this.ratingScore = 100;
    }
  }

  public constructor(
    vehicleCfg: TrolleybusConfig,
    stopPrecisionMeters: number,
    stopsCfg?: StopsConfig,
    initialPassengers = 4
  ) {
    this.frontBumperLocalZ =
      vehicleCfg.dimensions.frontAxleZ - vehicleCfg.dimensions.frontOverhang;
    this.rearBumperLocalZ =
      vehicleCfg.dimensions.rearAxleZ + vehicleCfg.dimensions.rearOverhang;
    this.stopPrecisionMeters = stopPrecisionMeters;

    this.passengerMassKgPerPerson = stopsCfg?.passengerMassKgPerPerson ?? 75;
    this.boardingRatePerSec = stopsCfg?.boardingRatePerSec ?? 2;
    this.maxPassengers = Math.min(
      50,
      Math.max(0, Math.floor(vehicleCfg.mass.maxPassengerMassKg / this.passengerMassKgPerPerson))
    );
    this.passengersOnBoard = Math.min(this.maxPassengers, Math.max(0, initialPassengers));
    this.totalPassengersServed = this.passengersOnBoard;

    this.doors = vehicleCfg.cabin.doors.map((d) => ({
      cfg: d,
      openRatio: 0,
      isBlocked: false
    }));

    this.stops = (stopsCfg?.stops ?? []).map((s) => {
      const fwdX = -Math.sin(s.forwardYawRad);
      const fwdZ = -Math.cos(s.forwardYawRad);
      const rightX = -fwdZ;
      const rightZ = fwdX;
      return {
        cfg: s,
        fwdX,
        fwdZ,
        rightX,
        rightZ,
        waitingPassengers: s.waitingPassengers,
        visitedApproach: false,
        serviced: false,
        missedReported: false
      };
    });
  }

  public getPassengerMassKg(): number {
    return this.passengersOnBoard * this.passengerMassKgPerPerson;
  }

  public getTotalPassengersServed(): number {
    return this.totalPassengersServed;
  }

  public getRatingScore(): number {
    return this.ratingScore;
  }

  public applyPenalty(amount: number): number {
    if (amount > 0) {
      this.ratingScore = Math.max(0, this.ratingScore - amount);
    }
    return this.ratingScore;
  }

  public isStopServicedAndClosed(stopId: string): boolean {
    const st = this.stops.find((s) => s.cfg.id === stopId);
    if (!st) return false;
    return st.serviced && this.targetOpenRatio === 0 && !this.isDoorInterlockActive();
  }

  public isDoorInterlockActive(): boolean {
    for (let i = 0; i < this.doors.length; i++) {
      if (this.doors[i]!.openRatio > 0.01) return true;
    }
    return false;
  }

  public step(
    dt: number,
    simTimeSec: number,
    vehPos: Vec3,
    vehRot: Quat,
    forwardSpeedMps: number,
    handbrakeActive: boolean,
    rawThrottle: number,
    doorCommand: DoorCommand,
    doorsOut: MutableDoorSnapshot[],
    stopStateOut: MutableStopPassengerSnapshot,
    eventsOut: SimEvent[]
  ): { passengerMassKg: number; doorInterlockActive: boolean } {
    const frontRel = rotateVecByQuat(0, 0, this.frontBumperLocalZ, vehRot);
    const rearRel = rotateVecByQuat(0, 0, this.rearBumperLocalZ, vehRot);
    const frontX = vehPos.x + frontRel.x;
    const frontZ = vehPos.z + frontRel.z;
    const rearX = vehPos.x + rearRel.x;
    const rearZ = vehPos.z + rearRel.z;

    const vehFwd = rotateVecByQuat(0, 0, -1, vehRot);

    let activeStop: StopRuntime | null = null;
    let activeStopSFront = 0;
    let nearestApproachStop: StopRuntime | null = null;
    let nearestDistSq = Infinity;

    for (let i = 0; i < this.stops.length; i++) {
      const st = this.stops[i]!;
      const oriDot = vehFwd.x * st.fwdX + vehFwd.z * st.fwdZ;
      const latToStop =
        (st.cfg.position.x - vehPos.x) * st.rightX +
        (st.cfg.position.z - vehPos.z) * st.rightZ;

      const sFront =
        (frontX - st.cfg.position.x) * st.fwdX +
        (frontZ - st.cfg.position.z) * st.fwdZ;
      const sRear =
        (rearX - st.cfg.position.x) * st.fwdX +
        (rearZ - st.cfg.position.z) * st.fwdZ;

      // Помечаем, что ТС вошло в коридор остановки (правым бортом и попутно).
      const rightSideOk = oriDot > 0.7 && latToStop > 0.3 && latToStop <= 5.8;
      if (rightSideOk && sFront >= -st.cfg.lengthM - 5 && sRear <= 5.5) {
        st.visitedApproach = true;
      }

      // Если задний бампер ушёл дальше знака остановки на +5 м, а двери не открывались — пропуск остановки.
      if (
        this.passengerExchangeEnabled &&
        st.visitedApproach &&
        !st.serviced &&
        !st.missedReported &&
        sRear > 5.0
      ) {
        st.missedReported = true;
        this.lastStopResult = 'missed';
        this.lastBumperErrorM = sFront;
        this.ratingScore = Math.max(0, this.ratingScore - 20);
        eventsOut.push({
          type: 'stop_missed',
          simTimeSec,
          stopId: st.cfg.id,
          bumperErrorM: sFront,
          passedWithoutStopping: true
        });
      }

      if (rightSideOk && sFront >= -st.cfg.lengthM && sFront <= 2.5) {
        activeStop = st;
        activeStopSFront = sFront;
      }

      const dSq =
        (st.cfg.position.x - vehPos.x) * (st.cfg.position.x - vehPos.x) +
        (st.cfg.position.z - vehPos.z) * (st.cfg.position.z - vehPos.z);
      if (dSq < nearestDistSq && sRear <= 6.0) {
        nearestDistSq = dSq;
        nearestApproachStop = st;
      }
    }

    if (simTimeSec > this.doorBlockReasonUntilSec) {
      this.doorBlockReason = null;
    }

    // Обработка команды дверей (KeyE -> 'toggle').
    const wantsOpen =
      doorCommand === 'open' || (doorCommand === 'toggle' && this.targetOpenRatio === 0);
    const wantsClose =
      doorCommand === 'close' || (doorCommand === 'toggle' && this.targetOpenRatio === 1);

    if (wantsOpen) {
      let rejectReason: string | null = null;
      if (Math.abs(forwardSpeedMps) >= 0.1) {
        rejectReason = 'Двери заблокированы: едем';
      } else if (!handbrakeActive) {
        rejectReason = 'Двери заблокированы: нет ручника';
      } else if (activeStop === null) {
        rejectReason = 'Двери заблокированы: не на остановке';
      }

      if (rejectReason !== null) {
        this.doorBlockReason = rejectReason;
        this.doorBlockReasonUntilSec = simTimeSec + 2.5;
        eventsOut.push({
          type: 'door_open_rejected',
          simTimeSec,
          reason: rejectReason
        });
      } else if (activeStop !== null) {
        this.targetOpenRatio = 1;
        this.doorBlockReason = null;
        for (let i = 0; i < this.doors.length; i++) {
          this.doors[i]!.isBlocked = false;
        }

        if (this.passengerExchangeEnabled && !activeStop.serviced) {
          activeStop.serviced = true;
          this.lastBumperErrorM = activeStopSFront;
          const absErr = Math.abs(activeStopSFront);

          if (absErr <= this.stopPrecisionMeters) {
            this.lastStopResult = 'perfect';
            this.ratingScore += 10;
            eventsOut.push({
              type: 'stop_perfect',
              simTimeSec,
              stopId: activeStop.cfg.id,
              bumperErrorM: activeStopSFront
            });
          } else if (absErr > 1.0) {
            this.lastStopResult = 'missed';
            this.ratingScore = Math.max(0, this.ratingScore - 20);
            eventsOut.push({
              type: 'stop_missed',
              simTimeSec,
              stopId: activeStop.cfg.id,
              bumperErrorM: activeStopSFront,
              passedWithoutStopping: false
            });
          } else {
            this.lastStopResult = 'ok';
          }

          this.pendingAlight = Math.min(
            this.passengersOnBoard,
            Math.round(this.passengersOnBoard * activeStop.cfg.alightRatio)
          );
          this.pendingBoard = activeStop.waitingPassengers;
          this.exchangeAccumulator = 0;
        }
      }
    } else if (wantsClose) {
      this.targetOpenRatio = 0;
      const stillExchanging =
        this.pendingAlight > 0 ||
        (this.pendingBoard > 0 && this.passengersOnBoard < this.maxPassengers);
      if (stillExchanging) {
        this.pendingAlight = 0;
        this.pendingBoard = 0;
        this.exchangeAccumulator = 0;
        this.ratingScore = Math.max(0, this.ratingScore - 2);
        for (let i = 0; i < this.doors.length; i++) {
          this.doors[i]!.isBlocked = true;
        }
        eventsOut.push({
          type: 'door_pinch_penalty',
          simTimeSec
        });
      }
    }

    // Анимация створок дверей.
    let minOpenRatio = 1;
    let maxOpenRatio = 0;
    for (let i = 0; i < this.doors.length; i++) {
      const dr = this.doors[i]!;
      if (this.targetOpenRatio > dr.openRatio) {
        const rate = 1 / Math.max(0.1, dr.cfg.openDurationSec);
        dr.openRatio = Math.min(1, dr.openRatio + rate * dt);
      } else if (this.targetOpenRatio < dr.openRatio) {
        const rate = 1 / Math.max(0.1, dr.cfg.closeDurationSec);
        dr.openRatio = Math.max(0, dr.openRatio - rate * dt);
        if (dr.openRatio <= 0.01) {
          dr.isBlocked = false;
        }
      }
      if (dr.openRatio < minOpenRatio) minOpenRatio = dr.openRatio;
      if (dr.openRatio > maxOpenRatio) maxOpenRatio = dr.openRatio;

      const out = doorsOut[i];
      if (out) {
        out.id = dr.cfg.id;
        out.openRatio = dr.openRatio;
        out.isBlocked = dr.isBlocked;
      }
    }
    if (this.doors.length === 0) {
      minOpenRatio = 0;
      maxOpenRatio = 0;
    }

    const doorInterlockActive = maxOpenRatio > 0.01;
    const isMovingWithOpenDoors = Math.abs(forwardSpeedMps) > 1 / 3.6;
    if (
      doorInterlockActive &&
      (rawThrottle > 0.1 || isMovingWithOpenDoors) &&
      simTimeSec >= this.nextTractionPenaltyAtSec
    ) {
      this.nextTractionPenaltyAtSec = simTimeSec + 1.5;
      this.ratingScore = Math.max(0, this.ratingScore - 5);
      eventsOut.push({
        type: 'door_traction_penalty',
        simTimeSec
      });
    }

    // Посадка и высадка пассажиров (со скоростью boardingRatePerSec) при открытых дверях и скорости < 1 км/ч.
    if (
      activeStop !== null &&
      this.targetOpenRatio === 1 &&
      minOpenRatio >= 0.8 &&
      Math.abs(forwardSpeedMps) < 1 / 3.6
    ) {
      const hasWork =
        this.pendingAlight > 0 ||
        (this.pendingBoard > 0 &&
          activeStop.waitingPassengers > 0 &&
          this.passengersOnBoard < this.maxPassengers);
      if (hasWork) {
        this.exchangeAccumulator += dt * this.boardingRatePerSec;
        while (this.exchangeAccumulator >= 1) {
          this.exchangeAccumulator -= 1;
          if (this.pendingAlight > 0 && this.passengersOnBoard > 0) {
            this.passengersOnBoard -= 1;
            this.pendingAlight -= 1;
          } else if (
            this.pendingBoard > 0 &&
            activeStop.waitingPassengers > 0 &&
            this.passengersOnBoard < this.maxPassengers
          ) {
            this.passengersOnBoard += 1;
            this.totalPassengersServed += 1;
            this.pendingBoard -= 1;
            activeStop.waitingPassengers -= 1;
          } else {
            this.exchangeAccumulator = 0;
            break;
          }
        }
      }
    }

    const displayStop = activeStop ?? nearestApproachStop;
    const passengerMassKg = this.getPassengerMassKg();

    stopStateOut.activeStopId = displayStop ? displayStop.cfg.id : null;
    stopStateOut.activeStopName = displayStop ? displayStop.cfg.name : null;
    stopStateOut.inStopZone = activeStop !== null;
    stopStateOut.waitingPassengers = displayStop ? displayStop.waitingPassengers : 0;
    stopStateOut.passengersOnBoard = this.passengersOnBoard;
    stopStateOut.maxPassengers = this.maxPassengers;
    stopStateOut.passengerMassKg = passengerMassKg;
    stopStateOut.bumperErrorM = activeStop ? activeStopSFront : this.lastBumperErrorM;
    stopStateOut.lastStopResult = this.lastStopResult;
    stopStateOut.ratingScore = this.ratingScore;
    stopStateOut.doorInterlockActive = doorInterlockActive;
    stopStateOut.doorBlockReason = this.doorBlockReason;

    return {
      passengerMassKg,
      doorInterlockActive
    };
  }

  public setAllDoorsOpen(open: boolean): void {
    const ratio: 0 | 1 = open ? 1 : 0;
    this.targetOpenRatio = ratio;
    for (const d of this.doors) {
      d.openRatio = ratio;
      d.isBlocked = false;
    }
  }
}
