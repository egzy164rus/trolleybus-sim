import type { DerailAudioContextLike } from './derail-sound';

export interface WearAudioUpdateInput {
  readonly bearingsWearPct: number;
  readonly brakePadsWearPct: number;
  readonly speedKmh: number;
  readonly brakePedal: number;
  readonly soundproofingMultiplier: number;
}

export interface WearDiagnosticLevels {
  readonly bearingHumGain: number;
  readonly brakeSquealGain: number;
}

export interface WearAudioOptions {
  readonly enabled?: boolean;
  readonly createAudioContext?: () => DerailAudioContextLike | null;
}

function defaultCreateWearAudioContext(): DerailAudioContextLike | null {
  const g = globalThis as unknown as {
    AudioContext?: new () => DerailAudioContextLike;
    webkitAudioContext?: new () => DerailAudioContextLike;
    window?: {
      AudioContext?: new () => DerailAudioContextLike;
      webkitAudioContext?: new () => DerailAudioContextLike;
    };
  };
  const AudioCtx =
    g.AudioContext ??
    g.webkitAudioContext ??
    g.window?.AudioContext ??
    g.window?.webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    return new AudioCtx();
  } catch {
    return null;
  }
}

export function computeWearDiagnosticLevels(
  input: WearAudioUpdateInput
): WearDiagnosticLevels {
  const iso = Math.max(0, Math.min(1, input.soundproofingMultiplier));
  const speedAbsKmh = Math.abs(input.speedKmh);

  // Гул подшипников: слышен при износе > 50% и скорости > 30 км/ч
  let bearingHumGain = 0;
  if (input.bearingsWearPct > 50 && speedAbsKmh > 30) {
    const wearFactor = Math.min(1, (input.bearingsWearPct - 50) / 50);
    const speedFactor = Math.min(1, (speedAbsKmh - 30) / 35);
    bearingHumGain = (0.015 + 0.055 * wearFactor * (0.4 + 0.6 * speedFactor)) * iso;
  }

  // Скрип тормозных колодок: слышен при износе > 60% и нажатии тормоза на ходу
  let brakeSquealGain = 0;
  if (input.brakePadsWearPct > 60 && input.brakePedal > 0.1 && speedAbsKmh > 1.5) {
    const wearFactor = Math.min(1, (input.brakePadsWearPct - 60) / 40);
    const pedalFactor = Math.min(1, input.brakePedal);
    brakeSquealGain = (0.012 + 0.048 * wearFactor * pedalFactor) * iso;
  }

  return {
    bearingHumGain,
    brakeSquealGain
  };
}

/**
 * Акустическая диагностика износа троллейбуса на Web Audio API (Фаза 18.1):
 * - гул подшипников (износ > 50% и скорость > 30 км/ч);
 * - скрип тормозных колодок (износ > 60% при торможении);
 * - шумоизоляция приглушает оба диагностических сигнала.
 */
export class WearAudioPlayer {
  private readonly createCtx: () => DerailAudioContextLike | null;
  private ctx: DerailAudioContextLike | null = null;
  private enabled: boolean;
  private initialized = false;

  private bearingOsc: OscillatorNode | null = null;
  private bearingFilter: BiquadFilterNode | null = null;
  private bearingGain: GainNode | null = null;

  private squealOsc: OscillatorNode | null = null;
  private squealFilter: BiquadFilterNode | null = null;
  private squealGain: GainNode | null = null;

  private lastLevels: WearDiagnosticLevels = { bearingHumGain: 0, brakeSquealGain: 0 };

  public constructor(options?: WearAudioOptions) {
    this.enabled = options?.enabled ?? true;
    this.createCtx = options?.createAudioContext ?? defaultCreateWearAudioContext;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): boolean {
    this.enabled = enabled;
    if (!enabled) {
      this.silenceNodes();
    }
    return this.enabled;
  }

  public unlock(): void {
    if (!this.enabled) return;
    if (!this.ctx) {
      this.ctx = this.createCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      void this.ctx.resume().catch(() => {});
    }
    if (this.ctx && !this.initialized) {
      this.setupNodes(this.ctx);
    }
  }

