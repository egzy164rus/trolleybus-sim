import type { CatenaryConfig, TrolleybusConfig } from '@config/index';
import type {
  DoorSnapshot,
  PoleSnapshot,
  RouteGrade,
  RouteStatus,
  SimEvent,
  SimSnapshot,
  StopAccuracyResult,
  SwitchPreviewDirection,
  SwitchTraversalReason,
  SwitchTraversalResult,
  WheelSnapshot
} from '@shared/index';

export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface MutableQuat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface MutablePoleSnapshot {
  side: 'left' | 'right';
  contactState: PoleSnapshot['contactState'];
  lastDewireReason: PoleSnapshot['lastDewireReason'];
  baseWorld: MutableVec3;
  shoeWorld: MutableVec3;
  shoeLocal: MutableVec3;
  yawOffsetRad: number;
  pitchRad: number;
  contactForceN: number;
  lateralDeviationM: number;
  wireId: string | null;
}

export interface MutableWheelSnapshot {
  id: string;
  side: 'left' | 'right';
  axle: 'front' | 'rear';
  worldPosition: MutableVec3;
  steerAngleRad: number;
  spinAngleRad: number;
  suspensionCompressionM: number;
  isGrounded: boolean;
}

export interface MutableDoorSnapshot {
  id: string;
  openRatio: number;
  isBlocked: boolean;
}

export interface MutableSwitchSnapshot {
  id: string;
  inApproachZone: boolean;
  previewDirection: SwitchPreviewDirection;
  selectedBranch: 'main' | 'branch';
  status: 'approaching' | 'ok' | 'fail';
}

export interface MutableStopPassengerSnapshot {
  activeStopId: string | null;
  activeStopName: string | null;
  inStopZone: boolean;
  waitingPassengers: number;
  passengersOnBoard: number;
  maxPassengers: number;
  passengerMassKg: number;
  bumperErrorM: number;
  lastStopResult: StopAccuracyResult;
  ratingScore: number;
  doorInterlockActive: boolean;
  doorBlockReason: string | null;
}

export interface MutableComfortSnapshot {
  joltCount: number;
  hardBrakeCount: number;
  hardTurnCount: number;
  comfortPenaltyTotal: number;
  comfortIndex: number;
  lastAlertMessage: string | null;
}

export interface MutableRouteSnapshot {
  routeId: string;
  routeName: string;
  status: RouteStatus;
  elapsedTimeSec: number;
  currentStopIndex: number;
  totalStops: number;
  nextStopId: string | null;
  nextStopName: string | null;
  nextStopScheduledTimeSec: number;
  scheduleDeltaSec: number;
  distanceToNextStopM: number;
  dewireCount: number;
  joltCount: number;
  switchesOk: number;
  switchesTotal: number;
  stopsPerfect: number;
  stopsMissed: number;
  totalPassengersServed: number;
  finalGrade: RouteGrade;
}

export interface MutableVehicleStateSnapshot {
  position: MutableVec3;
  rotation: MutableQuat;
  linearVelocity: MutableVec3;
  angularVelocity: MutableVec3;
  forwardSpeedMps: number;
  lateralAccelMps2: number;
  longitudinalAccelMps2: number;
  longitudinalJerkMps3: number;
  steerAngleRad: number;
  reverseGear: boolean;
  handbrakeActive: boolean;
  hasTractionPower: boolean;
  motorTorqueNm: number;
  regenBrakeTorqueNm: number;
  pneumaticBrakePressureBar: number;
  brakePedal: number;
  yawRad: number;
  pitchRad: number;
  rollRad: number;
  pantographWorldPos?: MutableVec3 | undefined;
  readonly _pantographBuf: MutableVec3;
}

export interface MutableSimSnapshot {
  tick: number;
  simTimeSec: number;
  vehicle: MutableVehicleStateSnapshot;
  poles: [MutablePoleSnapshot, MutablePoleSnapshot];
  wheels: MutableWheelSnapshot[];
  doors: MutableDoorSnapshot[];
  switches: MutableSwitchSnapshot[];
  stopState: MutableStopPassengerSnapshot;
  comfort: MutableComfortSnapshot;
  route: MutableRouteSnapshot;
  events: SimEvent[];
  switchTraversal: SwitchTraversalResult | null;
  lastDerailReason: SwitchTraversalReason | null;
  lastDerailAtS: number | null;
}

