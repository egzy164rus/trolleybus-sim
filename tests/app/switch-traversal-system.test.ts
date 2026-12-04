import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  extractPantographWorldPos,
  FixedSimClock,
  findNextSwitch,
  type SimClock,
  SwitchTraversalSystem
} from '@app/switch-traversal-system';
import {
  type SwitchTraversalConfig,
  type WireGraph,
  validateSimSettingsConfig,
  validateWireGraphConfig
} from '@config/index';
import type { EvaluateSwitchTraversalFn, SimSnapshot } from '@core/index';
import { describe, expect, it, vi } from 'vitest';

const root = resolve(__dirname, '../..');
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const demoGraph: WireGraph = validateWireGraphConfig(
  JSON.parse(readFileSync(join(root, 'configs/wire-graphs/demo-left-switch.json'), 'utf8'))
);
const traversalConfig: SwitchTraversalConfig = simSettings.switchTraversal!;

function makeSnapshot(overrides?: {
  z?: number;
  x?: number;
  speedMps?: number;
  pantographX?: number;
  stowed?: boolean;
  contactState?: 'on_wire' | 'dewired' | 'stowed' | 'reattaching';
}): SimSnapshot {
  const x = overrides?.x ?? 0;
  const z = overrides?.z ?? -65;
  const speedMps = overrides?.speedMps ?? 5.0;
  const stowed = overrides?.stowed ?? false;
  const contactState = overrides?.contactState ?? (stowed ? 'stowed' : 'on_wire');

  return {
    tick: 1,
    simTimeSec: 1.0,
    vehicle: {
      position: { x, y: 0, z },
      rotation: { x: 0, y: 0, z: 0, w: 1 }, // вперёд = -Z
      linearVelocity: { x: 0, y: 0, z: -speedMps },
      angularVelocity: { x: 0, y: 0, z: 0 },
      forwardSpeedMps: speedMps,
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
      yawRad: 0,
      pitchRad: 0,
      rollRad: 0,
      ...(stowed
        ? {}
        : {
            pantographWorldPos: {
              x: overrides?.pantographX ?? x,
              y: 5.7,
              z: z - 2
            }
          })
    },
    poles: [
      {
        side: 'left',
        contactState,
        lastDewireReason: contactState === 'dewired' ? 'excessive_lateral_angle' : 'none',
        baseWorld: { x: x - 0.3, y: 3.1, z },
        shoeWorld: { x: (overrides?.pantographX ?? x) - 0.35, y: 5.7, z: z - 2 },
        shoeLocal: { x: -0.35, y: 2.6, z: -2 },
        yawOffsetRad: 0,
        pitchRad: 0.4,
        contactForceN: 80,
        lateralDeviationM: 0,
        wireId: 'straight_north'
      },
      {
        side: 'right',
        contactState,
        lastDewireReason: contactState === 'dewired' ? 'excessive_lateral_angle' : 'none',
        baseWorld: { x: x + 0.3, y: 3.1, z },
        shoeWorld: { x: (overrides?.pantographX ?? x) + 0.35, y: 5.7, z: z - 2 },
        shoeLocal: { x: 0.35, y: 2.6, z: -2 },
        yawOffsetRad: 0,
        pitchRad: 0.4,
        contactForceN: 80,
        lateralDeviationM: 0,
        wireId: 'straight_north'
      }
    ],
    wheels: [],
    doors: [],
    switches: [],
    stopState: {
      activeStopId: null,
      activeStopName: null,
      inStopZone: false,
      waitingPassengers: 0,
      passengersOnBoard: 0,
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
      routeName: 'test',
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
    events: []
  };
}

describe('app/switch-traversal-system (tick integration without Three.js/HUD/audio)', () => {
  it('1. findNextSwitch returns nearest forward switch within maxLookaheadM, ignores behind and beyond lookahead', () => {
    const multiSwitchGraph: WireGraph = {
      ...demoGraph,
      nodes: [
        ...demoGraph.nodes,
        {
          id: 'n_sw_behind',
          type: 'switch',
          position: { x: 0, y: 5.7, z: -20 },
          suspensionHeightM: 5.7,
          feedZoneId: 'feed_zone_north_1',
          switchConfig: demoGraph.nodes[2]!.switchConfig!
        },
        {
          id: 'n_sw_far',
          type: 'switch',
          position: { x: 0, y: 5.7, z: -150 },
          suspensionHeightM: 5.7,
          feedZoneId: 'feed_zone_north_1',
          switchConfig: demoGraph.nodes[2]!.switchConfig!
        }
      ]
    };

    // ТС на z = -60, смотрит на север (-Z):
    // n_sw_behind (z=-20) -> -40 м (позади, игнорируется)
    // n_sw_left_01 (z=-80) -> +20 м (ближайшая впереди <= 30 м)
    // n_sw_far (z=-150) -> +90 м (дальше maxLookaheadM = 30 м)
    const match = findNextSwitch(
      multiSwitchGraph,
      { x: 0, y: 0, z: -60 },
      { x: 0, y: 0, z: -1 },
      30
    );
    expect(match).toEqual({ switchNodeId: 'n_sw_left_01', distanceToSwitchM: 20 });

    // При z = -45 расстояние до n_sw_left_01 равно 35 м > maxLookaheadM = 30 -> null
    const outOfRange = findNextSwitch(
      multiSwitchGraph,
      { x: 0, y: 0, z: -45 },
      { x: 0, y: 0, z: -1 },
      30
    );
    expect(outOfRange).toBeNull();

    // Позади всех стрелок (z = -85) -> null
    const allBehind = findNextSwitch(
      demoGraph,
      { x: 0, y: 0, z: -85 },
      { x: 0, y: 0, z: -1 },
      30
    );
    expect(allBehind).toBeNull();
  });

  it('2. calls evaluate with nowS from SimClock rather than Date.now()', () => {
    let clockTime = 42.25;
    const mockClock: SimClock = {
      get nowS(): number {
        return clockTime;
      }
    };
    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(999_999_999);
    const evaluateFn = vi.fn<EvaluateSwitchTraversalFn>(() => ({
      status: 'ok',
      selectedEdgeId: 'e_main_straight'
    }));

    const system = new SwitchTraversalSystem({
      graph: demoGraph,
      config: traversalConfig,
      clock: mockClock,
      maxLookaheadM: 30,
      evaluateFn
    });

    try {
      const snap = makeSnapshot({ z: -65 });
      system.step(snap);

      expect(evaluateFn).toHaveBeenCalledTimes(1);
      expect(evaluateFn.mock.calls[0]?.[0].nowS).toBe(42.25);
      expect(dateNowSpy).not.toHaveBeenCalled();

      clockTime = 43.5;
      system.step(snap);
      expect(evaluateFn.mock.calls[1]?.[0].nowS).toBe(43.5);
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it('3. does not call evaluate when distanceToSwitchM > maxLookaheadM and sets snapshot.switchTraversal = null', () => {
    const clock = new FixedSimClock();
    const evaluateFn = vi.fn<EvaluateSwitchTraversalFn>(() => ({
      status: 'ok',
      selectedEdgeId: 'e_main_straight'
    }));

    const system = new SwitchTraversalSystem({
      graph: demoGraph,
      config: traversalConfig,
      clock,
      maxLookaheadM: 30,
      evaluateFn
    });

    // Сперва в зоне видимости (20 м <= 30 м)
    const snapNear = makeSnapshot({ z: -60 });
    system.step(snapNear);
    expect(evaluateFn).toHaveBeenCalledTimes(1);
    expect(snapNear.switchTraversal).toEqual({
      status: 'ok',
      selectedEdgeId: 'e_main_straight'
    });

    // Теперь дальше maxLookaheadM (40 м > 30 м)
    const snapFar: SimSnapshot = {
      ...makeSnapshot({ z: -40 }),
      switchTraversal: snapNear.switchTraversal ?? null
    };
    const resFar = system.step(snapFar);

    expect(resFar).toBeNull();
    expect(evaluateFn).toHaveBeenCalledTimes(1);
    expect(snapFar.switchTraversal).toBeNull();
  });

  it('4. saves SwitchTraversalResult into SimSnapshot.switchTraversal and buffers pendingDerailEvents without touching HUD/audio', () => {
    const clock = new FixedSimClock();
    clock.advance(1 / 120);

    const system = new SwitchTraversalSystem({
      graph: demoGraph,
      config: traversalConfig,
      clock,
      maxLookaheadM: 30
    });

    // 4a. В допуске (pantographX = -0.2, вне зоны lockDistanceM = 5 м, z = -70 -> 10 м до стрелки)
    const snapOk = makeSnapshot({ z: -70, pantographX: -0.2 });
    const resOk = system.step(snapOk);
    expect(resOk).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(snapOk.switchTraversal).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(system.getPendingDerailEvents()).toHaveLength(0);

    // 4b-pre. Вне crossingZone (z = -70 -> 10 м до стрелки) даже при pantographX = -0.5 схода нет (регрессия)
    const snapOutsideCrossing = makeSnapshot({ z: -70, pantographX: -0.5 });
    const resOutside = system.step(snapOutsideCrossing);
    expect(resOutside).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(system.getPendingDerailEvents()).toHaveLength(0);

    // 4b. Сход в crossingZone (z = -79.8 -> 0.2 м до стрелки, pantographX = -0.5) -> derail в SimSnapshot и событие в pendingDerailEvents
    const snapDerail = makeSnapshot({ z: -79.8, pantographX: -0.5 });
    const resDerail = system.step(snapDerail);
    expect(resDerail).toEqual({
      status: 'derail',
      selectedEdgeId: 'e_branch_left',
      reason: 'out_of_tolerance'
    });
    expect(snapDerail.switchTraversal).toEqual(resDerail);
    expect(system.getPendingDerailEvents()).toHaveLength(1);
    expect(system.getPendingDerailEvents()[0]).toEqual({
      type: 'pantograph_derail',
      simTimeSec: 1 / 120,
      switchNodeId: 'n_sw_left_01',
      selectedEdgeId: 'e_branch_left',
      reason: 'out_of_tolerance'
    });

    // 4c. Временный fallback при убранных штангах (stowed) не добавляет diagnostics в SwitchTraversalResult
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const snapFallback = makeSnapshot({ z: -70, x: -0.2, stowed: true });
      const resFallback = system.step(snapFallback);
      expect(resFallback).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
      expect(resFallback?.diagnostics).toBeUndefined();
      expect(debugSpy).toHaveBeenCalledTimes(1);
    } finally {
      debugSpy.mockRestore();
    }

    // 4d. Сброс очищает pendingDerailEvents и кулдаун
    system.reset();
    clock.reset();
    expect(system.getPendingDerailEvents()).toHaveLength(0);
    expect(clock.nowS).toBe(0);
  });

  it('5. findNextSwitch filters out switches laterally beyond maxLateralM (e.g. parallel street 10m sideways)', () => {
    // Стрелка n_sw_left_01 на (0, -80); ТС едет по параллельной улице x = 10, z = -65 (15 м впереди, 10 м сбоку > 6 м)
    const match = findNextSwitch(
      demoGraph,
      { x: 10, y: 0, z: -65 },
      { x: 0, y: 0, z: -1 },
      30,
      6
    );
    expect(match).toBeNull();

    const clock = new FixedSimClock();
    const evaluateFn = vi.fn<EvaluateSwitchTraversalFn>(() => ({
      status: 'ok',
      selectedEdgeId: 'e_main_straight'
    }));
    const system = new SwitchTraversalSystem({
      graph: demoGraph,
      config: traversalConfig,
      clock,
      maxLookaheadM: 30,
      maxLateralM: 6,
      evaluateFn
    });

    const snapParallel = makeSnapshot({ x: 10, z: -65 });
    const res = system.step(snapParallel);
    expect(res).toBeNull();
    expect(evaluateFn).not.toHaveBeenCalled();
    expect(snapParallel.switchTraversal).toBeNull();
  });

  it('6. extractPantographWorldPos uses fallback when both poles are dewired (not shoeWorld)', () => {
    const snapDewired = makeSnapshot({
      x: 0.15,
      z: -70,
      pantographX: 9.99, // shoeWorld сдвинут далеко, но контакта нет
      contactState: 'dewired'
    });

    const resolved = extractPantographWorldPos(snapDewired, 5.7);
    expect(resolved.usedFallback).toBe(true);
    expect(resolved.pantographWorldPos).toEqual({
      x: 0.15,
      y: 5.7,
      z: -70
    });

    const clock = new FixedSimClock();
    const evaluateFn = vi.fn<EvaluateSwitchTraversalFn>(() => ({
      status: 'ok',
      selectedEdgeId: 'e_branch_left'
    }));
    const system = new SwitchTraversalSystem({
      graph: demoGraph,
      config: traversalConfig,
      clock,
      fallbackSuspensionHeightM: 5.7,
      evaluateFn
    });
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      system.step(snapDewired);
      expect(evaluateFn).toHaveBeenCalledTimes(1);
      expect(evaluateFn.mock.calls[0]?.[0].pantographWorldPos).toEqual({
        x: 0.15,
        y: 5.7,
        z: -70
      });
    } finally {
      debugSpy.mockRestore();
    }
  });

  it('system does not emit derail when stopped at stop 15m before switch', () => {
    const clock = new FixedSimClock();
    clock.advance(1 / 120);

    const system = new SwitchTraversalSystem({
      graph: demoGraph,
      config: traversalConfig,
      clock,
      maxLookaheadM: 30
    });

    // Стрелка на z = -80; остановка в 15 м до неё (z = -65), скорость = 0
    const snapshot = makeSnapshot({ z: -65, speedMps: 0 });
    system.step(snapshot);

    expect(snapshot.switchTraversal).not.toBeNull();
    expect(snapshot.switchTraversal?.status).not.toBe('derail');
    expect(system.getPendingDerailEvents()).toHaveLength(0);
  });
});
