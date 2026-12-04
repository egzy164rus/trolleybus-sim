import type {
  CatenaryConfig,
  RouteConfig,
  SimSettingsConfig,
  StopsConfig,
  TrolleybusConfig
} from '@config/index';
import type { SimControlCommand } from '@shared/index';
import { StraightWireModel } from '../catenary/wire-model';
import { StopsAndDoorsSubsystem } from '../passenger/stops-doors';
import { RapierVehicleAdapter } from '../physics/rapier-vehicle';
import { PoleSimulation } from '../poles/pole-physics';
import { RouteTracker } from '../route/route-tracker';
import { BrakesSubsystem } from '../vehicle/brakes';
import { ComfortMonitor } from '../vehicle/comfort-monitor';
import { DrivetrainSubsystem } from '../vehicle/drivetrain';
import { SteeringSubsystem } from '../vehicle/steering';
import { DoubleSnapshotBuffer, type SnapshotPair } from './snapshot-buffer';

/**
 * Главный класс ядра симуляции (без рендера и DOM).
 * Выполняет фиксированный шаг dt = 1 / simSettings.fixedHz и обновляет двойной буфер снимков.
 */
export class SimulationCore {
  private readonly fixedDtSec: number;
  private readonly avgWheelRadiusM: number;
  private readonly physics: RapierVehicleAdapter;
  private readonly drivetrain: DrivetrainSubsystem;
  private readonly brakes: BrakesSubsystem;
  private readonly steering: SteeringSubsystem;
  private readonly wireModel: StraightWireModel | null;
  private readonly leftPole: PoleSimulation;
  private readonly rightPole: PoleSimulation;
  private readonly hasCatenaryPhysics: boolean;
  private readonly stopsDoors: StopsAndDoorsSubsystem;
  private readonly hasStopsSubsystem: boolean;
  private readonly comfortMonitor: ComfortMonitor;
  private readonly poleDewirePenalty: number;
  private readonly routeTracker: RouteTracker;
  private readonly snapshots: DoubleSnapshotBuffer;

  private tick = 0;
  private simTimeSec = 0;
  private currentPassengerMassKg: number;
  private prevForwardSpeedMps = 0;
  private prevLongitudinalAccelMps2 = 0;

  public constructor(
    vehicleCfg: TrolleybusConfig,
    simSettings: SimSettingsConfig,
    catenaryCfg?: CatenaryConfig,
    passengerMassKg = 0,
    stopsCfg?: StopsConfig,
    routeCfg?: RouteConfig
  ) {
    this.fixedDtSec = 1 / simSettings.fixedHz;
    this.hasStopsSubsystem = stopsCfg !== undefined;
    this.stopsDoors = new StopsAndDoorsSubsystem(
      vehicleCfg,
      simSettings.scoring.stopPrecisionMeters,
      stopsCfg,
      this.hasStopsSubsystem ? 4 : 0
    );
    this.comfortMonitor = new ComfortMonitor(simSettings.comfort, simSettings.scoring);
    this.poleDewirePenalty = simSettings.scoring.poleDewirePenalty;
    this.routeTracker = new RouteTracker(vehicleCfg, routeCfg, stopsCfg);
    this.currentPassengerMassKg = this.hasStopsSubsystem
      ? this.stopsDoors.getPassengerMassKg()
      : Math.max(0, passengerMassKg);

    let radiusSum = 0;
    let drivenRadiusSum = 0;
    let drivenCount = 0;
    for (const w of vehicleCfg.wheels) {
      radiusSum += w.radius;
      if (w.driven) {
        drivenRadiusSum += w.radius;
        drivenCount++;
      }
    }
    this.avgWheelRadiusM = radiusSum / vehicleCfg.wheels.length;
    const drivenRadiusM = drivenCount > 0 ? drivenRadiusSum / drivenCount : this.avgWheelRadiusM;

    this.physics = new RapierVehicleAdapter(vehicleCfg, simSettings, this.currentPassengerMassKg);
    this.drivetrain = new DrivetrainSubsystem(vehicleCfg.drivetrain, drivenRadiusM);
    this.brakes = new BrakesSubsystem(vehicleCfg.brakes);
    this.steering = new SteeringSubsystem(vehicleCfg.steering, vehicleCfg.drivetrain.maxSpeedKmh);

    this.hasCatenaryPhysics = catenaryCfg !== undefined;
    this.wireModel = catenaryCfg ? new StraightWireModel(catenaryCfg) : null;

    // ШАГ 7: при наличии КС обе штанги (левая X < 0 и правая X > 0) активны на проводах независимо.
    this.leftPole = new PoleSimulation(
      'left',
      vehicleCfg.poles,
      simSettings.poleReverseRule,
      this.hasCatenaryPhysics ? 'on_wire' : 'stowed'
    );
    this.rightPole = new PoleSimulation(
      'right',
      vehicleCfg.poles,
      simSettings.poleReverseRule,
      this.hasCatenaryPhysics ? 'on_wire' : 'stowed'
    );

    this.snapshots = new DoubleSnapshotBuffer(vehicleCfg, catenaryCfg);

    // Инициализируем оба буфера начальной позой и штангами на tick = 0.
    const initBuf = this.snapshots.getCurrForInit();
    this.physics.readState(initBuf.vehicle, initBuf.wheels);
    if (this.hasCatenaryPhysics && this.wireModel) {
      this.wireModel.updateSwitchApproaches(initBuf.vehicle.position, false);
      this.leftPole.step(
        this.fixedDtSec,
        initBuf.vehicle.position,
        initBuf.vehicle.rotation,
        0,
        0,
        this.wireModel,
        false,
        false,
        initBuf.poles[0],
        false
      );
      this.rightPole.step(
        this.fixedDtSec,
        initBuf.vehicle.position,
        initBuf.vehicle.rotation,
        0,
        0,
        this.wireModel,
        false,
        false,
        initBuf.poles[1],
        false
      );
      this.wireModel.copySwitchSnapshotsInto(initBuf.switches);
      const hasInitTraction = this.leftPole.isOnWire() && this.rightPole.isOnWire();
      this.drivetrain.setTractionPower(hasInitTraction);
      initBuf.vehicle.hasTractionPower = hasInitTraction;
    }
    this.stopsDoors.step(
      this.fixedDtSec,
      0,
      initBuf.vehicle.position,
      initBuf.vehicle.rotation,
      0,
      false,
      0,
      'none',
      initBuf.doors,
      initBuf.stopState,
      initBuf.events
    );
    this.routeTracker.step(
      0,
      0,
      initBuf.vehicle.position,
      initBuf.vehicle.rotation,
      this.stopsDoors,
      initBuf.events,
      initBuf.route
    );
    initBuf.events.length = 0;
    this.snapshots.syncPrevToCurr();
  }