export interface SnapshotPair {
  readonly prev: SimSnapshot;
  readonly curr: SimSnapshot;
}

function createEmptyPole(side: 'left' | 'right'): MutablePoleSnapshot {
  return {
    side,
    contactState: 'stowed',
    lastDewireReason: 'none',
    baseWorld: { x: 0, y: 0, z: 0 },
    shoeWorld: { x: 0, y: 0, z: 0 },
    shoeLocal: { x: 0, y: 0, z: 0 },
    yawOffsetRad: 0,
    pitchRad: 0,
    contactForceN: 0,
    lateralDeviationM: 0,
    wireId: null
  };
}

function createEmptySnapshot(
  cfg: TrolleybusConfig,
  catenaryCfg?: CatenaryConfig
): MutableSimSnapshot {
  const wheels: MutableWheelSnapshot[] = cfg.wheels.map((w) => ({
    id: w.id,
    side: w.side,
    axle: w.axle,
    worldPosition: { x: w.position.x, y: w.position.y, z: w.position.z },
    steerAngleRad: 0,
    spinAngleRad: 0,
    suspensionCompressionM: 0,
    isGrounded: false
  }));

  const doors: MutableDoorSnapshot[] = cfg.cabin.doors.map((d) => ({
    id: d.id,
    openRatio: 0,
    isBlocked: false
  }));

  const switches: MutableSwitchSnapshot[] = (catenaryCfg?.switches ?? []).map((sw) => ({
    id: sw.id,
    inApproachZone: false,
    previewDirection: 'neutral',
    selectedBranch: 'main',
    status: 'approaching'
  }));

  return {
    tick: 0,
    simTimeSec: 0,
    vehicle: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      linearVelocity: { x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      forwardSpeedMps: 0,
      lateralAccelMps2: 0,
      longitudinalAccelMps2: 0,
      longitudinalJerkMps3: 0,
      steerAngleRad: 0,
      reverseGear: false,
      handbrakeActive: false,
      hasTractionPower: true,
      motorTorqueNm: 0,
      regenBrakeTorqueNm: 0,
      pneumaticBrakePressureBar: 0,
      brakePedal: 0,
      yawRad: 0,
      pitchRad: 0,
      rollRad: 0,
      pantographWorldPos: undefined,
      _pantographBuf: { x: 0, y: 0, z: 0 }
    },
    poles: [createEmptyPole('left'), createEmptyPole('right')],
    wheels,
    doors,
    switches,
    stopState: {
      activeStopId: null,
      activeStopName: null,
      inStopZone: false,
      waitingPassengers: 0,
      passengersOnBoard: 0,
      maxPassengers: 50,
      passengerMassKg: 0,
      bumperErrorM: 0,
      lastStopResult: 'none',
      ratingScore: 100,
      doorInterlockActive: false,
      doorBlockReason: null
    },
    comfort: {
      joltCount: 0,
      hardBrakeCount: 0,
      hardTurnCount: 0,
      comfortPenaltyTotal: 0,
      comfortIndex: 100,
      lastAlertMessage: null
    },
    route: {
      routeId: 'free-drive',
      routeName: 'Свободная обкатка',
      status: 'active',
      elapsedTimeSec: 0,
      currentStopIndex: 0,
      totalStops: 0,
      nextStopId: null,
      nextStopName: null,
      nextStopScheduledTimeSec: 0,
      scheduleDeltaSec: 0,
      distanceToNextStopM: 0,
      dewireCount: 0,
      joltCount: 0,
      switchesOk: 0,
      switchesTotal: 0,
      stopsPerfect: 0,
      stopsMissed: 0,
      totalPassengersServed: 0,
      finalGrade: 'A'
    },
    events: [],
    switchTraversal: null,
    lastDerailReason: null,
    lastDerailAtS: null
  };
}

