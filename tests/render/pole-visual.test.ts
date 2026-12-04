import {
  POLE_DERAIL_ANIM_DURATION_S,
  POLE_STOWED_PITCH_RAD,
  PoleVisualAnimator
} from '@render/index';
import { describe, expect, it } from 'vitest';

describe('render/trolleybus/PoleVisualAnimator (15.4.3)', () => {
  it('pole visual animates from on_wire to dewired over 0.4s', () => {
    const animator = new PoleVisualAnimator();
    const initialOnWirePitch = 0.46;

    // 1. Начальное состояние on_wire при nowS = -0.1
    const p0 = animator.update('on_wire', initialOnWirePitch, -0.1);
    expect(p0).toBeCloseTo(initialOnWirePitch, 6);

    // 2. В момент nowS = 0 штанга переходит в dewired -> запуск 0.4s анимации
    const pStart = animator.update('dewired', 0.82, 0);
    expect(pStart).toBeCloseTo(initialOnWirePitch, 6);
    expect(animator.isAnimating()).toBe(true);

    // 3. Половина пути (nowS = 0.2): угол между исходным и stowed
    const pMid = animator.update('dewired', 0.82, POLE_DERAIL_ANIM_DURATION_S * 0.5);
    expect(pMid).toBeGreaterThan(POLE_STOWED_PITCH_RAD);
    expect(pMid).toBeLessThan(initialOnWirePitch);

    // 4. К nowS = 0.4 угол достиг stowed-угла (±0.02 рад)
    const pEnd = animator.update('dewired', 0.82, POLE_DERAIL_ANIM_DURATION_S);
    expect(Math.abs(pEnd - POLE_STOWED_PITCH_RAD)).toBeLessThanOrEqual(0.02);
    expect(animator.isAnimating()).toBe(false);
  });

  it('pole visual does not animate on ok', () => {
    const animator = new PoleVisualAnimator();
    const onWirePitch = 0.46;

    const p0 = animator.update('on_wire', onWirePitch, 0);
    const p1 = animator.update('on_wire', onWirePitch, 0.2);
    const p2 = animator.update('on_wire', onWirePitch, 0.4);

    expect(animator.isAnimating()).toBe(false);
    expect(p0).toBeCloseTo(onWirePitch, 6);
    expect(p1).toBeCloseTo(onWirePitch, 6);
    expect(p2).toBeCloseTo(onWirePitch, 6);
  });
});