  public getFixedDtSec(): number {
    return this.fixedDtSec;
  }

  public setTractionPower(hasPower: boolean): void {
    this.drivetrain.setTractionPower(hasPower);
  }

  public getSnapshots(): SnapshotPair {
    return this.snapshots.getSnapshots();
  }

  public step(
    command: SimControlCommand,
    passengerMassKg?: number
  ): SnapshotPair {
    if (passengerMassKg !== undefined) {
      const clamped = Math.max(0, passengerMassKg);
      if (clamped !== this.currentPassengerMassKg) {
        this.currentPassengerMassKg = clamped;
        this.physics.setPassengerMassKg(this.currentPassengerMassKg);
      }
    }

    const dt = this.fixedDtSec;
    const curr = this.snapshots.beginStep();

    const steerAngleRad = this.steering.step(
      dt,
      command.steerNorm,
      this.prevForwardSpeedMps
    );

    const driveOut = this.drivetrain.step(
      dt,
      command.throttle,
      command.brake,
      command.reverseGear,
      this.prevForwardSpeedMps
    );

    const brakeOut = this.brakes.step(dt, command.brake, command.handbrake);

    const pneumaticBrakeForceN = brakeOut.totalBrakeTorqueNm / this.avgWheelRadiusM;
    const totalBrakeForceN = pneumaticBrakeForceN + driveOut.regenBrakeForceN;

    this.physics.step(dt, driveOut.driveForceN, totalBrakeForceN, steerAngleRad);
    this.physics.readState(curr.vehicle, curr.wheels);

    this.tick += 1;
    this.simTimeSec += dt;
    curr.tick = this.tick;
    curr.simTimeSec = this.simTimeSec;

    const newForwardSpeed = curr.vehicle.forwardSpeedMps;
    const longitudinalAccel = (newForwardSpeed - this.prevForwardSpeedMps) / dt;
    const longitudinalJerk = (longitudinalAccel - this.prevLongitudinalAccelMps2) / dt;
    const yawRate = curr.vehicle.angularVelocity.y;
    const lateralAccel = newForwardSpeed * yawRate;

    this.prevForwardSpeedMps = newForwardSpeed;
    this.prevLongitudinalAccelMps2 = longitudinalAccel;

    const sdRes = this.stopsDoors.step(
      dt,
      this.simTimeSec,
      curr.vehicle.position,
      curr.vehicle.rotation,
      newForwardSpeed,
      brakeOut.handbrakeActive,
      command.throttle,
      command.doorCommand,
      curr.doors,
      curr.stopState,
      curr.events
    );

    this.drivetrain.setDoorInterlock(sdRes.doorInterlockActive);
    if (this.hasStopsSubsystem && passengerMassKg === undefined) {
      if (sdRes.passengerMassKg !== this.currentPassengerMassKg) {
        this.currentPassengerMassKg = sdRes.passengerMassKg;
        this.physics.setPassengerMassKg(this.currentPassengerMassKg);
      }
    }

    const comfortRes = this.comfortMonitor.step(
      dt,
      this.simTimeSec,
      newForwardSpeed,
      longitudinalAccel,
      lateralAccel,
      curr.stopState.passengersOnBoard,
      curr.comfort,
      curr.events
    );
    if (comfortRes.penaltyApplied > 0) {
      curr.stopState.ratingScore = this.stopsDoors.applyPenalty(comfortRes.penaltyApplied);
    }

    if (this.hasCatenaryPhysics && this.wireModel) {
      const isDrawingCurrent =
        this.leftPole.isOnWire() && this.rightPole.isOnWire() && command.throttle > 0.1;
      this.wireModel.updateSwitchApproaches(curr.vehicle.position, isDrawingCurrent);

      const leftRes = this.leftPole.step(
        dt,
        curr.vehicle.position,
        curr.vehicle.rotation,
        newForwardSpeed,
        curr.vehicle.linearVelocity.y,
        this.wireModel,
        command.reattachPoles,
        command.lowerPoles,
        curr.poles[0],
        isDrawingCurrent
      );
      const rightRes = this.rightPole.step(
        dt,
        curr.vehicle.position,
        curr.vehicle.rotation,
        newForwardSpeed,
        curr.vehicle.linearVelocity.y,
        this.wireModel,
        command.reattachPoles,
        command.lowerPoles,
        curr.poles[1],
        isDrawingCurrent
      );

      if (leftRes.stateChangedToDewired !== null) {
        curr.stopState.ratingScore = this.stopsDoors.applyPenalty(this.poleDewirePenalty);
        curr.events.push({
          type: 'pole_dewired',
          simTimeSec: this.simTimeSec,
          side: 'left',
          reason: leftRes.stateChangedToDewired
        });
        if (leftRes.dewiredOnSwitchId) {
          const swEv = this.wireModel.notifyPoleDewiredOnSwitch(leftRes.dewiredOnSwitchId);
          if (swEv) {
            curr.events.push({
              type: 'switch_passed',
              simTimeSec: this.simTimeSec,
              switchId: swEv.switchId,
              selectedBranch: swEv.selectedBranch,
              success: swEv.success
            });
          }
        }
      }
      if (leftRes.stateChangedToReattached) {
        curr.events.push({
          type: 'pole_reattached',
          simTimeSec: this.simTimeSec,
          side: 'left'
        });
      }
      if (rightRes.stateChangedToDewired !== null) {
        curr.stopState.ratingScore = this.stopsDoors.applyPenalty(this.poleDewirePenalty);
        curr.events.push({
          type: 'pole_dewired',
          simTimeSec: this.simTimeSec,
          side: 'right',
          reason: rightRes.stateChangedToDewired
        });
        if (rightRes.dewiredOnSwitchId) {
          const swEv = this.wireModel.notifyPoleDewiredOnSwitch(rightRes.dewiredOnSwitchId);
          if (swEv) {
            curr.events.push({
              type: 'switch_passed',
              simTimeSec: this.simTimeSec,
              switchId: swEv.switchId,
              selectedBranch: swEv.selectedBranch,
              success: swEv.success
            });
          }
        }
      }
      if (rightRes.stateChangedToReattached) {
        curr.events.push({
          type: 'pole_reattached',
          simTimeSec: this.simTimeSec,
          side: 'right'
        });
      }

      const passEvents = this.wireModel.checkSwitchCompletion(
        curr.poles[0].shoeWorld,
        curr.poles[1].shoeWorld,
        this.leftPole.isOnWire(),
        this.rightPole.isOnWire()
      );
      for (let i = 0; i < passEvents.length; i++) {
        const pev = passEvents[i]!;
        curr.events.push({
          type: 'switch_passed',
          simTimeSec: this.simTimeSec,
          switchId: pev.switchId,
          selectedBranch: pev.selectedBranch,
          success: pev.success
        });
      }

      this.wireModel.copySwitchSnapshotsInto(curr.switches);

      // Тяга есть только когда ОБЕ штанги на проводах (+ и - цепь троллейбуса).
      this.drivetrain.setTractionPower(this.leftPole.isOnWire() && this.rightPole.isOnWire());
    }

    curr.vehicle.longitudinalAccelMps2 = longitudinalAccel;
    curr.vehicle.longitudinalJerkMps3 = longitudinalJerk;
    curr.vehicle.lateralAccelMps2 = lateralAccel;
    curr.vehicle.steerAngleRad = steerAngleRad;
    curr.vehicle.reverseGear = command.reverseGear;
    curr.vehicle.handbrakeActive = brakeOut.handbrakeActive;
    curr.vehicle.hasTractionPower = this.drivetrain.getTractionPower();
    curr.vehicle.motorTorqueNm = driveOut.motorTorqueNm;
    curr.vehicle.regenBrakeTorqueNm = driveOut.regenBrakeTorqueNm;
    curr.vehicle.pneumaticBrakePressureBar = brakeOut.pneumaticPressureBar;

    this.routeTracker.step(
      dt,
      this.simTimeSec,
      curr.vehicle.position,
      curr.vehicle.rotation,
      this.stopsDoors,
      curr.events,
      curr.route
    );

    return this.snapshots.getSnapshots();
  }

  public dispose(): void {
    this.physics.dispose();
  }
}
