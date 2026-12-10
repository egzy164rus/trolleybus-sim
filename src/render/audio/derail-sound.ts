import type { SoundConfig } from '@config/index';

export interface DerailAudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state?: string;
  readonly destination: AudioNode;
  resume?: () => Promise<void>;
  close?: () => Promise<void>;
  createBuffer: (numOfChannels: number, length: number, sampleRate: number) => AudioBuffer;
  createBufferSource: () => AudioBufferSourceNode;
  createBiquadFilter: () => BiquadFilterNode;
  createGain: () => GainNode;
  createOscillator: () => OscillatorNode;
}

export interface DerailSoundOptions {
  readonly sound?: SoundConfig;
  readonly createAudioContext?: () => DerailAudioContextLike | null;
}

function defaultCreateAudioContext(): DerailAudioContextLike | null {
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
  return new AudioCtx();
}

/**
 * Синтезатор звука схода токоприёмника («щелчок/искра») через Web Audio API без внешних ассетов.
 */
export class DerailSoundPlayer {
  private enabled: boolean;
  private readonly createCtx: () => DerailAudioContextLike | null;
  private ctx: DerailAudioContextLike | null = null;
  private sparkBuffer: AudioBuffer | null = null;

  public constructor(options?: DerailSoundOptions) {
    this.enabled = options?.sound?.enabled ?? true;
    this.createCtx = options?.createAudioContext ?? defaultCreateAudioContext;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): boolean {
    this.enabled = enabled;
    return this.enabled;
  }

  public unlock(): void {
    if (!this.enabled) return;
    if (!this.ctx) {
      this.ctx = this.createCtx();
      if (this.ctx) {
        this.sparkBuffer = this.createSparkBuffer(this.ctx);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private createSparkBuffer(ctx: DerailAudioContextLike): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.18));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const env = Math.exp((-i / length) * 7.0);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    return buffer;
  }

  /**
   * Воспроизводит один короткий сигнал «щелчок + искра» при сходе на стрелке.
   * Возвращает true, если звук реально был запущен, и false, если звук отключён или недоступен.
   */
  public play(): boolean {
    if (!this.enabled) return false;
    this.unlock();
    if (!this.ctx) return false;

    const now = this.ctx.currentTime;

    if (this.sparkBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.sparkBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1950, now);
      filter.Q.setValueAtTime(1.6, now);

      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(0.32, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

      noise.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(this.ctx.destination);
      noise.start(now);
    }

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(380, now);
    osc.frequency.exponentialRampToValueAtTime(115, now + 0.12);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.24, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);

    return true;
  }

  public dispose(): void {
    if (this.ctx && typeof this.ctx.close === 'function') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.sparkBuffer = null;
  }
}
