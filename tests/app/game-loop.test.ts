import { GameLoop } from '@app/game-loop';
import { describe, expect, it } from 'vitest';

describe('app/game-loop (fixed timestep & alpha interpolation)', () => {
  it('runs exact fixed steps and computes alpha = accumulator / fixedDtSec', () => {
    const fixedDt = 1 / 120; // ~8.333 ms
    let steps = 0;
    let lastAlpha = -1;

    const loop = new GameLoop(fixedDt, 0.05, {
      onStep: () => {
        steps++;
      },
      onRender: (alpha) => {
        lastAlpha = alpha;
      }
    });

    // Первый кадр инициализирует lastTimeMs (0 шагов, alpha = 0).
    const f0 = loop.tickFrame(1000);
    expect(f0.steps).toBe(0);
    expect(f0.alpha).toBe(0);

    // Через 10 мс: 1 шаг (8.333 мс), остаток 1.667 мс => alpha ≈ 0.2.
    const f1 = loop.tickFrame(1010);
    expect(f1.steps).toBe(1);
    expect(steps).toBe(1);
    expect(lastAlpha).toBeCloseTo((0.01 - fixedDt) / fixedDt, 5);
    expect(f1.alpha).toBeGreaterThanOrEqual(0);
    expect(f1.alpha).toBeLessThan(1);
  });

  it('clamps frame delta to maxFrameDeltaSec against spiral of death', () => {
    const fixedDt = 1 / 120;
    const maxDelta = 0.05; // Максимум 6 шагов по 1/120 с за кадр.
    let steps = 0;

    const loop = new GameLoop(fixedDt, maxDelta, {
      onStep: () => {
        steps++;
      },
      onRender: () => {}
    });

    loop.tickFrame(0);
    // Имитируем сворачивание вкладки на 5 секунд.
    const f = loop.tickFrame(5000);
    expect(f.steps).toBe(6);
    expect(steps).toBe(6);
  });
});
