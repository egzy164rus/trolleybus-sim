import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type CatenaryConfig,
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

function makeNearSwitchCatenary(branchSides?: readonly ('left' | 'right')[]): CatenaryConfig {
  return {
    id: 'near-switch-current-test',
    nominalWireHeightM: 5.7,
    defaultWireSpacingM: 0.6,
    zigzagAmplitudeM: 0,
    zigzagPeriodM: 0,
    segments: [
      {
        id: 'approach',
        start: { x: 0, y: 5.7, z: 15 },
        end: { x: 0, y: 5.7, z: -15 },
        wireSpacingM: 0.6,
        zigzagAmplitudeM: 0,
        zigzagPeriodM: 0
      }
    ],
    switches: [
      {
        id: 'sw_right_01',
        switchMode: 'currentDraw',
        branchSide: 'right',
        inputNode: { x: 0, y: 5.7, z: -15 },
        splitNode: { x: 0, y: 5.7, z: -25 },
        mainBranchEnd: { x: 0, y: 5.7, z: -85 },
        branchEnd: { x: 18, y: 5.7, z: -70 },
        wireSpacingM: 0.6,
        maxPassSpeedKmh: 20,
        lateralSelectThresholdM: 0.45,
        ...(branchSides ? { branchSides } : {})
      }
    ]
  };
}

function steerTowardLine(
  posX: number,
  targetX: number,
  yawRad: number,
  targetYawRad: number
): number {
  const crossTrackErr = posX - targetX;
  const headingErr = targetYawRad - yawRad;
  const raw = crossTrackErr * 0.28 + headingErr * 1.4;
  return Math.max(-1, Math.min(1, raw));
}