  private setupNodes(ctx: DerailAudioContextLike): void {
    try {
      const bearingOsc = ctx.createOscillator();
      bearingOsc.type = 'sawtooth';
      bearingOsc.frequency.value = 110;

      const bearingFilter = ctx.createBiquadFilter();
      bearingFilter.type = 'bandpass';
      bearingFilter.frequency.value = 180;
      bearingFilter.Q.value = 2.2;

      const bearingGain = ctx.createGain();
      bearingGain.gain.value = 0;

      bearingOsc.connect(bearingFilter);
      bearingFilter.connect(bearingGain);
      bearingGain.connect(ctx.destination);
      bearingOsc.start();

      const squealOsc = ctx.createOscillator();
      squealOsc.type = 'triangle';
      squealOsc.frequency.value = 2450;

      const squealFilter = ctx.createBiquadFilter();
      squealFilter.type = 'bandpass';
      squealFilter.frequency.value = 2500;
      squealFilter.Q.value = 6.5;

      const squealGain = ctx.createGain();
      squealGain.gain.value = 0;

      squealOsc.connect(squealFilter);
      squealFilter.connect(squealGain);
      squealGain.connect(ctx.destination);
      squealOsc.start();

      this.bearingOsc = bearingOsc;
      this.bearingFilter = bearingFilter;
      this.bearingGain = bearingGain;
      this.squealOsc = squealOsc;
      this.squealFilter = squealFilter;
      this.squealGain = squealGain;
      this.initialized = true;
    } catch {
      this.initialized = false;
    }
  }

  private silenceNodes(): void {
    this.lastLevels = { bearingHumGain: 0, brakeSquealGain: 0 };
    if (!this.ctx || !this.initialized) return;
    const now = this.ctx.currentTime;
    this.bearingGain?.gain.setTargetAtTime(0, now, 0.04);
    this.squealGain?.gain.setTargetAtTime(0, now, 0.04);
  }

  public getDiagnosticLevels(): WearDiagnosticLevels {
    return this.lastLevels;
  }

  public update(input: WearAudioUpdateInput): WearDiagnosticLevels {
    if (!this.enabled) {
      this.silenceNodes();
      return this.lastLevels;
    }

    const levels = computeWearDiagnosticLevels(input);
    this.lastLevels = levels;

    if (!this.initialized || !this.ctx || this.ctx.state === 'suspended') {
      return levels;
    }

    const now = this.ctx.currentTime;
    const speedAbsKmh = Math.abs(input.speedKmh);

    if (this.bearingOsc && this.bearingFilter && this.bearingGain) {
      const humFreq = 95 + Math.max(0, speedAbsKmh - 30) * 3.2;
      this.bearingOsc.frequency.setTargetAtTime(humFreq, now, 0.06);
      this.bearingFilter.frequency.setTargetAtTime(humFreq * 1.4, now, 0.06);
      this.bearingGain.gain.setTargetAtTime(levels.bearingHumGain, now, 0.06);
    }

    if (this.squealOsc && this.squealFilter && this.squealGain) {
      const squealFreq = 2350 + Math.sin(now * 19) * 140;
      this.squealOsc.frequency.setTargetAtTime(squealFreq, now, 0.03);
      this.squealFilter.frequency.setTargetAtTime(squealFreq, now, 0.03);
      this.squealGain.gain.setTargetAtTime(levels.brakeSquealGain, now, 0.04);
    }

    return levels;
  }

  public dispose(): void {
    try {
      this.bearingOsc?.stop();
      this.squealOsc?.stop();
    } catch {
      // ignore
    }
    if (this.ctx && typeof this.ctx.close === 'function') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.bearingOsc = null;
    this.bearingFilter = null;
    this.bearingGain = null;
    this.squealOsc = null;
    this.squealFilter = null;
    this.squealGain = null;
    this.initialized = false;
  }
}