function copyVec3(dst: MutableVec3, src: MutableVec3): void {
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
}

function copySnapshotInto(dst: MutableSimSnapshot, src: MutableSimSnapshot): void {
  dst.tick = src.tick;
  dst.simTimeSec = src.simTimeSec;

  const dv = dst.vehicle;
  const sv = src.vehicle;
  copyVec3(dv.position, sv.position);
  dv.rotation.x = sv.rotation.x;
  dv.rotation.y = sv.rotation.y;
  dv.rotation.z = sv.rotation.z;
  dv.rotation.w = sv.rotation.w;
  copyVec3(dv.linearVelocity, sv.linearVelocity);
  copyVec3(dv.angularVelocity, sv.angularVelocity);
  dv.forwardSpeedMps = sv.forwardSpeedMps;
  dv.lateralAccelMps2 = sv.lateralAccelMps2;
  dv.longitudinalAccelMps2 = sv.longitudinalAccelMps2;
  dv.longitudinalJerkMps3 = sv.longitudinalJerkMps3;
  dv.steerAngleRad = sv.steerAngleRad;
  dv.reverseGear = sv.reverseGear;
  dv.handbrakeActive = sv.handbrakeActive;
  dv.hasTractionPower = sv.hasTractionPower;
  dv.motorTorqueNm = sv.motorTorqueNm;
  dv.regenBrakeTorqueNm = sv.regenBrakeTorqueNm;
  dv.pneumaticBrakePressureBar = sv.pneumaticBrakePressureBar;
  dv.brakePedal = sv.brakePedal;
  dv.yawRad = sv.yawRad;
  dv.pitchRad = sv.pitchRad;
  dv.rollRad = sv.rollRad;
  if (sv.pantographWorldPos) {
    copyVec3(dv._pantographBuf, sv.pantographWorldPos);
    dv.pantographWorldPos = dv._pantographBuf;
  } else {
    dv.pantographWorldPos = undefined;
  }

  for (let i = 0; i < 2; i++) {
    const dp = dst.poles[i]!;
    const sp = src.poles[i]!;
    dp.side = sp.side;
    dp.contactState = sp.contactState;
    dp.lastDewireReason = sp.lastDewireReason;
    copyVec3(dp.baseWorld, sp.baseWorld);
    copyVec3(dp.shoeWorld, sp.shoeWorld);
    copyVec3(dp.shoeLocal, sp.shoeLocal);
    dp.yawOffsetRad = sp.yawOffsetRad;
    dp.pitchRad = sp.pitchRad;
    dp.contactForceN = sp.contactForceN;
    dp.lateralDeviationM = sp.lateralDeviationM;
    dp.wireId = sp.wireId;
  }

  for (let i = 0; i < src.wheels.length; i++) {
    const dw = dst.wheels[i]!;
    const sw = src.wheels[i]!;
    dw.id = sw.id;
    dw.side = sw.side;
    dw.axle = sw.axle;
    copyVec3(dw.worldPosition, sw.worldPosition);
    dw.steerAngleRad = sw.steerAngleRad;
    dw.spinAngleRad = sw.spinAngleRad;
    dw.suspensionCompressionM = sw.suspensionCompressionM;
    dw.isGrounded = sw.isGrounded;
  }

  for (let i = 0; i < src.doors.length; i++) {
    const dd = dst.doors[i]!;
    const sd = src.doors[i]!;
    dd.id = sd.id;
    dd.openRatio = sd.openRatio;
    dd.isBlocked = sd.isBlocked;
  }

  for (let i = 0; i < src.switches.length; i++) {
    const dsw = dst.switches[i]!;
    const ssw = src.switches[i]!;
    dsw.id = ssw.id;
    dsw.inApproachZone = ssw.inApproachZone;
    dsw.previewDirection = ssw.previewDirection;
    dsw.selectedBranch = ssw.selectedBranch;
    dsw.status = ssw.status;
  }

  const ds = dst.stopState;
  const ss = src.stopState;
  ds.activeStopId = ss.activeStopId;
  ds.activeStopName = ss.activeStopName;
  ds.inStopZone = ss.inStopZone;
  ds.waitingPassengers = ss.waitingPassengers;
  ds.passengersOnBoard = ss.passengersOnBoard;
  ds.maxPassengers = ss.maxPassengers;
  ds.passengerMassKg = ss.passengerMassKg;
  ds.bumperErrorM = ss.bumperErrorM;
  ds.lastStopResult = ss.lastStopResult;
  ds.ratingScore = ss.ratingScore;
  ds.doorInterlockActive = ss.doorInterlockActive;
  ds.doorBlockReason = ss.doorBlockReason;

  const dc = dst.comfort;
  const sc = src.comfort;
  dc.joltCount = sc.joltCount;
  dc.hardBrakeCount = sc.hardBrakeCount;
  dc.hardTurnCount = sc.hardTurnCount;
  dc.comfortPenaltyTotal = sc.comfortPenaltyTotal;
  dc.comfortIndex = sc.comfortIndex;
  dc.lastAlertMessage = sc.lastAlertMessage;

  const dr = dst.route;
  const sr = src.route;
  dr.routeId = sr.routeId;
  dr.routeName = sr.routeName;
  dr.status = sr.status;
  dr.elapsedTimeSec = sr.elapsedTimeSec;
  dr.currentStopIndex = sr.currentStopIndex;
  dr.totalStops = sr.totalStops;
  dr.nextStopId = sr.nextStopId;
  dr.nextStopName = sr.nextStopName;
  dr.nextStopScheduledTimeSec = sr.nextStopScheduledTimeSec;
  dr.scheduleDeltaSec = sr.scheduleDeltaSec;
  dr.distanceToNextStopM = sr.distanceToNextStopM;
  dr.dewireCount = sr.dewireCount;
  dr.joltCount = sr.joltCount;
  dr.switchesOk = sr.switchesOk;
  dr.switchesTotal = sr.switchesTotal;
  dr.stopsPerfect = sr.stopsPerfect;
  dr.stopsMissed = sr.stopsMissed;
  dr.totalPassengersServed = sr.totalPassengersServed;
  dr.finalGrade = sr.finalGrade;

  dst.events.length = 0;
  for (let i = 0; i < src.events.length; i++) {
    dst.events.push(src.events[i]!);
  }
  dst.switchTraversal = src.switchTraversal;
  dst.lastDerailReason = src.lastDerailReason;
  dst.lastDerailAtS = src.lastDerailAtS;
}

