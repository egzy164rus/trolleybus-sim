export interface GameLoopCallbacks {
  readonly onStep: () => void;
  readonly onRender: (alpha: number) => void;
}

/**
 * Фиксированный игровой цикл с аккумулятором времени.
 * Вычисляет alpha = accumulator / fixedDtSec ∈ [0, 1) и передаёт в render отдельно от snapshot-buffer.
 */
export class GameLoop {
  private readonly fixedDtSec: number;
  private readonly maxFrameDeltaSec: number;
  private readonly callbacks: GameLoopCallbacks;

  private accumulatorSec = 0;
  private lastTimeMs: number | null = null;
  private rafId: number | null = null;
  private running = false;

  public constructor(
    fixedDtSec: number,
    maxFrameDeltaSec: number,
    callbacks: GameLoopCallbacks
  ) {
    this.fixedDtSec = fixedDtSec;
    this.maxFrameDeltaSec = maxFrameDeltaSec;
    this.callbacks = callbacks;
  }

  public getAlpha(): number {
    return this.accumulatorSec / this.fixedDtSec;
  }

  public tickFrame(nowMs: number): { readonly steps: number; readonly alpha: number } {
    if (this.lastTimeMs === null) {
      this.lastTimeMs = nowMs;
      const alpha = this.getAlpha();
      this.callbacks.onRender(alpha);
      return { steps: 0, alpha };
    }

    const rawDeltaSec = (nowMs - this.lastTimeMs) * 0.001;
    this.lastTimeMs = nowMs;

    const clampedDeltaSec = Math.max(0, Math.min(rawDeltaSec, this.maxFrameDeltaSec));
    this.accumulatorSec += clampedDeltaSec;

    let steps = 0;
    while (this.accumulatorSec >= this.fixedDtSec) {
      this.callbacks.onStep();
      this.accumulatorSec -= this.fixedDtSec;
      steps++;
    }

    const alpha = this.accumulatorSec / this.fixedDtSec;
    this.callbacks.onRender(alpha);
    return { steps, alpha };
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimeMs = null;

    const frame = (nowMs: number): void => {
      if (!this.running) return;
      this.tickFrame(nowMs);
      this.rafId = window.requestAnimationFrame(frame);
    };

    this.rafId = window.requestAnimationFrame(frame);
  }

  public stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.lastTimeMs = null;
  }

  public resetAccumulator(): void {
    this.accumulatorSec = 0;
    this.lastTimeMs = null;
  }
}
