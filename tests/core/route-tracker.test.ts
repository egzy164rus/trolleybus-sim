import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type RouteConfig,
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

describe('core/route-tracker (schedule, progress, terminal completion, grading)', () => {
  const frontBumperLocalZ = ziu9.dimensions.frontAxleZ - ziu9.dimensions.frontOverhang;

  it('tracks route progress, advances stop index, and completes on terminal stop door close with grade A', () => {
    const stopsCfg: StopsConfig = {
      id: 'mini-stops',
      passengerMassKgPerPerson: 75,
      boardingRatePerSec: 4,
      stops: [
        {
          id: 'stop_a',
          name: 'Начальная',
          position: { x: 2.6, y: 0, z: frontBumperLocalZ - 0.1 },
          lengthM: 15,
          side: 'right',
          forwardYawRad: 0,
          waitingPassengers: 4,
          alightRatio: 0
        },
        {
          id: 'stop_term',
          name: 'Конечная',
          position: { x: 2.6, y: 0, z: frontBumperLocalZ - 26 },
          lengthM: 15,
          side: 'right',
          forwardYawRad: 0,
          waitingPassengers: 0,
          alightRatio: 1
        }
      ]
    };
    const routeCfg: RouteConfig = {
      id: 'mini-route',
      name: 'Мини-маршрут',
      terminalStopId: 'stop_term',
      stops: [
        { stopId: 'stop_a', scheduledTimeSec: 10, toleranceSec: 5 },
        { stopId: 'stop_term', scheduledTimeSec: 30, toleranceSec: 10 }
      ]
    };

    const core = new SimulationCore(ziu9, simSettings, testWire, 0, stopsCfg, routeCfg);
    try {
      const initRoute = core.getSnapshots().curr.route;
      expect(initRoute.status).toBe('active');
      expect(initRoute.totalStops).toBe(2);
      expect(initRoute.nextStopId).toBe('stop_a');

      // 1. Открываем двери на stop_a, ждём посадку 4 чел., закрываем двери.
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 360; i++) {
        core.step(makeCmd({ handbrake: true }));
      }
      expect(core.getSnapshots().curr.stopState.passengersOnBoard).toBe(8);
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 240; i++) {
        core.step(makeCmd({ handbrake: true }));
      }

      const afterFirst = core.getSnapshots().curr.route;
      expect(afterFirst.currentStopIndex).toBe(1);
      expect(afterFirst.nextStopId).toBe('stop_term');
      expect(afterFirst.stopsPerfect).toBe(1);
      expect(afterFirst.totalPassengersServed).toBe(8);

      // 2. Подъезжаем ~26 м к конечной stop_term (плавное дотормаживание до ±0.2 м от стоп-линии).
      for (let i = 0; i < 1500; i++) {
        const snap = core.getSnapshots().curr;
        const bumperZ = snap.vehicle.position.z + frontBumperLocalZ;
        const dist = bumperZ - (frontBumperLocalZ - 26);
        const speed = snap.vehicle.forwardSpeedMps;
        if (dist <= 0.2 && Math.abs(speed) < 0.05) {
          break;
        }
        if (dist > 3.5) {
          core.step(makeCmd({ throttle: speed < 5 ? 0.45 : 0 }));
        } else if (dist > 0.22) {
          core.step(makeCmd({ throttle: speed < 1.0 ? 0.2 : 0, brake: speed > 1.4 ? 0.6 : 0 }));
        } else {
          core.step(makeCmd({ brake: 1.0, handbrake: true }));
        }
      }
      // Убедимся в полной остановке на ручнике.
      for (let i = 0; i < 120; i++) {
        core.step(makeCmd({ brake: 1.0, handbrake: true }));
      }

      // Открываем двери на конечной, высаживаем всех 8 пассажиров, закрываем двери.
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 480; i++) {
        core.step(makeCmd({ handbrake: true }));
      }
      expect(core.getSnapshots().curr.stopState.passengersOnBoard).toBe(0);

      let completedEvent = false;
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 240; i++) {
        const { curr } = core.step(makeCmd({ handbrake: true }));
        if (curr.events.some((e) => e.type === 'route_completed')) {
          completedEvent = true;
        }
        if (completedEvent) break;
      }

      const finalSnap = core.getSnapshots().curr;
      expect(completedEvent).toBe(true);
      expect(finalSnap.route.status).toBe('completed');
      expect(finalSnap.route.finalGrade).toBe('A');
      expect(finalSnap.route.dewireCount).toBe(0);
      expect(finalSnap.route.stopsMissed).toBe(0);
    } finally {
      core.dispose();
    }
  });

  it('lowers finalGrade when stops are missed before reaching terminal', () => {
    const stopsCfg: StopsConfig = {
      id: 'penalty-stops',
      passengerMassKgPerPerson: 75,
      boardingRatePerSec: 4,
      stops: [
        {
          id: 'stop_skip',
          name: 'Пропущенная',
          position: { x: 2.6, y: 0, z: -12 },
          lengthM: 12,
          side: 'right',
          forwardYawRad: 0,
          waitingPassengers: 2,
          alightRatio: 0
        },
        {
          id: 'stop_term',
          name: 'Конечная',
          position: { x: 2.6, y: 0, z: -36 },
          lengthM: 15,
          side: 'right',
          forwardYawRad: 0,
          waitingPassengers: 0,
          alightRatio: 1
        }
      ]
    };
    const routeCfg: RouteConfig = {
      id: 'penalty-route',
      name: 'Штрафной тест',
      terminalStopId: 'stop_term',
      stops: [
        { stopId: 'stop_skip', scheduledTimeSec: 5, toleranceSec: 5 },
        { stopId: 'stop_term', scheduledTimeSec: 25, toleranceSec: 10 }
      ]
    };

    const core = new SimulationCore(ziu9, simSettings, testWire, 0, stopsCfg, routeCfg);
    try {
      // Пролетаем stop_skip без остановки и тормозим на stop_term (z = -36).
      for (let i = 0; i < 1200; i++) {
        const snap = core.getSnapshots().curr;
        const bumperZ = snap.vehicle.position.z + frontBumperLocalZ;
        const distToTerm = bumperZ - -36;
        if (distToTerm <= 0.4 && Math.abs(snap.vehicle.forwardSpeedMps) < 0.08) {
          break;
        }
        if (distToTerm > 5) {
          core.step(makeCmd({ throttle: 0.65 }));
        } else {
          core.step(makeCmd({ brake: 1.0, handbrake: true }));
        }
      }
      for (let i = 0; i < 120; i++) {
        core.step(makeCmd({ brake: 1.0, handbrake: true }));
      }

      expect(core.getSnapshots().curr.route.stopsMissed).toBe(1);

      // Обслуживаем конечную.
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 420; i++) {
        core.step(makeCmd({ handbrake: true }));
      }
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 240; i++) {
        const { curr } = core.step(makeCmd({ handbrake: true }));
        if (curr.route.status === 'completed') break;
      }

      const finalRoute = core.getSnapshots().curr.route;
      expect(finalRoute.status).toBe('completed');
      expect(finalRoute.stopsMissed).toBeGreaterThanOrEqual(1);
      expect(finalRoute.finalGrade).not.toBe('A');
    } finally {
      core.dispose();
    }
  });
});
