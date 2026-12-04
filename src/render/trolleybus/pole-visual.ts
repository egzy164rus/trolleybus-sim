import type { PoleContactState } from '@shared/index';

export const POLE_DERAIL_ANIM_DURATION_S = 0.4;
export const POLE_STOWED_PITCH_RAD = 0.04;

type PoleAnimMode = 'none' | 'derail' | 'reattach';

/**
 * Визуальный аниматор одной штанги токоприёмника (только слой render, физика остаётся в core).
 * При переходе contactState: on_wire -> dewired плавно опускает штангу назад/вниз к stowed-углу за 0.4 с.
 * При обратном переходе (reattaching / on_wire) плавно возвращает к физическому углу за 0.4 с.
 */
export class PoleVisualAnimator {
  private readonly durationS: number;
  private readonly stowedPitchRad: number;
  private prevState: PoleContactState | null = null;
  private mode: PoleAnimMode = 'none';
  private animStartS = 0;
  private fromPitchRad = POLE_STOWED_PITCH_RAD;
  private targetPitchRad = POLE_STOWED_PITCH_RAD;
  private currentPitchRad = POLE_STOWED_PITCH_RAD;

  public constructor(
    durationS = POLE_DERAIL_ANIM_DURATION_S,
    stowedPitchRad = POLE_STOWED_PITCH_RAD
  ) {
    this.durationS = durationS;
    this.stowedPitchRad = stowedPitchRad;
  }

  public update(
    contactState: PoleContactState,
    snapshotPitchRad: number,
    nowS: number
  ): number {
    if (this.prevState === null) {
      this.prevState = contactState;
      this.currentPitchRad =
        contactState === 'dewired' ? this.stowedPitchRad : snapshotPitchRad;
      return this.currentPitchRad;
    }

    if (this.prevState === 'on_wire' && contactState === 'dewired') {
      this.mode = 'derail';
      this.animStartS = nowS;
      this.fromPitchRad = this.currentPitchRad;
      this.targetPitchRad = this.stowedPitchRad;
    } else if (
      (this.prevState === 'dewired' || this.prevState === 'stowed') &&
      (contactState === 'reattaching' || contactState === 'on_wire')
    ) {
      this.mode = 'reattach';
      this.animStartS = nowS;
      this.fromPitchRad = this.currentPitchRad;
      this.targetPitchRad = snapshotPitchRad;
    }

    this.prevState = contactState;

    if (this.mode !== 'none') {
      if (this.mode === 'reattach') {
        this.targetPitchRad = snapshotPitchRad;
      }
      const rawT = this.durationS > 0 ? (nowS - this.animStartS) / this.durationS : 1;
      const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
      this.currentPitchRad = this.fromPitchRad + (this.targetPitchRad - this.fromPitchRad) * t;
      if (t >= 1) {
        this.mode = 'none';
      }
      return this.currentPitchRad;
    }

    if (contactState === 'dewired') {
      this.currentPitchRad = this.stowedPitchRad;
    } else {
      this.currentPitchRad = snapshotPitchRad;
    }
    return this.currentPitchRad;
  }

  public getPitchRad(): number {
    return this.currentPitchRad;
  }

  public isAnimating(): boolean {
    return this.mode !== 'none';
  }

  public reset(): void {
    this.prevState = null;
    this.mode = 'none';
    this.animStartS = 0;
    this.fromPitchRad = this.stowedPitchRad;
    this.targetPitchRad = this.stowedPitchRad;
    this.currentPitchRad = this.stowedPitchRad;
  }
}
