import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type StopsConfig,
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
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
const polygonStops = validateStopsConfig(
  JSON.parse(readFileSync(join(root, 'configs/stops.json'), 'utf8'))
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

function makeStopsAt(stopZ: number, waiting = 8, alightRatio = 0): StopsConfig {
  return {
    id: 'unit-stops',
    passengerMassKgPerPerson: 75,
    boardingRatePerSec: 2,
    stops: [
      {
        id: 'stop_test',
        name: 'Тестовая',
        position: { x: 2.6, y: 0, z: stopZ },
        lengthM: 15,
        side: 'right',
        forwardYawRad: 0,
        waitingPassengers: waiting,
        alightRatio
      }
    ]
  };
}

describe('core/stops-doors (doors, stops, passengers, mass, rating)', () => {
  const frontBumperLocalZ = ziu9.dimensions.frontAxleZ - ziu9.dimensions.frontOverhang;

  it('rejects opening doors when moving, without handbrake, or outside stop zone', () => {
    // 1. Вне остановки (остановка далеко впереди на z = -60), стоим на ручнике -> отказ
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, polygonStops);
    try {
      const resOutside = core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' })).curr;
      expect(resOutside.doors.every((d) => d.openRatio === 0)).toBe(true);
      expect(resOutside.stopState.doorBlockReason).toContain('не на остановке');
      expect(
        resOutside.events.some(
          (e) => e.type === 'door_open_rejected' && e.reason.includes('не на остановке')
        )
      ).toBe(true);

      // 2. Без ручника на остановке -> отказ
      const coreAtStop = new SimulationCore(
        ziu9,
        simSettings,
        testWire,
        0,
        makeStopsAt(frontBumperLocalZ)
      );
      try {
        const resNoPark = coreAtStop.step(
          makeCmd({ handbrake: false, doorCommand: 'toggle' })
        ).curr;
        expect(resNoPark.doors.every((d) => d.openRatio === 0)).toBe(true);
        expect(resNoPark.stopState.doorBlockReason).toContain('нет ручника');

        // 3. На скорости -> отказ ('едем')
        for (let i = 0; i < 120; i++) {
          coreAtStop.step(makeCmd({ throttle: 0.9 }));
        }
        const resMoving = coreAtStop.step(
          makeCmd({ handbrake: true, doorCommand: 'toggle' })
        ).curr;
        expect(resMoving.doors.every((d) => d.openRatio === 0)).toBe(true);
        expect(resMoving.stopState.doorBlockReason).toContain('едем');
      } finally {
        coreAtStop.dispose();
      }
    } finally {
      core.dispose();
    }
  });

  it('blocks traction (doorInterlock) and applies penalty (-5) when throttling with open doors', () => {
    const core = new SimulationCore(
      ziu9,
      simSettings,
      testWire,
      0,
      makeStopsAt(frontBumperLocalZ, 4, 0)
    );
    try {
      // Открываем двери на остановке с затянутым ручником
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 120; i++) {
        core.step(makeCmd({ handbrake: true }));
      }

      const openSnap = core.getSnapshots().curr;
      expect(openSnap.doors[0]!.openRatio).toBeGreaterThan(0.5);
      expect(openSnap.stopState.doorInterlockActive).toBe(true);
      const ratingBefore = openSnap.stopState.ratingScore;

      // Отпускаем ручник и даём полный газ при открытых дверях -> тяги нет, штраф -5
      let penaltyEvent = false;
      for (let i = 0; i < 5; i++) {
        const { curr } = core.step(makeCmd({ throttle: 1, handbrake: false }));
        expect(curr.vehicle.motorTorqueNm).toBe(0);
        expect(curr.stopState.doorInterlockActive).toBe(true);
        if (curr.events.some((e) => e.type === 'door_traction_penalty')) {
          penaltyEvent = true;
        }
      }
      expect(penaltyEvent).toBe(true);
      expect(core.getSnapshots().curr.stopState.ratingScore).toBe(ratingBefore - 5);
    } finally {
      core.dispose();
    }
  });

  it('boards waiting passengers on open doors and increases passengerMassKg and passengersOnBoard', () => {
    const core = new SimulationCore(
      ziu9,
      simSettings,
      testWire,
      0,
      makeStopsAt(frontBumperLocalZ, 6, 0)
    );
    try {
      const startSnap = core.getSnapshots().curr;
      const startPassengers = startSnap.stopState.passengersOnBoard;
      const startMass = startSnap.stopState.passengerMassKg;
      expect(startPassengers).toBe(4);
      expect(startMass).toBe(300);

      // Открываем двери и ждём 5 секунд (хватит на открытие 1.6 с + посадку 6 чел. при 2 чел./с = 3 с)
      core.step(makeCmd({ handbrake: true, doorCommand: 'toggle' }));
      for (let i = 0; i < 600; i++) {
        core.step(makeCmd({ handbrake: true }));
      }

      const afterSnap = core.getSnapshots().curr;
      expect(afterSnap.stopState.passengersOnBoard).toBe(10);
      expect(afterSnap.stopState.waitingPassengers).toBe(0);
      expect(afterSnap.stopState.passengerMassKg).toBe(750);
    } finally {
      core.dispose();
    }
  });

  it('awards stop_perfect (+10) within ±0.3m, penalizes stop_missed (-20) beyond 1.0m, and handles early door close (-2)', () => {
    // 1. Идеальная остановка (< 0.3 м) + проверка раннего закрытия дверей (-2)
    const corePerfect = new SimulationCore(
      ziu9,
      simSettings,
      testWire,
      0,
      makeStopsAt(frontBumperLocalZ - 0.1, 10, 0)
    );
    try {
      const openTick = corePerfect.step(makeCmd({ handbrake: true, doorCommand: 'toggle' })).curr;
      expect(openTick.events.some((e) => e.type === 'stop_perfect')).toBe(true);
      expect(openTick.stopState.lastStopResult).toBe('perfect');
      expect(openTick.stopState.ratingScore).toBe(110);

      // Ждём 1.8 с, пока двери раскроются и начнётся посадка (10 ожидающих еще не успеют все зайти)
      for (let i = 0; i < 216; i++) {
        corePerfect.step(makeCmd({ handbrake: true }));
      }

      // Закрываем двери досрочно во время посадки -> isBlocked=true и -2 очка
      const closeTick = corePerfect.step(makeCmd({ handbrake: true, doorCommand: 'toggle' })).curr;
      expect(closeTick.events.some((e) => e.type === 'door_pinch_penalty')).toBe(true);
      expect(closeTick.doors[0]!.isBlocked).toBe(true);
      expect(closeTick.stopState.ratingScore).toBe(108);
    } finally {
      corePerfect.dispose();
    }

    // 2. Слишком большой недоезд (> 1.0 м) при открытии дверей -> stop_missed (-20)
    const coreBadStop = new SimulationCore(
      ziu9,
      simSettings,
      testWire,
      0,
      makeStopsAt(frontBumperLocalZ - 3.5, 4, 0)
    );
    try {
      const badTick = coreBadStop.step(makeCmd({ handbrake: true, doorCommand: 'toggle' })).curr;
      expect(badTick.events.some((e) => e.type === 'stop_missed')).toBe(true);
      expect(badTick.stopState.lastStopResult).toBe('missed');
      expect(badTick.stopState.ratingScore).toBe(80);
    } finally {
      coreBadStop.dispose();
    }
  });

  it('triggers stop_missed (-20) when driving completely past stop (rear bumper > +5m beyond sign) without opening doors', () => {
    // Остановка близко (знак на z = -12, платформа z ∈ [3 .. -12])
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, makeStopsAt(-12, 5, 0));
    try {
      let missedPassEvent = false;
      for (let i = 0; i < 900; i++) {
        const { curr } = core.step(makeCmd({ throttle: 0.7 }));
        for (const ev of curr.events) {
          if (ev.type === 'stop_missed' && ev.passedWithoutStopping) {
            missedPassEvent = true;
          }
        }
        if (missedPassEvent) break;
      }

      expect(missedPassEvent).toBe(true);
      expect(core.getSnapshots().curr.stopState.lastStopResult).toBe('missed');
      expect(core.getSnapshots().curr.stopState.ratingScore).toBe(80);
    } finally {
      core.dispose();
    }
  });
});
