import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  validateCityMapConfig,
  validateRouteConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '@config/index';
import {
  generateWireFromMap,
  type SimControlCommand,
  SimulationCore,
  wireGraphToCatenaryConfig
} from '@core/index';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const debugCitySettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.debug-city.json'), 'utf8'))
);
const cityMapCfg = validateCityMapConfig(
  JSON.parse(readFileSync(join(root, 'configs/city-map.json'), 'utf8'))
);
const stopsCfg = validateStopsConfig(
  JSON.parse(readFileSync(join(root, 'configs/stops.json'), 'utf8'))
);
const routeCfg = validateRouteConfig(
  JSON.parse(readFileSync(join(root, 'configs/routes/route-1.json'), 'utf8')),
  stopsCfg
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

describe('core/city-integration (WireGraph -> CatenaryConfig + SimulationCore physics)', () => {
  it('converts generated city WireGraph into CatenaryConfig preserving all switches and spans', () => {
    const wireGraph = generateWireFromMap(cityMapCfg);
    const catenaryCfg = wireGraphToCatenaryConfig(wireGraph);

    const expectedSwitches = wireGraph.nodes.filter((n) => n.type === 'switch').length;
    expect(catenaryCfg.switches.length).toBe(expectedSwitches);
    expect(catenaryCfg.switches.length).toBeGreaterThan(10);
    expect(catenaryCfg.segments.length).toBeGreaterThan(100);
    expect(catenaryCfg.nominalWireHeightM).toBe(cityMapCfg.wireHeightM);
  });

  it('keeps both poles on_wire across the city start and intersection when driving with throttle', () => {
    const wireGraph = generateWireFromMap(cityMapCfg);
    const catenaryCfg = wireGraphToCatenaryConfig(wireGraph);
    const core = new SimulationCore(
      ziu9,
      debugCitySettings,
      catenaryCfg,
      0,
      stopsCfg,
      routeCfg,
      { x: 0, z: 50 }
    );

    try {
      const initSnap = core.getSnapshots().curr;
      expect(initSnap.vehicle.position.x).toBeCloseTo(0, 2);
      expect(initSnap.vehicle.position.z).toBeCloseTo(50, 2);
      expect(initSnap.poles[0].contactState).toBe('on_wire');
      expect(initSnap.poles[1].contactState).toBe('on_wire');
      expect(initSnap.vehicle.hasTractionPower).toBe(true);

      // Проезжаем на север (-Z) от z=50 через перекрёсток Пр. Ленина (z=0) вплоть до z < -45
      for (let step = 0; step < 120 * 16; step++) {
        const snap = core.getSnapshots().curr;
        const speed = snap.vehicle.forwardSpeedMps;
        const throttle = speed > 8.5 ? 0.3 : 1.0;
        const steerNorm = Math.max(-0.4, Math.min(0.4, snap.vehicle.position.x * 0.2));
        core.step(makeCmd({ throttle, steerNorm }));
      }

      const endSnap = core.getSnapshots().curr;
      expect(endSnap.vehicle.position.z).toBeLessThan(-40);
      expect(endSnap.poles[0].contactState).toBe('on_wire');
      expect(endSnap.poles[1].contactState).toBe('on_wire');
      expect(endSnap.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });

  it('branches right onto Lenina Avenue when coasting through the city switch and stays on_wire', () => {
    const wireGraph = generateWireFromMap(cityMapCfg);
    const catenaryCfg = wireGraphToCatenaryConfig(wireGraph);
    const core = new SimulationCore(
      ziu9,
      debugCitySettings,
      catenaryCfg,
      0,
      stopsCfg,
      routeCfg,
      { x: 0, z: 50 }
    );

    try {
      // 1. Разгон к перекрёстку, затем накат (throttle=0) через стрелку (~z=13) + правый поворот на Пр. Ленина (x>0, z≈4.5)
      for (let step = 0; step < 120 * 18; step++) {
        const snap = core.getSnapshots().curr;
        const pos = snap.vehicle.position;
        const speed = snap.vehicle.forwardSpeedMps;

        // Разгон до z=26, затем накат до x > 14 (пока башмаки проходят стрелку), затем снова газ по Пр. Ленина
        const inCoastZone = pos.z <= 26 && pos.x < 14;
        const throttle = inCoastZone ? 0 : speed > 7.5 ? 0.25 : 0.85;

        let steerNorm = 0;
        if (pos.z <= 16 && pos.x < 12) {
          steerNorm = -0.85;
        } else if (pos.x >= 12) {
          const quat = snap.vehicle.rotation;
          const fwdZ = -(1 - 2 * (quat.x * quat.x + quat.y * quat.y));
          const crossErr = pos.z - 4.5; // при движении на +X: +Z правее -> нужно +steerNorm (влево)
          const headingErr = fwdZ; // fwdZ < 0 (смотрит на север/левее) -> нужно -steerNorm (вправо)
          steerNorm = Math.max(-1.0, Math.min(1.0, crossErr * 0.25 + headingErr * 1.6));
        }

        core.step(makeCmd({ throttle, steerNorm }));
      }

      const endSnap = core.getSnapshots().curr;
      expect(endSnap.vehicle.position.x).toBeGreaterThan(25);
      expect(Math.abs(endSnap.vehicle.position.z - 4.5)).toBeLessThan(3.0);
      expect(endSnap.poles[0].contactState).toBe('on_wire');
      expect(endSnap.poles[1].contactState).toBe('on_wire');
      expect(endSnap.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });
});
