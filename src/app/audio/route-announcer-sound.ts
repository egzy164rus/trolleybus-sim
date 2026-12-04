export interface SpeechSynthesisLike {
  speak(utterance: SpeechSynthesisUtteranceLike): void;
  cancel(): void;
}

export interface SpeechSynthesisUtteranceLike {
  text: string;
  lang: string;
  rate?: number;
  pitch?: number;
}

export interface RouteAnnouncerSoundDeps {
  readonly enabled?: boolean;
  readonly speechSynthesis?: SpeechSynthesisLike | null;
  readonly createUtterance?: (text: string) => SpeechSynthesisUtteranceLike;
  readonly chimeDelayMs?: number;
}

/**
 * Звуковой движок автоинформатора:
 * 1) Синтезирует перед речью сигнал «дзынь-дзынь» (два коротких тона через AudioContext).
 * 2) Озвучивает фразу через Web Speech API (window.speechSynthesis, lang = 'ru-RU').
 * 3) Лениво разблокирует AudioContext по первому тапу/клику (требование iOS Safari).
 */
export class RouteAnnouncerSound {
  private ctx: AudioContext | null = null;
  private enabled: boolean;
  private readonly customSpeech: SpeechSynthesisLike | null | undefined;
  private readonly createUtterance?: (text: string) => SpeechSynthesisUtteranceLike;
  private readonly chimeDelayMs: number;
  private speechTimerId: ReturnType<typeof setTimeout> | null = null;

  public constructor(deps: RouteAnnouncerSoundDeps = {}) {
    this.enabled = deps.enabled ?? true;
    this.customSpeech = deps.speechSynthesis;
    if (deps.createUtterance) {
      this.createUtterance = deps.createUtterance;
    }
    this.chimeDelayMs = deps.chimeDelayMs ?? 300;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.cancel();
    }
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  /**
   * Синтезирует два коротких тона («дзынь-дзынь») через Web Audio API.
   */
  public playDingDong(): void {
    if (!this.enabled) return;
    this.unlock();
    if (!this.ctx) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const tones: readonly { offsetS: number; freqHz: number; durS: number }[] = [
      { offsetS: 0, freqHz: 880, durS: 0.13 },
      { offsetS: 0.15, freqHz: 1174.66, durS: 0.18 }
    ];

    for (const tone of tones) {
      const start = now + tone.offsetS;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.freqHz, start);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.16, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.durS);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + tone.durS + 0.01);
    }
  }

  public announce(phrase: string): void {
    if (!this.enabled || !phrase) return;

    if (this.speechTimerId !== null) {
      clearTimeout(this.speechTimerId);
      this.speechTimerId = null;
    }

    this.playDingDong();

    const speakNow = (): void => {
      this.speechTimerId = null;
      const synth = this.resolveSpeechSynthesis();
      if (!synth) return;

      const utterance = this.buildUtterance(phrase);
      if (!utterance) return;

      utterance.lang = 'ru-RU';
      synth.cancel();
      synth.speak(utterance);
    };

    if (this.chimeDelayMs <= 0) {
      speakNow();
    } else {
      this.speechTimerId = setTimeout(speakNow, this.chimeDelayMs);
    }
  }

  public cancel(): void {
    if (this.speechTimerId !== null) {
      clearTimeout(this.speechTimerId);
      this.speechTimerId = null;
    }
    const synth = this.resolveSpeechSynthesis();
    synth?.cancel();
  }

  public dispose(): void {
    this.cancel();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }

  private resolveSpeechSynthesis(): SpeechSynthesisLike | null {
    if (this.customSpeech !== undefined) {
      return this.customSpeech;
    }
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return null;
    }
    return window.speechSynthesis as unknown as SpeechSynthesisLike;
  }

  private buildUtterance(phrase: string): SpeechSynthesisUtteranceLike | null {
    if (this.createUtterance) {
      return this.createUtterance(phrase);
    }
    if (typeof SpeechSynthesisUtterance !== 'undefined') {
      const u = new SpeechSynthesisUtterance(phrase);
      u.lang = 'ru-RU';
      u.rate = 1.0;
      u.pitch = 1.0;
      return u;
    }
    return { text: phrase, lang: 'ru-RU' };
  }
}
