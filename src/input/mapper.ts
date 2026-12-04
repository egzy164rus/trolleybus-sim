import type { SimControlCommand } from '@shared/index';
import type { RawPlayerInput } from './types';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Единственная точка преобразования знака руля на границе input -> core:
 * - RawPlayerInput.steer: -1 = влево, +1 = вправо (человеческая логика).
 * - SimControlCommand.steerNorm: +1 = влево (+Δyaw, против часовой стрелки сверху), -1 = вправо.
 * Инверсия выполняется РОВНО один раз здесь.
 */
export function mapRawInputToSimCommand(raw: RawPlayerInput): SimControlCommand {
  const clampedSteer = clamp(raw.steer, -1, 1);
  // Преобразуем человеческий знак (-1 влево / +1 вправо) в правую систему core (+1 влево / -1 вправо).
  const steerNorm = clampedSteer === 0 ? 0 : -clampedSteer;

  return {
    throttle: clamp(raw.throttle, 0, 1),
    brake: clamp(raw.brake, 0, 1),
    steerNorm,
    reverseGear: raw.reverseGear,
    handbrake: raw.handbrake,
    doorCommand: raw.doorCommand,
    reattachPoles: raw.reattachPoles,
    lowerPoles: raw.lowerPoles
  };
}
