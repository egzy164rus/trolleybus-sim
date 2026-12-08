import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { type SimControlCommand, SimulationCore } from '@core/index';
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

const IDLE: SimControlCommand = {
  throttle: 0,
  brake: 0,
  steerNorm: 0,
  reverseGear: false,
  handbrake: true,
  doorCommand: 'none',
  reattachPoles: false,
  lowerPoles: false
};

describe('core автономный ход (архитектура Синара)', () => {
  it('конфиг: hasAutonomousMode опционален и валидируется как boolean', () => {
    expect(ziu9.hasAutonomousMode).toBeUndefined();
    expect(
      validateTrolleybusConfig({ ...ziu9, hasAutonomousMode: true }).hasAutonomousMode
    ).toBe(true);
    expect(() => validateTrolleybusConfig({ ...ziu9, hasAutonomousMode: 'yes' })).toThrow();
  });

  it('setAutonomousMode: штанги убраны, тяга из аккумулятора, разряд при газе', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      expect(core.getAutonomousState().active).toBe(false);
      expect(core.getAutonomousState().batteryPct).toBe(100);

      core.setAutonomousMode(true);
      expect(core.getAutonomousState().active).toBe(true);

      // Газ при ручнике: движение не нужно — важны штанги, тяга и разряд.
      const throttleCmd: SimControlCommand = { ...IDLE, throttle: 1 };
      for (let i = 0; i < 240; i++) {
        const { curr } = core.step(throttleCmd);
        // Штанги принудительно убраны — findTrailingContact не используется.
        expect(curr.poles[0].contactState).toBe('stowed');
        expect(curr.poles[1].contactState).toBe('stowed');
        // Тяга есть при заряде > 0, хотя штанги НЕ на проводе.
        expect(curr.vehicle.hasTractionPower).toBe(true);
      }
      // Аккумулятор разряжается при педали газа.
      expect(core.getAutonomousState().batteryPct).toBeLessThan(100);

      // Выключение: тяга снова определяется контактом штанг (его нет — нет тяги).
      core.setAutonomousMode(false);
      expect(core.getAutonomousState().active).toBe(false);
      const { curr } = core.step(IDLE);
      expect(curr.vehicle.hasTractionPower).toBe(false);
    } finally {
      core.dispose();
    }
  });
});
