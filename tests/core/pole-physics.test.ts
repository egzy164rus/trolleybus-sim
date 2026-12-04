import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type CatenaryConfig,
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { type SimControlCommand, SimulationCore } from '@core/index';
import { StraightWireModel } from '@core/catenary/wire-model';
import { PoleSimulation } from '@core/poles/pole-physics';
import type { MutablePoleSnapshot } from '@core/simulation/snapshot-buffer';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const testWire = validateCatenaryConfig(
  JSON.parse(readFileSync(join(root, 'configs/catenary/test-wire.json'), 'utf8'))
);

function makeCmd(overrides: Partial<SimControlCommand> = {}): SimControlCommand {
  return {
    throttle: 0,
    brake: 0,
    steerNorm: 0,
    reverseGear: false,
    handbrake: false,
    doorCommand: 'none',
    reattachPoles: false,
    lowerPoles: false,
    ...overrides
  };
}

function makeMutablePole(): MutablePoleSnapshot {
  return {
    side: 'left',
    contactState: 'on_wire',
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

describe('core/poles (dual independent poles + zigzag wire, anti-mirroring)', () => {
  it('keeps BOTH left (X<0) and right (X>0) poles on_wire with yawOffsetRad ≈ 0 when driving straight north (-Z)', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const gas = makeCmd({ throttle: 0.7 });
      for (let i = 0; i < 240; i++) {
        core.step(gas);
      }
      const { curr } = core.getSnapshots();
      const leftPole = curr.poles[0];
      const rightPole = curr.poles[1];

      expect(leftPole.side).toBe('left');
      expect(leftPole.contactState).toBe('on_wire');
      expect(leftPole.baseWorld.x).toBeLessThan(0);
      expect(leftPole.shoeWorld.x).toBeLessThan(0);
      expect(leftPole.shoeLocal.z).toBeGreaterThan(ziu9.poles.leftBase.z);
      expect(Math.abs(leftPole.yawOffsetRad)).toBeLessThan(0.05);
      expect(leftPole.contactForceN).toBeGreaterThan(0);

      expect(rightPole.side).toBe('right');
      expect(rightPole.contactState).toBe('on_wire');
      expect(rightPole.baseWorld.x).toBeGreaterThan(0);
      expect(rightPole.shoeWorld.x).toBeGreaterThan(0);
      expect(rightPole.shoeLocal.z).toBeGreaterThan(ziu9.poles.rightBase.z);
      expect(Math.abs(rightPole.yawOffsetRad)).toBeLessThan(0.05);
      expect(rightPole.contactForceN).toBeGreaterThan(0);

      expect(curr.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });

  it('turns left pole toward X < 0 (yawOffsetRad > 0) when wire is shifted left, and spring pulls back toward center', () => {
    const shiftedLeftCatenary: CatenaryConfig = {
      ...testWire,
      segments: [
        {
          id: 'shifted_left',
          start: { x: -0.32, y: 5.7, z: 20 },
          end: { x: -0.32, y: 5.7, z: -120 },
          wireSpacingM: 0.6,
          zigzagAmplitudeM: 0,
          zigzagPeriodM: 0
        }
      ]
    };

    const wireModel = new StraightWireModel(shiftedLeftCatenary);
    const pole = new PoleSimulation('left', ziu9.poles, simSettings.poleReverseRule, 'on_wire');
    const out = makeMutablePole();

    pole.step(
      1 / 120,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      0,
      0,
      wireModel,
      false,
      false,
      out
    );

    expect(out.shoeLocal.x).toBeLessThan(ziu9.poles.leftBase.x);
    expect(out.lateralDeviationM).toBeCloseTo(-0.3, 2);
    expect(out.yawOffsetRad).toBeGreaterThan(0);

    // Проверка знака центрирующей пружины при сходе из правого отклонения (yawOffsetRad < 0).
    const pole2 = new PoleSimulation('left', ziu9.poles, simSettings.poleReverseRule, 'on_wire');
    const out2 = makeMutablePole();
    pole2.step(
      1 / 120,
      { x: -3.5, y: 0, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      0,
      0,
      new StraightWireModel(testWire),
      false,
      false,
      out2
    );
    expect(out2.contactState).toBe('dewired');
    const yawAtDewire = out2.yawOffsetRad;
    expect(yawAtDewire).toBeLessThan(0);

    for (let i = 0; i < 30; i++) {
      pole2.step(
        1 / 120,
        { x: -3.5, y: 0, z: 0 },
        { x: 0, y: 0, z: 0, w: 1 },
        0,
        0,
        new StraightWireModel(testWire),
        false,
        false,
        out2
      );
    }
    expect(out2.yawOffsetRad).toBeGreaterThan(yawAtDewire);
  });

  it('right pole deflects toward X > 0 (yawOffsetRad < 0) when wire is shifted right (+0.3 m)', () => {
    const shiftedRightCatenary: CatenaryConfig = {
      ...testWire,
      segments: [
        {
          id: 'shifted_right',
          // Сдвигаем ось провода на +0.3 м вправо => правый провод на +0.6 м (+0.28 м относительно rightBase.x = +0.32)
          start: { x: 0.3, y: 5.7, z: 20 },
          end: { x: 0.3, y: 5.7, z: -120 },
          wireSpacingM: 0.6,
          zigzagAmplitudeM: 0,
          zigzagPeriodM: 0
        }
      ]
    };

    const wireModel = new StraightWireModel(shiftedRightCatenary);
    const poleR = new PoleSimulation('right', ziu9.poles, simSettings.poleReverseRule, 'on_wire');
    const out = makeMutablePole();

    poleR.step(
      1 / 120,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      0,
      0,
      wireModel,
      false,
      false,
      out
    );

    expect(out.contactState).toBe('on_wire');
    expect(out.shoeLocal.x).toBeGreaterThan(ziu9.poles.rightBase.x);
    expect(out.lateralDeviationM).toBeCloseTo(0.28, 2);
    expect(out.yawOffsetRad).toBeLessThan(0);
  });

  it('dewires ONLY left pole independently while right stays on_wire, and cuts total traction', () => {
    // Широкая разноска (3.0 м): при уходе вправо (steerNorm < 0) правая штанга остаётся под правым проводом,
    // а левая выходит за предел угла и сходит.
    const wideWire: CatenaryConfig = {
      ...testWire,
      segments: [
        {
          id: 'wide_test',
          start: { x: 0, y: 5.7, z: 20 },
          end: { x: 0, y: 5.7, z: -240 },
          wireSpacingM: 3.4,
          zigzagAmplitudeM: 0,
          zigzagPeriodM: 0
        }
      ]
    };

    const core = new SimulationCore(ziu9, simSettings, wideWire);
    try {
      const gas = makeCmd({ throttle: 0.85 });
      for (let i = 0; i < 180; i++) {
        core.step(gas);
      }

      const steerRight = makeCmd({ throttle: 0.7, steerNorm: -0.35 });
      let leftDewired = false;
      for (let i = 0; i < 600; i++) {
        const { curr } = core.step(steerRight);
        if (curr.poles[0].contactState === 'dewired') {
          leftDewired = true;
          expect(curr.poles[1].contactState).toBe('on_wire');
          expect(curr.vehicle.hasTractionPower).toBe(false);
          break;
        }
      }

      expect(leftDewired).toBe(true);
      const after = core.step(makeCmd({ throttle: 1 })).curr;
      expect(after.poles[0].contactState).toBe('dewired');
      expect(after.poles[1].contactState).toBe('on_wire');
      expect(after.vehicle.hasTractionPower).toBe(false);
      expect(after.vehicle.motorTorqueNm).toBe(0);
    } finally {
      core.dispose();
    }
  });

  it('glides smoothly along sinusoidal zigzag (+0.3 m right -> X>0, -0.3 m left -> X<0) without dewiring', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const gas = makeCmd({ throttle: 0.85 });
      let minDevR = Infinity;
      let maxDevR = -Infinity;
      let minYawR = Infinity;
      let maxYawR = -Infinity;
      let minDevL = Infinity;
      let maxDevL = -Infinity;

      // Едем по прямой ~10 секунд (до z < -80 м, проходя полный период зигзага 30 м в zigzag_north).
      for (let i = 0; i < 1200; i++) {
        const { curr } = core.step(gas);
        expect(curr.events.some((e) => e.type === 'pole_dewired')).toBe(false);
        expect(curr.poles[0].contactState).toBe('on_wire');
        expect(curr.poles[1].contactState).toBe('on_wire');
        expect(curr.vehicle.hasTractionPower).toBe(true);

        const pL = curr.poles[0];
        const pR = curr.poles[1];
        minDevL = Math.min(minDevL, pL.lateralDeviationM);
        maxDevL = Math.max(maxDevL, pL.lateralDeviationM);
        minDevR = Math.min(minDevR, pR.lateralDeviationM);
        maxDevR = Math.max(maxDevR, pR.lateralDeviationM);
        minYawR = Math.min(minYawR, pR.yawOffsetRad);
        maxYawR = Math.max(maxYawR, pR.yawOffsetRad);
      }

      // При смещении провода на +0.3 м вправо штанга отклоняется в X > 0 (yawOffsetRad < 0),
      // при смещении на -0.3 м влево — в X < 0 (yawOffsetRad > 0).
      expect(maxDevR).toBeGreaterThan(0.25);
      expect(minDevR).toBeLessThan(-0.25);
      expect(maxDevL).toBeGreaterThan(0.25);
      expect(minDevL).toBeLessThan(-0.25);
      expect(minYawR).toBeLessThan(-0.04);
      expect(maxYawR).toBeGreaterThan(0.04);
    } finally {
      core.dispose();
    }
  });

  it('dewires with excessive_lateral_angle (yawOffsetRad < 0) when steering left into left lane (-X) and cuts traction', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const gas = makeCmd({ throttle: 0.9 });
      for (let i = 0; i < 180; i++) {
        core.step(gas);
      }

      let sawDewireEvent = false;
      let yawAtDewire = 0;
      const steerLeft = makeCmd({ throttle: 0.8, steerNorm: 0.28 });
      for (let i = 0; i < 600; i++) {
        const { curr } = core.step(steerLeft);
        for (const ev of curr.events) {
          if (ev.type === 'pole_dewired') {
            sawDewireEvent = true;
            expect(ev.reason).toBe('excessive_lateral_angle');
            yawAtDewire = curr.poles[ev.side === 'left' ? 0 : 1].yawOffsetRad;
          }
        }
        if (sawDewireEvent) break;
      }

      expect(sawDewireEvent).toBe(true);
      expect(yawAtDewire).toBeLessThan(0);

      const after = core.step(makeCmd({ throttle: 1 })).curr;
      expect(after.vehicle.hasTractionPower).toBe(false);
      expect(after.vehicle.motorTorqueNm).toBe(0);
    } finally {
      core.dispose();
    }
  });

  it('dewires when reversing with poles up (> reverseMaxTravelMeters), but allows reversing when stowed', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      let dewiredReason: string | null = null;
      const reverseUp = makeCmd({ throttle: 0.5, reverseGear: true });
      for (let i = 0; i < 360; i++) {
        const { curr } = core.step(reverseUp);
        for (const ev of curr.events) {
          if (ev.type === 'pole_dewired') {
            dewiredReason = ev.reason;
          }
        }
        if (dewiredReason) break;
      }
      expect(dewiredReason).toBe('reverse_with_poles_up');
    } finally {
      core.dispose();
    }

    const coreStowed = new SimulationCore(ziu9, simSettings, testWire);
    try {
      coreStowed.step(makeCmd({ lowerPoles: true }));
      expect(coreStowed.getSnapshots().curr.poles[0].contactState).toBe('stowed');
      expect(coreStowed.getSnapshots().curr.poles[1].contactState).toBe('stowed');

      for (let i = 0; i < 120; i++) {
        const { curr } = coreStowed.step(makeCmd({ reverseGear: true }));
        expect(curr.poles[0].contactState).toBe('stowed');
        expect(curr.poles[1].contactState).toBe('stowed');
      }
    } finally {
      coreStowed.dispose();
    }
  });

  it('reattaches both poles under wire when stopped (reattachPoles = true) and restores traction', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      core.step(makeCmd({ lowerPoles: true, handbrake: true }));
      expect(core.getSnapshots().curr.poles[0].contactState).toBe('stowed');
      expect(core.getSnapshots().curr.poles[1].contactState).toBe('stowed');
      expect(core.getSnapshots().curr.vehicle.hasTractionPower).toBe(false);

      core.step(makeCmd({ reattachPoles: true, handbrake: true }));
      expect(core.getSnapshots().curr.poles[0].contactState).toBe('reattaching');
      expect(core.getSnapshots().curr.poles[1].contactState).toBe('reattaching');

      const totalSteps = Math.ceil((ziu9.poles.reattachDurationSec + 0.1) * simSettings.fixedHz);
      let reattachedCount = 0;
      for (let i = 0; i < totalSteps; i++) {
        const { curr } = core.step(makeCmd({ handbrake: true }));
        reattachedCount += curr.events.filter((e) => e.type === 'pole_reattached').length;
      }
      expect(reattachedCount).toBe(2);
      expect(core.getSnapshots().curr.poles[0].contactState).toBe('on_wire');
      expect(core.getSnapshots().curr.poles[1].contactState).toBe('on_wire');
      expect(core.getSnapshots().curr.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });
});
