/**
 * Процедурный синтез фонового шума толпы и звуков шагов при посадке (Фаза 20.3).
 * Полностью на Web Audio API, без внешних аудиофайлов.
 */
export class CrowdAudioPlayer {
  private ctx: AudioContext | null = null;
  private crowdGain: GainNode | null = null;
  private crowdFilter: BiquadFilterNode | null = null;
  private lfoOsc: OscillatorNode | null = null;
  private footstepCooldownSec = 0;
  private stepToggle = false;
  private initialized = false;
  private muted = false;

  public unlock(): void {
    if (typeof window === 'undefined' || this.initialized) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.initialized = true;

      // Розовый шум для мягкого гула толпы на остановке/в салоне
      const bufferSize = this.ctx.sampleRate * 2;
      const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.18) * 0.16;
      }

      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = noiseBuffer;
      noiseSrc.loop = true;

      this.crowdFilter = this.ctx.createBiquadFilter();
      this.crowdFilter.type = 'bandpass';
      this.crowdFilter.frequency.value = 520;
      this.crowdFilter.Q.value = 1.4;

      this.lfoOsc = this.ctx.createOscillator();
      this.lfoOsc.frequency.value = 0.35;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 160;
      this.lfoOsc.connect(lfoGain);
      lfoGain.connect(this.crowdFilter.frequency);

      this.crowdGain = this.ctx.createGain();
      this.crowdGain.gain.value = 0;

      noiseSrc.connect(this.crowdFilter);
      this.crowdFilter.connect(this.crowdGain);
      this.crowdGain.connect(this.ctx.destination);

      noiseSrc.start();
      this.lfoOsc.start();
    } catch {
      this.ctx = null;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
  }

  public playFootstep(): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    this.stepToggle = !this.stepToggle;
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(this.stepToggle ? 115 : 98, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.085);

    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public update(
    dtSec: number,
    passengersOnBoard: number,
    inStopZone: boolean,
    doorsOpen: boolean,
    freeRoam: boolean
  ): void {
    if (!this.ctx || !this.crowdGain) return;
    if (this.ctx.state === 'suspended') return;

    const dt = Math.max(0, Math.min(0.1, dtSec));
    let targetGain = 0;

    if (!this.muted && !freeRoam) {
      if (inStopZone && doorsOpen) {
        targetGain = 0.085; // Гул толпы при посадке на остановке
        this.footstepCooldownSec -= dt;
        if (this.footstepCooldownSec <= 0) {
          this.playFootstep();
          this.footstepCooldownSec = 0.24 + Math.random() * 0.14;
        }
      } else if (passengersOnBoard > 0) {
        targetGain = Math.min(0.04, 0.008 + passengersOnBoard * 0.0012);
      }
    }

    this.crowdGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.15);
  }

  public dispose(): void {
    try {
      this.lfoOsc?.stop();
    } catch {
      // ignore
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
    }
    this.ctx = null;
  }
}
