import type { RawPlayerInput } from './types';

export interface InputSmootherConfig {
  /** Скорость плавного нажатия педали газа (1/с для lerp). */
  readonly throttleRiseFactor: number;
  /** Скорость отпускания педали газа. */
  readonly throttleFallFactor: number;
  /** Скорость плавного нажатия тормоза. */
  readonly brakeRiseFactor: number;
  /** Скорость отпускания тормоза. */
  readonly brakeFallFactor: number;
  /** Скорость поворота руля при удержании клавиши. */
  readonly steerTurnFactor: number;
  /** Скорость плавного самовозврата руля в центр при отпускании. */
  readonly steerReturnFactor: number;
}

export const DEFAULT_INPUT_SMOOTHER_CONFIG: InputSmootherConfig = {
  throttleRiseFactor: 4.5,
  throttleFallFactor: 7.5,
  brakeRiseFactor: 7.0,
  brakeFallFactor: 9.0,
  steerTurnFactor: 4.8,
  steerReturnFactor: 6.2
};

export interface SmoothedAxesState {
  readonly steer: number;
  readonly throttle: number;
  readonly brake: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Чистая функция сглаживания осей газа, тормоза и руля с плавным самовозвратом руля.
 */
export function smoothRawAxes(
  current: SmoothedAxesState,
  target: SmoothedAxesState,
  dtSec: number,
  config: InputSmootherConfig = DEFAULT_INPUT_SMOOTHER_CONFIG
): SmoothedAxesState {
  const safeDt = Math.max(0, Math.min(0.2, dtSec));
  if (safeDt === 0) return current;

  const targetThrottle = clamp(target.throttle, 0, 1);
  const targetBrake = clamp(target.brake, 0, 1);
  const targetSteer = clamp(target.steer, -1, 1);

  const throttleFactor =
    targetThrottle >= current.throttle ? config.throttleRiseFactor : config.throttleFallFactor;
  const brakeFactor =
    targetBrake >= current.brake ? config.brakeRiseFactor : config.brakeFallFactor;
  const steerFactor =
    Math.abs(targetSteer) < 0.01 ? config.steerReturnFactor : config.steerTurnFactor;

  let nextThrottle = lerp(current.throttle, targetThrottle, clamp(safeDt * throttleFactor, 0, 1));
  let nextBrake = lerp(current.brake, targetBrake, clamp(safeDt * brakeFactor, 0, 1));
  let nextSteer = lerp(current.steer, targetSteer, clamp(safeDt * steerFactor, 0, 1));

  if (targetThrottle === 0 && nextThrottle < 0.002) nextThrottle = 0;
  if (targetBrake === 0 && nextBrake < 0.002) nextBrake = 0;
  if (Math.abs(targetSteer) < 0.001 && Math.abs(nextSteer) < 0.002) nextSteer = 0;

  return {
    steer: clamp(nextSteer, -1, 1),
    throttle: clamp(nextThrottle, 0, 1),
    brake: clamp(nextBrake, 0, 1)
  };
}

/**
 * Сглаживатель ввода (Input Smoothing) для клавиатуры и гибридного управления.
 */
export class InputSmoother {
  private state: SmoothedAxesState = { steer: 0, throttle: 0, brake: 0 };
  private readonly config: InputSmootherConfig;

  public constructor(config: InputSmootherConfig = DEFAULT_INPUT_SMOOTHER_CONFIG) {
    this.config = config;
  }

  public reset(): void {
    this.state = { steer: 0, throttle: 0, brake: 0 };
  }

  public getState(): SmoothedAxesState {
    return this.state;
  }

  public step(target: RawPlayerInput, dtSec: number): RawPlayerInput {
    this.state = smoothRawAxes(this.state, target, dtSec, this.config);
    return {
      ...target,
      steer: this.state.steer,
      throttle: this.state.throttle,
      brake: this.state.brake
    };
  }
}
