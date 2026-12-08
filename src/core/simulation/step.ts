import type {
  CatenaryConfig,
  RouteConfig,
  SimSettingsConfig,
  StopsConfig,
  TrolleybusConfig
} from '@config/index';
import type {
  PantographDerailEvent,
  PoleDewireReason,
  SimControlCommand,
  SwitchTraversalReason
} from '@shared/index';
import { StraightWireModel } from '../catenary/wire-model';
import { StopsAndDoorsSubsystem } from '../passenger/stops-doors';
import { computeWetRoadGrip, RapierVehicleAdapter } from '../physics/rapier-vehicle';
import { PoleSimulation } from '../poles/pole-physics';
import { RouteTracker } from '../route/route-tracker';
import { BrakesSubsystem } from '../vehicle/brakes';
import { ComfortMonitor } from '../vehicle/comfort-monitor';
import { DrivetrainSubsystem } from '../vehicle/drivetrain';
import { SteeringSubsystem } from '../vehicle/steering';
import { WearSystem } from '../vehicle/wear-system';
import { DoubleSnapshotBuffer, type SnapshotPair } from './snapshot-buffer';

export interface InitialVehiclePose {
  readonly x: number;
  readonly z: number;
  readonly yawRad?: number;
  readonly polesStowed?: boolean;
  readonly initialDoorsOpen?: boolean;
}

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
  private readonly wearSystem: WearSystem;
  private readonly snapshots: DoubleSnapshotBuffer;

  private tick = 0;
  private simTimeSec = 0;
  private currentPassengerMassKg: number;
  private prevForwardSpeedMps = 0;
  private prevLongitudinalAccelMps2 = 0;
  private lastDerailReason: SwitchTraversalReason | null = null;
  private lastDerailAtS: number | null = null;
  private rainIntensity = 0;
  private freeRoamMode = false;
  /**
   * Автономный ход (Синара, архитектура): штанги принудительно убраны
   * (findTrailingContact игнорируется), тяга берётся из виртуального
   * аккумулятора `autonomousBatteryPct` (%). Включается только при
   * `hasAutonomousMode: true` в конфиге троллейбуса — кнопка в HUD скрыта.
   */
  private autonomousMode = false;
  private autonomousBatteryPct = 100;
  /** Переиспользуемый объект состояния — getAutonomousState без аллокаций. */
  private readonly autonomousState = { active: false, batteryPct: 100 };
  private stopRequested = false;
  private stopRequestIgnored = false;
  private stopRequestEvaluatedStopId: string | null = null;

  public constructor(
    vehicleCfg: TrolleybusConfig,
    simSettings: SimSettingsConfig,
    catenaryCfg?: CatenaryConfig,
    passengerMassKg = 0,
    stopsCfg?: StopsConfig,
    routeCfg?: RouteConfig,
    initialPose?: InitialVehiclePose
  ) {
    this.fixedDtSec = 1 / simSettings.fixedHz;
    this.hasStopsSubsystem = stopsCfg !== undefined;
    this.stopsDoors = new StopsAndDoorsSubsystem(
      vehicleCfg,
      simSettings.scoring.stopPrecisionMeters,
      stopsCfg,
      this.hasStopsSubsystem ? 4 : 0
    );
    if (initialPose?.initialDoorsOpen) {
      this.stopsDoors.setAllDoorsOpen(true);
    }
    this.comfortMonitor = new ComfortMonitor(simSettings.comfort, simSettings.scoring);
    this.poleDewirePenalty = simSettings.scoring.poleDewirePenalty;
    this.routeTracker = new RouteTracker(vehicleCfg, routeCfg, stopsCfg);
    this.wearSystem = new WearSystem();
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

    this.physics = new RapierVehicleAdapter(
      vehicleCfg,
      simSettings,
      this.currentPassengerMassKg,
      initialPose
    );
    this.drivetrain = new DrivetrainSubsystem(vehicleCfg.drivetrain, drivenRadiusM);
    this.brakes = new BrakesSubsystem(vehicleCfg.brakes);
    this.steering = new SteeringSubsystem(vehicleCfg.steering, vehicleCfg.drivetrain.maxSpeedKmh);

    this.hasCatenaryPhysics = catenaryCfg !== undefined;
    this.wireModel = catenaryCfg ? new StraightWireModel(catenaryCfg) : null;

    // ШАГ 7: при наличии КС обе штанги (левая X < 0 и правая X > 0) активны на проводах независимо,
    // кроме режима старта со сложенными штангами (депо / чек-лист).
    const initialPoleState =
      this.hasCatenaryPhysics && !initialPose?.polesStowed ? 'on_wire' : 'stowed';
    this.leftPole = new PoleSimulation(
      'left',
      vehicleCfg.poles,
      simSettings.poleReverseRule,
      initialPoleState
    );
    this.rightPole = new PoleSimulation(
      'right',
      vehicleCfg.poles,
      simSettings.poleReverseRule,
      initialPoleState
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

  /** Разряд виртуального аккумулятора при автономном ходе, %/с при полном газе. */
  private static readonly AUTONOMOUS_DRAIN_PER_SEC_PCT = 0.4;

  /**
   * Включает/выключает режим автономного хода: при включении штанги
   * опускаются (lower), reattach игнорируется, тяга — из аккумулятора.
   */
  public setAutonomousMode(enabled: boolean): void {
    if (this.autonomousMode === enabled) return;
    this.autonomousMode = enabled;
    console.log(
      `[autonomous] mode → ${enabled ? 'ON' : 'OFF'} | battery=${this.autonomousBatteryPct.toFixed(0)}%`
    );
  }

  /** Состояние автономного хода для HUD (шкала заряда). Объект переиспользуется. */
  public getAutonomousState(): { active: boolean; batteryPct: number } {
    this.autonomousState.active = this.autonomousMode;
    this.autonomousState.batteryPct = this.autonomousBatteryPct;
    return this.autonomousState;
  }

  public setTractionPower(hasPower: boolean): void {
    this.drivetrain.setTractionPower(hasPower);
  }

  /** Есть ли физическая модель проводов (диагностика ?map=new). */
  public hasWireModel(): boolean {
    return this.wireModel !== null;
  }

  public getSnapshots(): SnapshotPair {
    return this.snapshots.getSnapshots();
  }

  public getLastDerailReason(): SwitchTraversalReason | null {
    return this.lastDerailReason;
  }

  public getLastDerailAtS(): number | null {
    return this.lastDerailAtS;
  }

  public getWearSystem(): WearSystem {
    return this.wearSystem;
  }

  public setRainIntensity(rain01: number): void {
    this.rainIntensity = Math.max(0, Math.min(1, rain01));
  }

  public getRainIntensity(): number {
    return this.rainIntensity;
  }

  public getSurfaceGripMultiplier(): number {
    return this.physics.getSurfaceGripMultiplier();
  }

  public setFreeRoam(enabled: boolean): void {
    this.freeRoamMode = enabled;
    if (enabled) {
      this.stopRequested = false;
      this.stopRequestIgnored = false;
    }
  }

  public setInspectMode(enabled: boolean): void {
    this.setFreeRoam(enabled);
    this.wearSystem.setEnabled(!enabled);
    this.stopsDoors.setPassengerExchangeEnabled(!enabled);
    if (enabled) {
      this.rainIntensity = 0;
    }
  }

  public isFreeRoam(): boolean {
    return this.freeRoamMode;
  }

  public isStopRequested(): boolean {
    return this.stopRequested;
  }

  public triggerStopRequest(): void {
    if (!this.freeRoamMode) {
      this.stopRequested = true;
    }
  }

  public consumeStopRequestIgnored(): boolean {
    const val = this.stopRequestIgnored;
    this.stopRequestIgnored = false;
    return val;
  }

  /**
   * Применяет физический эффект схода токоприёмников на стрелке WireGraph:
   * - переводит обе штанги в contactState = 'dewired' (идемпотентно);
   * - обнуляет тягу (throttle игнорируется до повторной постановки штанг);
   * - фиксирует lastDerailReason и lastDerailAtS (для HUD и кулдауна);
   * - не изменяет скорость и позицию ТС (сохраняется инерция движения накатом).
   */
  public applyPantographDerail(event: PantographDerailEvent): void {
    // Все switch-события через applyPantographDerail маппятся в 'wrong_switch_direction'
    // (включая 'no_edge', чтобы отличать в HUD от физического обрыва 'wire_gap' и линейного 'excessive_lateral_angle').
    const poleReason: PoleDewireReason = 'wrong_switch_direction';
    const curr = this.snapshots.getCurrMutable();

    this.leftPole.forceDewire(poleReason, curr.poles[0]);
    this.rightPole.forceDewire(poleReason, curr.poles[1]);

    this.drivetrain.setTractionPower(false);
    curr.vehicle.hasTractionPower = false;
    curr.vehicle.motorTorqueNm = 0;
    curr.vehicle.regenBrakeTorqueNm = 0;

    this.lastDerailReason = event.reason;
    this.lastDerailAtS = event.simTimeSec;
    curr.lastDerailReason = event.reason;
    curr.lastDerailAtS = event.simTimeSec;

    this.wearSystem.step({
      dtSec: 0,
      forwardSpeedMps: 0,
      brakePedal: 0,
      longitudinalAccelMps2: 0,
      hasTractionPower: false,
      poleDewiredCountDelta: 1,
      joltCountDelta: 0
    });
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

    const wearMods = this.wearSystem.getModifiers();
    const wetGrip = computeWetRoadGrip(
      this.rainIntensity,
      this.prevForwardSpeedMps,
      command.steerNorm
    );
    this.physics.setSurfaceGripMultiplier(wetGrip.gripMultiplier, wetGrip.rearSkidScale);
    this.drivetrain.setMaxSpeedMultiplier(wearMods.maxSpeedScale);
    this.brakes.setEfficiencyMultiplier(
      wearMods.brakeEfficiencyScale * wetGrip.brakeEfficiencyScale
    );
    this.steering.setSpeedMultiplier(wearMods.steeringSpeedMultiplier);
    this.leftPole.setLateralToleranceMultiplier(wearMods.poleLateralToleranceMultiplier);
    this.rightPole.setLateralToleranceMultiplier(wearMods.poleLateralToleranceMultiplier);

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
    const bearingDragForceN =
      Math.abs(this.prevForwardSpeedMps) > 0.08 ? wearMods.rollingResistanceForceN : 0;
    const totalBrakeForceN =
      pneumaticBrakeForceN + driveOut.regenBrakeForceN + bearingDragForceN;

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

    // Виртуальный аккумулятор автономного хода: разряд при педали газа.
    if (this.autonomousMode && command.throttle > 0) {
      this.autonomousBatteryPct = Math.max(
        0,
        this.autonomousBatteryPct -
          command.throttle * SimulationCore.AUTONOMOUS_DRAIN_PER_SEC_PCT * dt
      );
    }

    if (this.hasCatenaryPhysics && this.wireModel) {
      if (command.reattachPoles) {
        console.log(
          `[poles] command.reattachPoles=true | leftOnWire=${this.leftPole.isOnWire()} rightOnWire=${this.rightPole.isOnWire()}`
        );
      }
      const isDrawingCurrent =
        this.leftPole.isOnWire() && this.rightPole.isOnWire() && command.throttle > 0;
      this.wireModel.updateSwitchApproaches(curr.vehicle.position, isDrawingCurrent);

      // Автономный ход: штанги принудительно в 'stowed' (наш lowerRequested
      // возвращает их вниз), reattach блокируется — findTrailingContact
      // в этом режиме не вызывается.
      const poleReattach = command.reattachPoles && !this.autonomousMode;
      const poleLower = command.lowerPoles || this.autonomousMode;
      const leftRes = this.leftPole.step(
        dt,
        curr.vehicle.position,
        curr.vehicle.rotation,
        newForwardSpeed,
        curr.vehicle.linearVelocity.y,
        this.wireModel,
        poleReattach,
        poleLower,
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
        poleReattach,
        poleLower,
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

      // Обновляем мировую позицию токоприёмника из реальной физики башмаков только при наличии контакта ('on_wire'), без аллокаций.
      const leftOnWire = curr.poles[0].contactState === 'on_wire';
      const rightOnWire = curr.poles[1].contactState === 'on_wire';
      if (leftOnWire && rightOnWire) {
        curr.vehicle._pantographBuf.x =
          (curr.poles[0].shoeWorld.x + curr.poles[1].shoeWorld.x) * 0.5;
        curr.vehicle._pantographBuf.y =
          (curr.poles[0].shoeWorld.y + curr.poles[1].shoeWorld.y) * 0.5;
        curr.vehicle._pantographBuf.z =
          (curr.poles[0].shoeWorld.z + curr.poles[1].shoeWorld.z) * 0.5;
        curr.vehicle.pantographWorldPos = curr.vehicle._pantographBuf;
      } else if (leftOnWire) {
        curr.vehicle._pantographBuf.x = curr.poles[0].shoeWorld.x;
        curr.vehicle._pantographBuf.y = curr.poles[0].shoeWorld.y;
        curr.vehicle._pantographBuf.z = curr.poles[0].shoeWorld.z;
        curr.vehicle.pantographWorldPos = curr.vehicle._pantographBuf;
      } else if (rightOnWire) {
        curr.vehicle._pantographBuf.x = curr.poles[1].shoeWorld.x;
        curr.vehicle._pantographBuf.y = curr.poles[1].shoeWorld.y;
        curr.vehicle._pantographBuf.z = curr.poles[1].shoeWorld.z;
        curr.vehicle.pantographWorldPos = curr.vehicle._pantographBuf;
      } else if (
        curr.poles[0].contactState === 'stowed' &&
        curr.poles[1].contactState === 'stowed'
      ) {
        curr.vehicle.pantographWorldPos = undefined;
      }
    } else {
      curr.poles[0].contactState = this.leftPole.getState();
      curr.poles[1].contactState = this.rightPole.getState();
      if (
        curr.poles[0].contactState === 'stowed' &&
        curr.poles[1].contactState === 'stowed'
      ) {
        curr.vehicle.pantographWorldPos = undefined;
      }
    }

    curr.lastDerailReason = this.lastDerailReason;
    curr.lastDerailAtS = this.lastDerailAtS;
    curr.vehicle.longitudinalAccelMps2 = longitudinalAccel;
    curr.vehicle.longitudinalJerkMps3 = longitudinalJerk;
    curr.vehicle.lateralAccelMps2 = lateralAccel;
    curr.vehicle.steerAngleRad = steerAngleRad;
    curr.vehicle.reverseGear = command.reverseGear;
    curr.vehicle.handbrakeActive = brakeOut.handbrakeActive;
    // Автономный ход: тяга определяется зарядом виртуального аккумулятора,
    // а не контактом штанг с КС (штанги в этом режиме убраны).
    if (this.autonomousMode) {
      this.drivetrain.setTractionPower(this.autonomousBatteryPct > 0);
    }
    curr.vehicle.hasTractionPower = this.drivetrain.getTractionPower();
    curr.vehicle.motorTorqueNm = driveOut.motorTorqueNm;
    curr.vehicle.regenBrakeTorqueNm = driveOut.regenBrakeTorqueNm;
    curr.vehicle.pneumaticBrakePressureBar = brakeOut.pneumaticPressureBar;
    curr.vehicle.brakePedal = command.brake;

    this.routeTracker.step(
      dt,
      this.simTimeSec,
      curr.vehicle.position,
      curr.vehicle.rotation,
      this.stopsDoors,
      curr.events,
      curr.route
    );

    // Фаза 20.2: Требование остановки
    if (this.freeRoamMode) {
      this.stopRequested = false;
    } else {
      const nextStopId = curr.route.nextStopId;
      if (
        nextStopId &&
        nextStopId !== this.stopRequestEvaluatedStopId &&
        curr.stopState.passengersOnBoard > 0 &&
        curr.route.distanceToNextStopM > 15 &&
        curr.route.distanceToNextStopM < 130
      ) {
        this.stopRequestEvaluatedStopId = nextStopId;
        if (Math.random() < 0.7) {
          this.stopRequested = true;
        }
      }
      if (
        this.stopRequested &&
        curr.stopState.inStopZone &&
        curr.doors.some((d) => d.openRatio > 0.45)
      ) {
        this.stopRequested = false;
      }
      for (let i = 0; i < curr.events.length; i++) {
        if (curr.events[i]!.type === 'stop_missed' && this.stopRequested) {
          this.stopRequested = false;
          this.stopRequestIgnored = true;
          curr.stopState.ratingScore = this.stopsDoors.applyPenalty(10);
        }
      }
    }

    let dewiredDelta = 0;
    let joltDelta = 0;
    for (let i = 0; i < curr.events.length; i++) {
      const ev = curr.events[i]!;
      if (ev.type === 'pole_dewired') dewiredDelta += 1;
      else if (ev.type === 'passenger_jolt') joltDelta += 1;
    }
    this.wearSystem.step({
      dtSec: dt,
      forwardSpeedMps: curr.vehicle.forwardSpeedMps,
      brakePedal: command.brake,
      longitudinalAccelMps2: longitudinalAccel,
      hasTractionPower: curr.vehicle.hasTractionPower,
      poleDewiredCountDelta: dewiredDelta,
      joltCountDelta: joltDelta
    });

    return this.snapshots.getSnapshots();
  }

  public resetPose(pose: InitialVehiclePose): void {
    this.physics.resetPose(pose);
    this.brakes.reset();
    this.drivetrain.setDoorInterlock(false);
    this.prevForwardSpeedMps = 0;
    this.prevLongitudinalAccelMps2 = 0;
    this.lastDerailReason = null;
    this.lastDerailAtS = null;

    this.stopsDoors.setAllDoorsOpen(Boolean(pose.initialDoorsOpen));

    // Автономный ход: штанги всегда стартуют убранными (без контакта с КС).
    const nextPoleState =
      this.hasCatenaryPhysics && !pose.polesStowed && !this.autonomousMode
        ? 'on_wire'
        : 'stowed';
    this.leftPole.resetState(nextPoleState);
    this.rightPole.resetState(nextPoleState);

    const buf = this.snapshots.getCurrForInit();
    this.physics.readState(buf.vehicle, buf.wheels);
    buf.vehicle.handbrakeActive = false;
    buf.vehicle.brakePedal = 0;
    buf.vehicle.motorTorqueNm = 0;
    buf.vehicle.regenBrakeTorqueNm = 0;

    if (this.hasCatenaryPhysics && this.wireModel) {
      this.wireModel.updateSwitchApproaches(buf.vehicle.position, false);
      this.leftPole.step(
        this.fixedDtSec,
        buf.vehicle.position,
        buf.vehicle.rotation,
        0,
        0,
        this.wireModel,
        false,
        this.autonomousMode,
        buf.poles[0],
        false
      );
      this.rightPole.step(
        this.fixedDtSec,
        buf.vehicle.position,
        buf.vehicle.rotation,
        0,
        0,
        this.wireModel,
        false,
        this.autonomousMode,
        buf.poles[1],
        false
      );
      this.wireModel.copySwitchSnapshotsInto(buf.switches);
      const hasPower = this.autonomousMode
        ? this.autonomousBatteryPct > 0
        : this.leftPole.isOnWire() && this.rightPole.isOnWire();
      this.drivetrain.setTractionPower(hasPower);
      buf.vehicle.hasTractionPower = hasPower;
    } else {
      const autoPower = this.autonomousMode && this.autonomousBatteryPct > 0;
      this.drivetrain.setTractionPower(autoPower);
      buf.vehicle.hasTractionPower = autoPower;
    }

    this.stopsDoors.step(
      this.fixedDtSec,
      this.simTimeSec,
      buf.vehicle.position,
      buf.vehicle.rotation,
      0,
      false,
      0,
      'none',
      buf.doors,
      buf.stopState,
      buf.events
    );
    buf.events.length = 0;
    this.snapshots.syncPrevToCurr();
  }

  public dispose(): void {
    this.physics.dispose();
  }
}
