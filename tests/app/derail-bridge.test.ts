import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bridgeDerailEvents } from '@app/derail-bridge';
import { FixedSimClock, SwitchTraversalSystem } from '@app/switch-traversal-system';
import {
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig,
  validateWireGraphConfig
} from '@config/index';
import { SimulationCore } from '@core/index';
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
const demoGraph = validateWireGraphConfig(
  JSON.parse(readFileSync(join(root, 'configs/wire-graphs/demo-left-switch.json'), 'utf8'))
);
const traversalConfig = simSettings.switchTraversal!;

describe('app/derail-bridge (step -> drain -> apply)', () => {
  it('bridge applies derail event to core and drains pending events', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const clock = new FixedSimClock();
      const system = new SwitchTraversalSystem({
        graph: demoGraph,
        config: traversalConfig,
        clock,
        maxLookaheadM: 100,
        evaluateFn: () => ({
          status: 'derail',
          selectedEdgeId: 'e_branch_left',
          reason: 'out_of_tolerance'
        })
      });

      clock.advance(1 / 120);
      system.step(core.getSnapshots().curr);

      const applied = bridgeDerailEvents(system, core);
      expect(applied).toBe(1);
      expect(core.getSnapshots().curr.poles[0].contactState).toBe('dewired');
      expect(core.getSnapshots().curr.poles[1].contactState).toBe('dewired');
      expect(system.getPendingDerailEvents().length).toBe(0);

      expect(bridgeDerailEvents(system, core)).toBe(0);
    } finally {
      core.dispose();
    }
  });

  it('bridge does nothing when traversal is ok', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const clock = new FixedSimClock();
      const system = new SwitchTraversalSystem({
        graph: demoGraph,
        config: traversalConfig,
        clock,
        maxLookaheadM: 100,
        evaluateFn: () => ({
          status: 'ok',
          selectedEdgeId: 'e_main_straight'
        })
      });

      clock.advance(1 / 120);
      system.step(core.getSnapshots().curr);

      expect(bridgeDerailEvents(system, core)).toBe(0);
      expect(core.getSnapshots().curr.poles[0].contactState).not.toBe('dewired');
      expect(core.getSnapshots().curr.poles[1].contactState).not.toBe('dewired');
    } finally {
      core.dispose();
    }
  });

  it('bridge respects derailCooldownS and applies only one event for two derails within cooldown', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const clock = new FixedSimClock();
      const system = new SwitchTraversalSystem({
        graph: demoGraph,
        config: traversalConfig,
        clock,
        maxLookaheadM: 100,
        evaluateFn: () => ({
          status: 'derail',
          selectedEdgeId: 'e_branch_left',
          reason: 'out_of_tolerance'
        })
      });

      const snap = core.getSnapshots().curr;
      clock.advance(0);
      system.step(snap);
      expect(system.getPendingDerailEvents().length).toBe(1);

      clock.advance(1.0);
      system.step(snap);
      expect(system.getPendingDerailEvents().length).toBe(1);

      const applied = bridgeDerailEvents(system, core);
      expect(applied).toBe(1);
    } finally {
      core.dispose();
    }
  });

  it('reset clears clock, pending events and dewired state', () => {
    let core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      const clock = new FixedSimClock();
      const system = new SwitchTraversalSystem({
        graph: demoGraph,
        config: traversalConfig,
        clock,
        maxLookaheadM: 100,
        evaluateFn: () => ({
          status: 'derail',
          selectedEdgeId: 'e_branch_left',
          reason: 'out_of_tolerance'
        })
      });

      clock.advance(1 / 120);
      system.step(core.getSnapshots().curr);
      expect(bridgeDerailEvents(system, core)).toBe(1);
      expect(core.getSnapshots().curr.poles[0].contactState).toBe('dewired');

      // Сброс полностью повторяет resetVehicle из bootstrap.ts
      system.reset();
      clock.reset();
      core.dispose();
      core = new SimulationCore(ziu9, simSettings, testWire);

      expect(clock.nowS).toBe(0);
      expect(system.getPendingDerailEvents().length).toBe(0);
      expect(core.getSnapshots().curr.poles[0].contactState).not.toBe('dewired');
      expect(core.getSnapshots().curr.poles[1].contactState).not.toBe('dewired');
    } finally {
      core.dispose();
    }
  });
});
