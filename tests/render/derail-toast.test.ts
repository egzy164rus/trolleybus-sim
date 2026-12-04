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
import { DerailToast } from '@render/index';
import { describe, expect, it, vi } from 'vitest';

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

describe('render/hud/DerailToast (15.4.2.3)', () => {
  it('toast appears on derail with reason text', () => {
    const toast = new DerailToast();
    try {
      toast.show('too_fast', 0);
      expect(toast.isVisible()).toBe(true);
      expect(toast.getText()).toBe('Сход штанг: слишком быстро на стрелке');

      toast.show('out_of_tolerance', 1);
      expect(toast.getText()).toBe('Сход штанг: превышен боковой допуск');

      toast.show('too_slow', 2);
      expect(toast.getText()).toBe('Сход штанг: слишком медленно на стрелке');

      toast.show('no_edge', 3);
      expect(toast.getText()).toBe('Сход штанг: нет ветки провода');
    } finally {
      toast.dispose();
    }
  });

  it('toast disappears after 3 seconds by nowS', () => {
    const toast = new DerailToast();
    try {
      toast.show('out_of_tolerance', 0);
      expect(toast.isVisible()).toBe(true);

      toast.update(2.9);
      expect(toast.isVisible()).toBe(true);

      toast.update(3.1);
      expect(toast.isVisible()).toBe(false);
    } finally {
      toast.dispose();
    }
  });

  it('toast does not appear on ok or locked', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    const toast = new DerailToast();
    const showSpy = vi.spyOn(toast, 'show');
    try {
      const clock = new FixedSimClock();
      const systemOk = new SwitchTraversalSystem({
        graph: demoGraph,
        config: simSettings.switchTraversal!,
        clock,
        maxLookaheadM: 100,
        evaluateFn: () => ({ status: 'ok', selectedEdgeId: 'e_main_straight' })
      });
      clock.advance(1 / 120);
      systemOk.step(core.getSnapshots().curr);
      const appliedOk = bridgeDerailEvents(systemOk, core);
      if (appliedOk > 0 && core.getLastDerailReason()) {
        toast.show(core.getLastDerailReason()!, clock.nowS);
      }

      const systemLocked = new SwitchTraversalSystem({
        graph: demoGraph,
        config: simSettings.switchTraversal!,
        clock,
        maxLookaheadM: 100,
        evaluateFn: () => ({ status: 'locked', selectedEdgeId: 'e_main_straight' })
      });
      clock.advance(1 / 120);
      systemLocked.step(core.getSnapshots().curr);
      const appliedLocked = bridgeDerailEvents(systemLocked, core);
      if (appliedLocked > 0 && core.getLastDerailReason()) {
        toast.show(core.getLastDerailReason()!, clock.nowS);
      }

      expect(showSpy).not.toHaveBeenCalled();
      expect(toast.isVisible()).toBe(false);
    } finally {
      showSpy.mockRestore();
      toast.dispose();
      core.dispose();
    }
  });
});
