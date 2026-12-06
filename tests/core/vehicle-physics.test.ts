import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type SimSettingsConfig,
  validateSimSettingsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { type SimControlCommand, SimulationCore } from '@core/index';
import {
  rapierBodyYToVehicleLocal,
  vehicleLocalWheelYToRapier,
  vehicleLocalYToRapierBodyY
} from '@core/physics/rapier-vehicle';
import { mapRawInputToSimCommand } from '@input/index';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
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

describe('core/physics & SimulationCore (Rapier WASM)', () => {
  it('converts CoM <-> vehicle-local Y accurately and respects groundY=0 and groundY=5', () => {
    const comY = ziu9.dimensions.centerOfMassY;
    expect(vehicleLocalYToRapierBodyY(0, comY)).toBeCloseTo(comY, 6);
    expect(vehicleLocalYToRapierBodyY(5, comY)).toBeCloseTo(5 + comY, 6);
    expect(rapierBodyYToVehicleLocal(5 + comY, comY)).toBeCloseTo(5, 6);
    expect(vehicleLocalWheelYToRapier(0.71, comY)).toBeCloseTo(0.71 - comY, 6);

    // Статика при groundY = 0
    const core0 = new SimulationCore(ziu9, simSettings);
    try {
      const idle = makeCmd({ handbrake: true });
      for (let i = 0; i < 240; i++) {
        core0.step(idle);
      }
      const { curr } = core0.getSnapshots();
      expect(curr.vehicle.position.y).toBeCloseTo(0, 1);
      expect(curr.wheels.every((w) => w.isGrounded)).toBe(true);
    } finally {
      core0.dispose();
    }

    // Статика при groundY = 5 (проверка, что groundY=0 не захардкожен!)
    const elevatedSettings: SimSettingsConfig = { ...simSettings, groundY: 5 };
    const core5 = new SimulationCore(ziu9, elevatedSettings);
    try {
      const idle = makeCmd({ handbrake: true });
      for (let i = 0; i < 240; i++) {
        core5.step(idle);
      }
      const { curr } = core5.getSnapshots();
      expect(Math.abs(curr.vehicle.position.y - 5)).toBeLessThan(0.2);
      expect(curr.wheels.every((w) => w.isGrounded)).toBe(true);
    } finally {
      core5.dispose();
    }
  });

  it('stays grounded far beyond ±5000 m (ground collider covers full Chelyaba 2 map)', () => {
    // Регрессия «троллейбус провалился сквозь текстуры»: пол Rapier был ±5000 м,
    // а маршруты new map уходят до X = 11700 и Z = ±8300. Точка (7000, -6500)
    // гарантированно вне старого коллайдера, но внутри RAPIER_GROUND_HALF_EXTENT_M.
    const farPose = { x: 7000, z: -6500, yawRad: 0, polesStowed: true };
    const core = new SimulationCore(ziu9, simSettings, undefined, 0, undefined, undefined, farPose);
    try {
      const idle = makeCmd({ handbrake: true });
      for (let i = 0; i < 240; i++) {
        core.step(idle);
      }
      const { curr } = core.getSnapshots();
      expect(curr.vehicle.position.y).toBeCloseTo(0, 1);
      expect(curr.wheels.every((w) => w.isGrounded)).toBe(true);
      expect(Math.abs(curr.vehicle.position.x - farPose.x)).toBeLessThan(1);
      expect(Math.abs(curr.vehicle.position.z - farPose.z)).toBeLessThan(1);
    } finally {
      core.dispose();
    }
  });

  it('forward throttle drives strictly along -Z_world (forwardSpeedMps > 0)', () => {
    const core = new SimulationCore(ziu9, simSettings);
    try {
      const gas = makeCmd({ throttle: 1 });
      // 1.5 сек при 120 Гц = 180 шагов
      for (let i = 0; i < 180; i++) {
        core.step(gas);
      }
      const { curr } = core.getSnapshots();
      expect(curr.vehicle.position.z).toBeLessThan(-1.5);
      expect(Math.abs(curr.vehicle.position.x)).toBeLessThan(0.05);
      expect(curr.vehicle.forwardSpeedMps).toBeGreaterThan(2.0);
    } finally {
      core.dispose();
    }
  });

  it('steerNorm > 0 turns vehicle LEFT (+Δyaw, nose moves toward -X_world)', () => {
    const core = new SimulationCore(ziu9, simSettings);
    try {
      const steerLeft = makeCmd({ throttle: 0.7, steerNorm: 1 });
      for (let i = 0; i < 180; i++) {
        core.step(steerLeft);
      }
      const { curr } = core.getSnapshots();
      expect(curr.vehicle.steerAngleRad).toBeGreaterThan(0);
      expect(curr.vehicle.yawRad).toBeGreaterThan(0.05);
      expect(curr.vehicle.position.x).toBeLessThan(-0.2);
      expect(curr.vehicle.position.z).toBeLessThan(-1.0);
    } finally {
      core.dispose();
    }
  });

  it('integration: raw.steer=-1 (left) -> mapper -> SimulationCore yields yaw > 0 (no double inversion)', () => {
    const core = new SimulationCore(ziu9, simSettings);
    try {
      const cmd = mapRawInputToSimCommand({
        steer: -1,
        throttle: 0.8,
        brake: 0,
        reverseGear: false,
        handbrake: false,
        doorCommand: 'none',
        reattachPoles: false,
        lowerPoles: false
      });
      expect(cmd.steerNorm).toBe(1);

      // 1.5 сек движения вперёд с левым рулём (от разгона с места)
      for (let i = 0; i < 180; i++) {
        core.step(cmd);
      }
      const { curr } = core.getSnapshots();
      expect(curr.vehicle.yawRad).toBeGreaterThan(0.05);
      expect(curr.vehicle.position.x).toBeLessThan(-0.2);
    } finally {
      core.dispose();
    }
  });

  it('recuperation: throttle=0 above regenMinSpeedMps produces longitudinalAccel < 0', () => {
    const core = new SimulationCore(ziu9, simSettings);
    try {
      const gas = makeCmd({ throttle: 1 });
      // Разгон 3 секунды (> regenMinSpeedMps = 1.5 м/с)
      for (let i = 0; i < 360; i++) {
        core.step(gas);
      }
      expect(core.getSnapshots().curr.vehicle.forwardSpeedMps).toBeGreaterThan(
        ziu9.drivetrain.regenMinSpeedMps + 2
      );

      // Отпускаем газ (и даём тяге спасть до 0 за ~0.3 сек), тормоз не нажимаем
      const coast = makeCmd({ throttle: 0, brake: 0 });
      for (let i = 0; i < 60; i++) {
        core.step(coast);
      }
      const { curr } = core.getSnapshots();
      expect(curr.vehicle.regenBrakeTorqueNm).toBeGreaterThan(0);
      expect(curr.vehicle.longitudinalAccelMps2).toBeLessThan(0);
      expect(Math.abs(curr.vehicle.longitudinalAccelMps2)).toBeLessThanOrEqual(1.0);
    } finally {
      core.dispose();
    }
  });

  it('maintains preallocated prev/curr snapshot references without allocation', () => {
    const core = new SimulationCore(ziu9, simSettings);
    try {
      const initialPair = core.getSnapshots();
      const prevRef = initialPair.prev;
      const currRef = initialPair.curr;
      expect(prevRef.tick).toBe(0);
      expect(currRef.tick).toBe(0);

      const pair1 = core.step(makeCmd({ throttle: 0.5 }));
      expect(pair1.prev).toBe(prevRef);
      expect(pair1.curr).toBe(currRef);
      expect(pair1.prev.tick).toBe(0);
      expect(pair1.curr.tick).toBe(1);

      const pair2 = core.step(makeCmd({ throttle: 0.5 }), 2500);
      expect(pair2.prev).toBe(prevRef);
      expect(pair2.curr).toBe(currRef);
      expect(pair2.prev.tick).toBe(1);
      expect(pair2.curr.tick).toBe(2);
    } finally {
      core.dispose();
    }
  });
});
