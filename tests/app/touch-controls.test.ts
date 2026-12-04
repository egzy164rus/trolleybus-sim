import { computeSteerFromWheelAngle, shortestAngleDeltaRad } from '@app/input/touch-controls';
import { mapRawInputToSimCommand } from '@input/index';
import { describe, expect, it } from 'vitest';

describe('app/touch-controls (Sinara virtual steering wheel math)', () => {
  it('applies central deadzone (±6 deg) and maps ±120 deg to [-1 .. +1]', () => {
    expect(computeSteerFromWheelAngle(0)).toBe(0);
    expect(computeSteerFromWheelAngle(5.5)).toBe(0);
    expect(computeSteerFromWheelAngle(-6)).toBe(0);

    // Отрицательный угол -> влево (raw.steer < 0), положительный -> вправо (raw.steer > 0)
    expect(computeSteerFromWheelAngle(-120)).toBe(-1);
    expect(computeSteerFromWheelAngle(-200)).toBe(-1);
    expect(computeSteerFromWheelAngle(120)).toBe(1);
    expect(computeSteerFromWheelAngle(180)).toBe(1);

    const midRight = computeSteerFromWheelAngle(63); // половина от (6..120) = 57/114 = 0.5
    expect(midRight).toBeCloseTo(0.5, 4);

    // Проверка согласования с единственной инверсией в mapRawInputToSimCommand
    const leftCmd = mapRawInputToSimCommand({
      steer: computeSteerFromWheelAngle(-120),
      throttle: 1,
      brake: 0,
      reverseGear: false,
      handbrake: false,
      doorCommand: 'none',
      reattachPoles: false,
      lowerPoles: false
    });
    expect(leftCmd.steerNorm).toBe(1); // +1 влево (+Δyaw) в core
  });

  it('computes shortest angle delta cleanly across ±PI wraparound', () => {
    const prev = Math.PI - 0.1;
    const curr = -Math.PI + 0.1;
    const delta = shortestAngleDeltaRad(prev, curr);
    expect(delta).toBeCloseTo(0.2, 5);

    const deltaBack = shortestAngleDeltaRad(curr, prev);
    expect(deltaBack).toBeCloseTo(-0.2, 5);
  });
});
