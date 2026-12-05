/**
 * Процедурный синтезатор гула тягового электродвигателя (ТЭД) и инвертора
 * на Web Audio API (без внешних аудиофайлов).
 * Тон и громкость плавно зависят от скорости и тягового/рекуперативного момента.
 */
export class TractionMotorSound {
  private ctx: AudioContext | null = null;
  private motorOsc: OscillatorNode | null = null;
  private harmonicOsc: OscillatorNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private harmonicGain: GainNode | null = null;
  private muted = false;
  private initialized = false;

  public unlock(): void {
    if (typeof window === 'undefined') return;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.initialized && this.ctx) {
      this.setupNodes(this.ctx);
    }
  }

  private setupNodes(ctx: AudioContext): void {
    try {
      const motorOsc = ctx.createOscillator();
      motorOsc.type = 'sawtooth';
      motorOsc.frequency.value = 55;

      const harmonicOsc = ctx.createOscillator();
      harmonicOsc.type = 'sine';
      harmonicOsc.frequency.value = 320;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 420;
      filter.Q.value = 1.6;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0;

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.value = 0;

      motorOsc.connect(filter);
      filter.connect(masterGain);
      harmonicOsc.connect(harmonicGain);
      harmonicGain.connect(masterGain);
      masterGain.connect(ctx.destination);

      motorOsc.start();
      harmonicOsc.start();

      this.motorOsc = motorOsc;
      this.harmonicOsc = harmonicOsc;
      this.filter = filter;
      this.masterGain = masterGain;
      this.harmonicGain = harmonicGain;
      this.initialized = true;
    } catch {
      this.initialized = false;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * Обновляет синтез ТЭД каждый кадр по скорости (м/с), тяговому моменту (Н*м) и наличию напряжения 600В.
   */
  public update(
    forwardSpeedMps: number,
    motorTorqueNm: number,
    regenTorqueNm: number,
    hasPower: boolean
  ): void {
    if (!this.initialized || !this.ctx || !this.motorOsc || !this.harmonicOsc || !this.filter || !this.masterGain || !this.harmonicGain) {
      return;
    }

    if (this.muted || this.ctx.state !== 'running') {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      return;
    }

    const now = this.ctx.currentTime;
    const speedAbs = Math.abs(forwardSpeedMps);
    const speedNorm = Math.min(1, speedAbs / 18); // ~65 км/ч

    // Основной гул редуктора и тягового двигателя (52 Гц -> 390 Гц)
    const baseFreq = 52 + speedNorm * 338;
    // Инверторная несущая (легкое подвывание при разгоне/рекуперации)
    const inverterFreq = 460 + speedNorm * 720;

    const loadTorque = Math.abs(motorTorqueNm) + Math.abs(regenTorqueNm) * 0.7;
    const loadNorm = hasPower ? Math.min(1, loadTorque / 1400) : 0;

    // Тихий механический гул от скорости + отчётливый тяговый тон под нагрузкой
    const targetVolume =
      speedAbs < 0.15 && loadNorm < 0.05
        ? 0
        : Math.min(0.085, 0.012 + speedNorm * 0.032 + loadNorm * 0.042);

    const harmonicRatio = hasPower && loadNorm > 0.05 ? 0.18 + loadNorm * 0.25 : 0.05;

    this.motorOsc.frequency.setTargetAtTime(baseFreq, now, 0.04);
    this.harmonicOsc.frequency.setTargetAtTime(inverterFreq, now, 0.04);
    this.filter.frequency.setTargetAtTime(280 + speedNorm * 1100 + loadNorm * 450, now, 0.05);
    this.harmonicGain.gain.setTargetAtTime(harmonicRatio, now, 0.05);
    this.masterGain.gain.setTargetAtTime(targetVolume, now, 0.05);
  }

  public dispose(): void {
    try {
      this.motorOsc?.stop();
      this.harmonicOsc?.stop();
    } catch {
      // ignore
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.motorOsc = null;
    this.harmonicOsc = null;
    this.filter = null;
    this.masterGain = null;
    this.harmonicGain = null;
    this.initialized = false;
  }
}