/**
 * Преаллоцированный двойной буфер (prev, curr) для передачи состояния в render без аллокаций на тик.
 * alpha вычисляется снаружи в app/game-loop.ts; этот буфер отдаёт только { prev, curr }.
 */
export class DoubleSnapshotBuffer {
  private readonly prevBuf: MutableSimSnapshot;
  private readonly currBuf: MutableSimSnapshot;
  private readonly pair: SnapshotPair;

  public constructor(vehicleCfg: TrolleybusConfig, catenaryCfg?: CatenaryConfig) {
    this.prevBuf = createEmptySnapshot(vehicleCfg, catenaryCfg);
    this.currBuf = createEmptySnapshot(vehicleCfg, catenaryCfg);
    this.pair = {
      prev: this.prevBuf as unknown as SimSnapshot,
      curr: this.currBuf as unknown as SimSnapshot
    };
  }

  /** Вызывается в начале тика: сохраняет curr -> prev и возвращает curr для записи нового состояния. */
  public beginStep(): MutableSimSnapshot {
    copySnapshotInto(this.prevBuf, this.currBuf);
    this.currBuf.events.length = 0;
    return this.currBuf;
  }

  /** Инициализация обоих буферов начальным состоянием (tick = 0). */
  public getCurrForInit(): MutableSimSnapshot {
    return this.currBuf;
  }

  public getCurrMutable(): MutableSimSnapshot {
    return this.currBuf;
  }

  public syncPrevToCurr(): void {
    copySnapshotInto(this.prevBuf, this.currBuf);
  }

  public getSnapshots(): SnapshotPair {
    return this.pair;
  }
}

export type { DoorSnapshot, WheelSnapshot };
