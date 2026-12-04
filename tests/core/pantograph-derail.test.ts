import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { type PantographDerailEvent, type SimControlCommand, SimulationCore } from '@core/index';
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

describe('core/simulation/applyPantographDerail (15.4.2.1 physics effect)', () => {
  it('dewires both poles, drops traction to 0, keeps last pantographWorldPos, preserves -Z forward inertia, and ignores throttle', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      // 1. Разгоняем троллейбус под проводом с полным газом (forward = -Z)
      for (let i = 0; i < 240; i++) {
        core.step(makeCmd({ throttle: 1.0 }));
      }
      const before = core.getSnapshots().curr;
      expect(before.poles[0].contactState).toBe('on_wire');
      expect(before.poles[1].contactState).toBe('on_wire');
      expect(before.vehicle.hasTractionPower).toBe(true);
      expect(before.vehicle.motorTorqueNm).toBeGreaterThan(0);
      expect(before.vehicle.forwardSpeedMps).toBeGreaterThan(2.0);
      expect(before.vehicle.pantographWorldPos).toBeDefined();

      const speedBefore = before.vehicle.forwardSpeedMps;
      const posBefore = { ...before.vehicle.position };
      const rotBefore = { ...before.vehicle.rotation };
      const pantographBefore = { ...before.vehicle.pantographWorldPos! };

      // 2. Применяем физический эффект схода (pantographWorldPos не обнуляется — остаётся последняя позиция до схода)
      const derailEvent: PantographDerailEvent = {
        type: 'pantograph_derail',
        simTimeSec: before.simTimeSec,
        switchNodeId: 'n_sw_left_01',
        selectedEdgeId: 'e_branch_left',
        reason: 'out_of_tolerance'
      };
      core.applyPantographDerail(derailEvent);

      const after = core.getSnapshots().curr;
      expect(after.poles[0].contactState).toBe('dewired');
      expect(after.poles[1].contactState).toBe('dewired');
      expect(after.vehicle.hasTractionPower).toBe(false);
      expect(after.vehicle.motorTorqueNm).toBe(0);
      expect(after.vehicle.forwardSpeedMps).toBe(speedBefore);
      expect(after.vehicle.position).toEqual(posBefore);
      expect(after.vehicle.pantographWorldPos).toBeDefined();
      expect(after.vehicle.pantographWorldPos).toEqual(pantographBefore);
      expect(after.lastDerailReason).toBe('out_of_tolerance');
      expect(after.lastDerailAtS).toBe(before.simTimeSec);
      expect(core.getLastDerailReason()).toBe('out_of_tolerance');
      expect(core.getLastDerailAtS()).toBe(before.simTimeSec);

      // 3. Последующие тики с полным газом: throttle игнорируется (тяга = 0), но инерция вперёд (-Z) сохраняется
      for (let i = 0; i < 30; i++) {
        core.step(makeCmd({ throttle: 1.0 }));
      }
      const coasting = core.getSnapshots().curr;
      console.log('[pantograph-derail] diagnostics:', {
        rotBefore,
        speedBefore,
        posBefore,
        coastingPos: coasting.vehicle.position
      });

      expect(coasting.poles[0].contactState).toBe('dewired');
      expect(coasting.poles[1].contactState).toBe('dewired');
      expect(coasting.vehicle.hasTractionPower).toBe(false);
      expect(coasting.vehicle.motorTorqueNm).toBe(0);
      expect(coasting.vehicle.forwardSpeedMps).toBeGreaterThan(1.5);
      // По конвенции проекта forward = -Z, поэтому при движении вперёд Z уменьшается
      expect(coasting.vehicle.position.z).toBeLessThan(posBefore.z);
    } finally {
      core.dispose();
    }
  });

  it('is idempotent on repeated calls with the same derail event (contactState, shoeWorld, pitchRad)', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      for (let i = 0; i < 120; i++) {
        core.step(makeCmd({ throttle: 0.8 }));
      }
      const snap0 = core.getSnapshots().curr;
      const speed0 = snap0.vehicle.forwardSpeedMps;
      const pos0 = { ...snap0.vehicle.position };

      const derailEvent: PantographDerailEvent = {
        type: 'pantograph_derail',
        simTimeSec: snap0.simTimeSec,
        switchNodeId: 'n_sw_left_01',
        selectedEdgeId: 'e_main_straight',
        reason: 'too_fast'
      };

      core.applyPantographDerail(derailEvent);
      const snap1 = core.getSnapshots().curr;
      const snap1Left = {
        contactState: snap1.poles[0].contactState,
        pitchRad: snap1.poles[0].pitchRad,
        shoeWorld: { ...snap1.poles[0].shoeWorld },
        lastDewireReason: snap1.poles[0].lastDewireReason,
        contactForceN: snap1.poles[0].contactForceN,
        wireId: snap1.poles[0].wireId
      };
      const snap1Right = {
        contactState: snap1.poles[1].contactState,
        pitchRad: snap1.poles[1].pitchRad,
        shoeWorld: { ...snap1.poles[1].shoeWorld },
        lastDewireReason: snap1.poles[1].lastDewireReason,
        contactForceN: snap1.poles[1].contactForceN,
        wireId: snap1.poles[1].wireId
      };

      core.applyPantographDerail(derailEvent);
      const snap2 = core.getSnapshots().curr;

      expect(snap2.poles[0].contactState).toBe('dewired');
      expect(snap2.poles[1].contactState).toBe('dewired');
      expect(snap2.poles[0].contactState).toBe(snap1Left.contactState);
      expect(snap2.poles[0].pitchRad).toBe(snap1Left.pitchRad);
      expect(snap2.poles[0].shoeWorld).toEqual(snap1Left.shoeWorld);
      expect(snap2.poles[0].lastDewireReason).toBe(snap1Left.lastDewireReason);
      expect(snap2.poles[0].contactForceN).toBe(snap1Left.contactForceN);
      expect(snap2.poles[0].wireId).toBe(snap1Left.wireId);

      expect(snap2.poles[1].contactState).toBe(snap1Right.contactState);
      expect(snap2.poles[1].pitchRad).toBe(snap1Right.pitchRad);
      expect(snap2.poles[1].shoeWorld).toEqual(snap1Right.shoeWorld);
      expect(snap2.poles[1].lastDewireReason).toBe(snap1Right.lastDewireReason);
      expect(snap2.poles[1].contactForceN).toBe(snap1Right.contactForceN);
      expect(snap2.poles[1].wireId).toBe(snap1Right.wireId);

      expect(snap2.vehicle.hasTractionPower).toBe(false);
      expect(snap2.vehicle.motorTorqueNm).toBe(0);
      expect(snap2.vehicle.forwardSpeedMps).toBe(speed0);
      expect(snap2.vehicle.position).toEqual(pos0);
      expect(snap2.lastDerailReason).toBe('too_fast');
      expect(snap2.lastDerailAtS).toBe(snap0.simTimeSec);
    } finally {
      core.dispose();
    }
  });

  it('braking still works after applyPantographDerail (brake: 1.0 decelerates vehicle)', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      for (let i = 0; i < 240; i++) {
        core.step(makeCmd({ throttle: 1.0 }));
      }
      const before = core.getSnapshots().curr;
      const speedBeforeBrake = before.vehicle.forwardSpeedMps;
      expect(speedBeforeBrake).toBeGreaterThan(2.0);

      core.applyPantographDerail({
        type: 'pantograph_derail',
        simTimeSec: before.simTimeSec,
        switchNodeId: 'n_sw_left_01',
        selectedEdgeId: 'e_branch_left',
        reason: 'out_of_tolerance'
      });

      for (let i = 0; i < 60; i++) {
        core.step(makeCmd({ brake: 1.0 }));
      }
      const after = core.getSnapshots().curr;
      expect(after.vehicle.pneumaticBrakePressureBar).toBeGreaterThan(0);
      expect(after.vehicle.forwardSpeedMps).toBeLessThan(speedBeforeBrake);
      expect(after.vehicle.forwardSpeedMps).toBeGreaterThanOrEqual(0);
      expect(after.vehicle.hasTractionPower).toBe(false);
      expect(after.vehicle.motorTorqueNm).toBe(0);
    } finally {
      core.dispose();
    }
  });

  it('preserves vehicle.pantographWorldPos after applyPantographDerail (does not null it)', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      for (let i = 0; i < 120; i++) {
        core.step(makeCmd({ throttle: 1.0 }));
      }
      const before = core.getSnapshots().curr;
      const posBefore = { ...before.vehicle.pantographWorldPos };
      expect(posBefore).toBeDefined();
      expect(posBefore.x).toBeTypeOf('number');
      expect(posBefore.y).toBeTypeOf('number');
      expect(posBefore.z).toBeTypeOf('number');

      core.applyPantographDerail({
        type: 'pantograph_derail',
        simTimeSec: before.simTimeSec,
        switchNodeId: 'n_sw_left_01',
        selectedEdgeId: 'e_branch_left',
        reason: 'out_of_tolerance'
      });

      const after = core.getSnapshots().curr;
      expect(after.vehicle.pantographWorldPos).toBeDefined();
      expect(after.vehicle.pantographWorldPos).toEqual(posBefore);
      expect(after.poles[0].contactState).toBe('dewired');
      expect(after.poles[1].contactState).toBe('dewired');
    } finally {
      core.dispose();
    }
  });

  it('keeps vehicle.pantographWorldPos defined after applyPantographDerail and one subsequent step (dewired must not null it)', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      for (let i = 0; i < 120; i++) {
        core.step(makeCmd({ throttle: 1.0 }));
      }
      const before = core.getSnapshots().curr;
      const posBefore = { ...before.vehicle.pantographWorldPos };
      expect(posBefore).toBeDefined();

      core.applyPantographDerail({
        type: 'pantograph_derail',
        simTimeSec: before.simTimeSec,
        switchNodeId: 'n_sw_left_01',
        selectedEdgeId: 'e_branch_left',
        reason: 'out_of_tolerance'
      });

      core.step(makeCmd({ throttle: 1.0 }));

      const after = core.getSnapshots().curr;
      expect(after.poles[0].contactState).toBe('dewired');
      expect(after.poles[1].contactState).toBe('dewired');
      expect(after.vehicle.pantographWorldPos).toBeDefined();
      expect(after.vehicle.pantographWorldPos).toEqual(posBefore);
      expect(after.vehicle.hasTractionPower).toBe(false);
    } finally {
      core.dispose();
    }
  });

  it('maps all switch derail reasons (including no_edge) to wrong_switch_direction while keeping linear excessive_lateral_angle separate', () => {
    const switchReasons = ['no_edge', 'out_of_tolerance', 'too_slow', 'too_fast'] as const;

    for (const reason of switchReasons) {
      const core = new SimulationCore(ziu9, simSettings, testWire);
      try {
        core.step(makeCmd({ throttle: 0.5 }));
        const before = core.getSnapshots().curr;
        core.applyPantographDerail({
          type: 'pantograph_derail',
          simTimeSec: before.simTimeSec,
          switchNodeId: 'n_sw_left_01',
          selectedEdgeId: reason === 'no_edge' ? null : 'e_branch_left',
          reason
        });

        const after = core.getSnapshots().curr;
        expect(after.poles[0].lastDewireReason).toBe('wrong_switch_direction');
        expect(after.poles[1].lastDewireReason).toBe('wrong_switch_direction');
        expect(after.poles[0].lastDewireReason).not.toBe('wire_gap');
        expect(after.lastDerailReason).toBe(reason);
        expect(after.lastDerailAtS).toBe(before.simTimeSec);
      } finally {
        core.dispose();
      }
    }

    // Линейный сход excessive_lateral_angle (через PoleSimulation.step) не трогает lastDerailReason / lastDerailAtS
    const linearCore = new SimulationCore(ziu9, simSettings, testWire);
    try {
      for (let i = 0; i < 180; i++) {
        linearCore.step(makeCmd({ throttle: 0.9 }));
      }
      let sawLinearDewire = false;
      for (let i = 0; i < 600; i++) {
        const { curr } = linearCore.step(makeCmd({ throttle: 0.8, steerNorm: 0.28 }));
        if (curr.poles.some((p) => p.lastDewireReason === 'excessive_lateral_angle')) {
          sawLinearDewire = true;
          expect(curr.lastDerailReason).toBeNull();
          expect(curr.lastDerailAtS).toBeNull();
          break;
        }
      }
      expect(sawLinearDewire).toBe(true);
    } finally {
      linearCore.dispose();
    }
  });
});
