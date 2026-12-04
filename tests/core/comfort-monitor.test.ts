import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type StopsConfig,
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

function makeDistantStops(): StopsConfig {
  return {
    id: 'comfort-stops',
    passengerMassKgPerPerson: 75,
    boardingRatePerSec: 2,
    stops: [
      {
        id: 'stop_far',
        name: 'Дальняя',
        position: { x: 2.6, y: 0, z: -240 },
        lengthM: 15,
        side: 'right',
        forwardYawRad: 0,
        waitingPassengers: 4,
        alightRatio: 0
      }
    ]
  };
}

describe('core/comfort-monitor (jolt filtering, empty cabin exemption, alerts, dewire penalty)', () => {
  it('does not trigger false passenger_jolt when starting from standstill with analog throttle ramp', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, makeDistantStops());
    try {
      // Старт с места с плавным ростом газа 0 -> 1 за 0.8 с и дальнейшим разгоном
      for (let i = 0; i < 360; i++) {
        const ramp = Math.min(1, i / 96);
        core.step(makeCmd({ throttle: ramp }));
      }
      const snap = core.getSnapshots().curr;
      expect(snap.stopState.passengersOnBoard).toBe(4);
      expect(snap.vehicle.forwardSpeedMps).toBeGreaterThan(3);
      expect(snap.comfort.joltCount).toBe(0);
      expect(snap.comfort.comfortPenaltyTotal).toBe(0);
      expect(snap.stopState.ratingScore).toBe(100);
    } finally {
      core.dispose();
    }
  });

  it('keeps joltCount = 0 and comfortIndex = 100 during smooth acceleration and straight cruising', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, makeDistantStops());
    try {
      // Плавный разгон (throttle 0.35) и равномерное движение по прямой 5 секунд.
      for (let i = 0; i < 600; i++) {
        core.step(makeCmd({ throttle: i < 240 ? 0.35 : 0.12 }));
      }
      const snap = core.getSnapshots().curr;
      expect(snap.comfort.joltCount).toBe(0);
      expect(snap.comfort.comfortIndex).toBe(100);
      expect(snap.comfort.lastAlertMessage).toBeNull();
      expect(snap.stopState.ratingScore).toBe(100);
    } finally {
      core.dispose();
    }
  });

  it('triggers passenger_jolt, applies penalty (-5), shows alert briefly and clears it after ~1.8s when passengers are on board', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, makeDistantStops());
    try {
      // Разгон до высокой скорости плавно, чтобы до торможения не было рывков.
      for (let i = 0; i < 420; i++) {
        core.step(makeCmd({ throttle: 0.45 }));
      }
      const beforeBrake = core.getSnapshots().curr;
      expect(beforeBrake.stopState.passengersOnBoard).toBe(4);
      const ratingBefore = beforeBrake.stopState.ratingScore;

      // Экстренное торможение в пол (brake = 1.0 + handbrake).
      let joltEvents = 0;
      let alertSeen: string | null = null;
      for (let i = 0; i < 180; i++) {
        const { curr } = core.step(makeCmd({ brake: 1.0, handbrake: true }));
        for (const ev of curr.events) {
          if (ev.type === 'passenger_jolt') {
            joltEvents += 1;
          }
        }
        if (curr.comfort.lastAlertMessage) {
          alertSeen = curr.comfort.lastAlertMessage;
        }
      }

      const afterBrake = core.getSnapshots().curr;
      expect(joltEvents).toBeGreaterThanOrEqual(1);
      expect(afterBrake.comfort.joltCount).toBeGreaterThanOrEqual(1);
      expect(afterBrake.comfort.comfortIndex).toBeLessThan(100);
      expect(afterBrake.stopState.ratingScore).toBe(
        Math.max(0, ratingBefore - joltEvents * simSettings.scoring.passengerJoltPenalty)
      );
      expect(alertSeen).not.toBeNull();

      // Ждём 2.2 секунды на месте — баннер должен автоматически скрыться.
      for (let i = 0; i < 270; i++) {
        core.step(makeCmd({ handbrake: true }));
      }
      expect(core.getSnapshots().curr.comfort.lastAlertMessage).toBeNull();
    } finally {
      core.dispose();
    }
  });

  it('does not penalize or fire passenger_jolt when cabin is empty (passengersOnBoard = 0)', () => {
    // Без stopsCfg: passengersOnBoard = 0 (пустой салон).
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      for (let i = 0; i < 360; i++) {
        core.step(makeCmd({ throttle: 1.0 }));
      }
      let joltEvents = 0;
      for (let i = 0; i < 180; i++) {
        const { curr } = core.step(makeCmd({ brake: 1.0, handbrake: true, steerNorm: 1.0 }));
        if (curr.events.some((e) => e.type === 'passenger_jolt')) {
          joltEvents += 1;
        }
      }
      const snap = core.getSnapshots().curr;
      expect(snap.stopState.passengersOnBoard).toBe(0);
      expect(joltEvents).toBe(0);
      expect(snap.comfort.joltCount).toBe(0);
      expect(snap.comfort.comfortPenaltyTotal).toBe(0);
      expect(snap.stopState.ratingScore).toBe(100);
    } finally {
      core.dispose();
    }
  });

  it('detects lateral jolt on sharp high-speed turn and applies poleDewirePenalty clamped >= 0', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, makeDistantStops());
    try {
      for (let i = 0; i < 420; i++) {
        core.step(makeCmd({ throttle: 0.5 }));
      }

      let lateralJoltSeen = false;
      let dewireSeen = false;
      // Резко выкручиваем руль влево на высокой скорости -> боковой толчок + сход штанг.
      for (let i = 0; i < 300; i++) {
        const { curr } = core.step(makeCmd({ throttle: 0.4, steerNorm: -1.0 }));
        for (const ev of curr.events) {
          if (ev.type === 'passenger_jolt' && ev.direction === 'lateral') {
            lateralJoltSeen = true;
          }
          if (ev.type === 'pole_dewired') {
            dewireSeen = true;
          }
        }
      }

      const snap = core.getSnapshots().curr;
      expect(lateralJoltSeen).toBe(true);
      expect(dewireSeen).toBe(true);
      expect(snap.comfort.hardTurnCount).toBeGreaterThanOrEqual(1);
      expect(snap.stopState.ratingScore).toBeGreaterThanOrEqual(0);
      expect(snap.stopState.ratingScore).toBeLessThan(100);
    } finally {
      core.dispose();
    }
  });
});
