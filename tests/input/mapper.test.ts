import { KeyboardInputSource, mapRawInputToSimCommand, type RawPlayerInput } from '@input/index';
import { describe, expect, it } from 'vitest';

function makeRaw(overrides: Partial<RawPlayerInput> = {}): RawPlayerInput {
  return {
    steer: 0,
    throttle: 0,
    brake: 0,
    reverseGear: false,
    handbrake: false,
    doorCommand: 'none',
    reattachPoles: false,
    lowerPoles: false,
    ...overrides
  };
}

describe('input/mapper (single steer sign inversion)', () => {
  it('maps raw.steer = -1 (left) to SimControlCommand.steerNorm = +1 (+Δyaw)', () => {
    const cmd = mapRawInputToSimCommand(makeRaw({ steer: -1 }));
    expect(cmd.steerNorm).toBe(1);
  });

  it('maps raw.steer = +1 (right) to SimControlCommand.steerNorm = -1 (-Δyaw)', () => {
    const cmd = mapRawInputToSimCommand(makeRaw({ steer: 1 }));
    expect(cmd.steerNorm).toBe(-1);
  });

  it('clamps out-of-range steer, throttle and brake values', () => {
    const cmd = mapRawInputToSimCommand(
      makeRaw({ steer: -3.5, throttle: 2.0, brake: -0.5 })
    );
    expect(cmd.steerNorm).toBe(1);
    expect(cmd.throttle).toBe(1);
    expect(cmd.brake).toBe(0);
  });

  it('maps KeyboardInputSource KeyA (left) -> raw -1 -> core steerNorm +1', () => {
    const kb = new KeyboardInputSource();
    kb.onKeyDown('KeyA');
    kb.onKeyDown('KeyW');

    const raw = kb.sample();
    expect(raw.steer).toBe(-1);
    expect(raw.throttle).toBe(1);

    const cmd = mapRawInputToSimCommand(raw);
    expect(cmd.steerNorm).toBe(1);
    expect(cmd.throttle).toBe(1);
  });
});