describe('core/switches (currentDraw mode: gas=main, coast=branch, anti-mirroring)', () => {
  it('selects main branch (neutral yellow marker) when driving straight with throttle > 0.1', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire);
    try {
      let passEvent: { switchId: string; selectedBranch: string; success: boolean } | null = null;
      let sawNeutralPreviewInZone = false;

      for (let i = 0; i < 4200; i++) {
        const curr0 = core.getSnapshots().curr;
        const speed = curr0.vehicle.forwardSpeedMps;
        const throttle = speed < 10 ? 0.75 : 0.25; // всегда > 0.1
        const steerNorm = steerTowardLine(curr0.vehicle.position.x, 0, curr0.vehicle.yawRad, 0);
        const { curr } = core.step(makeCmd({ throttle, steerNorm }));

        if (curr.switches[0]?.inApproachZone && curr.switches[0]?.previewDirection === 'neutral') {
          sawNeutralPreviewInZone = true;
        }
        expect(curr.events.some((e) => e.type === 'pole_dewired')).toBe(false);
        for (const ev of curr.events) {
          if (ev.type === 'switch_passed') {
            passEvent = ev;
          }
        }
        if (passEvent) break;
      }

      expect(sawNeutralPreviewInZone).toBe(true);
      expect(passEvent).not.toBeNull();
      expect(passEvent?.switchId).toBe('sw_right_01');
      expect(passEvent?.selectedBranch).toBe('main');
      expect(passEvent?.success).toBe(true);

      const final = core.getSnapshots().curr;
      expect(final.poles[0].contactState).toBe('on_wire');
      expect(final.poles[1].contactState).toBe('on_wire');
      expect(final.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });

  it('selects right branch (orange marker) when coasting with throttle = 0 before splitNode and follows branchEnd', () => {
    const cfg = makeNearSwitchCatenary();
    const core = new SimulationCore(ziu9, simSettings, cfg);
    try {
      const branchYaw = -Math.atan2(18, 45); // вправо (-yaw)
      let passEvent: { switchId: string; selectedBranch: string; success: boolean } | null = null;
      let sawRightPreview = false;

      for (let i = 0; i < 2400; i++) {
        const snap = core.getSnapshots().curr;
        const px = snap.vehicle.position.x;
        const pz = snap.vehicle.position.z;
        const yaw = snap.vehicle.yawRad;
        const speed = snap.vehicle.forwardSpeedMps;

        if (snap.switches[0]?.inApproachZone && snap.switches[0]?.previewDirection === 'right') {
          sawRightPreview = true;
        }

        // Разгоняемся на старте (pz > -14), в зоне стрелки (pz ∈ [-14..-30]) отпускаем газ (throttle = 0)!
        let throttle = 0;
        if (pz > -14) {
          throttle = speed < 7 ? 0.8 : 0.2;
        } else if (pz < -32 && speed < 5) {
          // После фиксации стрелки и прохода splitNode можно снова слегка поддать газ на ветке
          throttle = 0.4;
        }

        let targetX = 0;
        let targetYaw = 0;
        if (pz < -25) {
          targetX = Math.max(0, -25 - pz) * (18 / 45);
          targetYaw = branchYaw;
        }

        const steerNorm = steerTowardLine(px, targetX, yaw, targetYaw);
        const { curr } = core.step(makeCmd({ throttle, steerNorm }));

        expect(curr.events.some((e) => e.type === 'pole_dewired')).toBe(false);
        for (const ev of curr.events) {
          if (ev.type === 'switch_passed') {
            passEvent = ev;
          }
        }
        if (passEvent) break;
      }

      expect(sawRightPreview).toBe(true);
      expect(passEvent).not.toBeNull();
      expect(passEvent?.selectedBranch).toBe('branch');
      expect(passEvent?.success).toBe(true);

      const final = core.getSnapshots().curr;
      expect(final.vehicle.position.x).toBeGreaterThan(5);
      expect(final.poles[0].contactState).toBe('on_wire');
      expect(final.poles[1].contactState).toBe('on_wire');
      expect(final.vehicle.hasTractionPower).toBe(true);
    } finally {
      core.dispose();
    }
  });

  it('dewires with wrong_switch_direction when coasting into branch selection (throttle=0) and then accelerating straight', () => {
    const cfg = makeNearSwitchCatenary();
    const core = new SimulationCore(ziu9, simSettings, cfg);
    try {
      const dewiredReasons: string[] = [];
      let failEvent: { switchId: string; selectedBranch: string; success: boolean } | null = null;

      for (let i = 0; i < 2000; i++) {
        const snap = core.getSnapshots().curr;
        const px = snap.vehicle.position.x;
        const pz = snap.vehicle.position.z;
        const yaw = snap.vehicle.yawRad;
        const speed = snap.vehicle.forwardSpeedMps;

        // До z=-14 разгоняемся, на z ∈ [-14..-28] едем накатом (throttle=0 -> стрелка уходит вправо),
        // затем после z=-28 жмем газ (throttle=0.8) и едем прямо (X=0)!
        let throttle = 0;
        if (pz > -14) {
          throttle = speed < 7 ? 0.8 : 0.2;
        } else if (pz < -28) {
          throttle = 0.8;
        }

        const steerNorm = steerTowardLine(px, 0, yaw, 0);
        const { curr } = core.step(makeCmd({ throttle, steerNorm }));

        for (const ev of curr.events) {
          if (ev.type === 'pole_dewired') {
            dewiredReasons.push(ev.reason);
          } else if (ev.type === 'switch_passed') {
            failEvent = ev;
          }
        }

        if (dewiredReasons.length >= 2 && failEvent) break;
      }

      expect(dewiredReasons.length).toBeGreaterThanOrEqual(1);
      expect(dewiredReasons).toContain('wrong_switch_direction');
      expect(failEvent).not.toBeNull();
      expect(failEvent?.selectedBranch).toBe('branch');
      expect(failEvent?.success).toBe(false);
      expect(core.getSnapshots().curr.vehicle.hasTractionPower).toBe(false);
    } finally {
      core.dispose();
    }
  });

  it('handles single-wire switch branch (branchSides=["right"]) in currentDraw mode without crashing', () => {
    const cfg = makeNearSwitchCatenary(['right']);
    const core = new SimulationCore(ziu9, simSettings, cfg);
    try {
      const branchYaw = -Math.atan2(18, 45);
      let leftDewired = false;

      for (let i = 0; i < 1800; i++) {
        const snap = core.getSnapshots().curr;
        const px = snap.vehicle.position.x;
        const pz = snap.vehicle.position.z;
        const yaw = snap.vehicle.yawRad;
        const speed = snap.vehicle.forwardSpeedMps;

        let throttle = 0;
        if (pz > -14) {
          throttle = speed < 7 ? 0.8 : 0.2;
        }

        let targetX = 0;
        let targetYaw = 0;
        if (pz < -25) {
          targetX = Math.max(0, -25 - pz) * (18 / 45);
          targetYaw = branchYaw;
        }

        const steerNorm = steerTowardLine(px, targetX, yaw, targetYaw);
        const { curr } = core.step(makeCmd({ throttle, steerNorm }));

        if (curr.poles[0].contactState === 'dewired') {
          leftDewired = true;
          expect(curr.poles[1].contactState).toBe('on_wire');
          expect(curr.vehicle.hasTractionPower).toBe(false);
          break;
        }
      }

      expect(leftDewired).toBe(true);
    } finally {
      core.dispose();
    }
  });
});
