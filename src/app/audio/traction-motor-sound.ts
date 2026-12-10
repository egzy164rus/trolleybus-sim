/**
 * Процедурный синтезатор звука троллейбуса на Web Audio API (без внешних
 * аудиофайлов): гул тягового двигателя и редуктора, вой зубчатой передачи,
 * шум качения и тихий свист инвертора.
 *
 * Важно: никаких чистых синусов «в лоб» — они слышатся как электронная
 * пищалка. Тоновые составляющие идут треугольником с расстройкой и вибрато,
 * подмешаны к шумовым (розовый шум качения, воздух), поэтому звук читается
 * как механизм, а не как зуммер.
 */
export type CreateTractionAudioContext = () => AudioContext | null;

export class TractionMotorSound {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private readonly createAudioContext: CreateTractionAudioContext;

  public constructor(createAudioContext?: CreateTractionAudioContext) {
    this.createAudioContext = createAudioContext ?? (() => {
      if (typeof window === 'undefined') return null;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        return new AudioCtx();
      } catch {
        return null;
      }
    });
  }

  // Гул двигателя/редуктора (низкочастотная пила через мягкий фильтр)
  private motorOsc: OscillatorNode | null = null;
  private motorFilter: BiquadFilterNode | null = null;
  private motorGain: GainNode | null = null;

  // Вой зубчатой передачи: два расстроенных треугольника + вибрато
  private whineOsc: OscillatorNode | null = null;
  private whineOscDetuned: OscillatorNode | null = null;
  private whineFilter: BiquadFilterNode | null = null;
  private whineGain: GainNode | null = null;
  private vibratoOsc: OscillatorNode | null = null;
  private vibratoGain: GainNode | null = null;

  // Свист инвертора (очень тихий, только под нагрузкой)
  private inverterOsc: OscillatorNode | null = null;
  private inverterGain: GainNode | null = null;

  // Шумы: качение (низ) и воздух/вентилятор (середина)
  private noiseSource: AudioBufferSourceNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private airFilter: BiquadFilterNode | null = null;
  private airGain: GainNode | null = null;

  private muted = false;
  private initialized = false;

  public unlock(): void {
    if (!this.ctx) {
      this.ctx = this.createAudioContext();
      if (!this.ctx) return;
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.initialized && this.ctx) {
      this.setupNodes(this.ctx);
    }
  }

  /** Розовый шум 2 с — общий буфер для качения и воздуха. */
  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const bufferSize = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.18) * 0.22;
    }
    return buffer;
  }

  private setupNodes(ctx: AudioContext): void {
    try {
      const masterGain = ctx.createGain();
      masterGain.gain.value = 0;
      masterGain.connect(ctx.destination);

      // --- Гул двигателя и редуктора ---
      const motorOsc = ctx.createOscillator();
      motorOsc.type = 'sawtooth';
      motorOsc.frequency.value = 42;

      const motorFilter = ctx.createBiquadFilter();
      motorFilter.type = 'lowpass';
      motorFilter.frequency.value = 240;
      motorFilter.Q.value = 0.7;

      const motorGain = ctx.createGain();
      motorGain.gain.value = 0.5;

      motorOsc.connect(motorFilter);
      motorFilter.connect(motorGain);
      motorGain.connect(masterGain);

      // --- Вой зубчатой передачи ---
      const whineOsc = ctx.createOscillator();
      whineOsc.type = 'triangle';
      whineOsc.frequency.value = 240;

      const whineOscDetuned = ctx.createOscillator();
      whineOscDetuned.type = 'triangle';
      whineOscDetuned.frequency.value = 240;
      whineOscDetuned.detune.value = 7; // центы — лёгкое биение вместо «синуса»

      const whineFilter = ctx.createBiquadFilter();
      whineFilter.type = 'peaking';
      whineFilter.frequency.value = 240;
      whineFilter.Q.value = 1.1;
      whineFilter.gain.value = 5;

      const whineGain = ctx.createGain();
      whineGain.gain.value = 0.18;

      whineOsc.connect(whineFilter);
      whineOscDetuned.connect(whineFilter);
      whineFilter.connect(whineGain);
      whineGain.connect(masterGain);

      // Вибрато 4,3 Гц: живой, «дышащий» вой вместо ровного тона
      const vibratoOsc = ctx.createOscillator();
      vibratoOsc.type = 'sine';
      vibratoOsc.frequency.value = 4.3;
      const vibratoGain = ctx.createGain();
      vibratoGain.gain.value = 3.2;
      vibratoOsc.connect(vibratoGain);
      vibratoGain.connect(whineOsc.frequency);
      vibratoGain.connect(whineOscDetuned.frequency);

      // --- Свист инвертора ---
      const inverterOsc = ctx.createOscillator();
      inverterOsc.type = 'sine';
      inverterOsc.frequency.value = 2800;
      const inverterGain = ctx.createGain();
      inverterGain.gain.value = 0;
      inverterOsc.connect(inverterGain);
      inverterGain.connect(masterGain);

      // --- Шумы ---
      const noiseSource = ctx.createBufferSource();
      noiseSource.buffer = this.createNoiseBuffer(ctx);
      noiseSource.loop = true;

      const rumbleFilter = ctx.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 130;
      rumbleFilter.Q.value = 0.6;

      const rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0.3;

      const airFilter = ctx.createBiquadFilter();
      airFilter.type = 'bandpass';
      airFilter.frequency.value = 820;
      airFilter.Q.value = 0.8;

      const airGain = ctx.createGain();
      airGain.gain.value = 0.12;

      noiseSource.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(masterGain);
      noiseSource.connect(airFilter);
      airFilter.connect(airGain);
      airGain.connect(masterGain);

      motorOsc.start();
      whineOsc.start();
      whineOscDetuned.start();
      vibratoOsc.start();
      inverterOsc.start();
      noiseSource.start();

      this.masterGain = masterGain;
      this.motorOsc = motorOsc;
      this.motorFilter = motorFilter;
      this.motorGain = motorGain;
      this.whineOsc = whineOsc;
      this.whineOscDetuned = whineOscDetuned;
      this.whineFilter = whineFilter;
      this.whineGain = whineGain;
      this.vibratoOsc = vibratoOsc;
      this.vibratoGain = vibratoGain;
      this.inverterOsc = inverterOsc;
      this.inverterGain = inverterGain;
      this.noiseSource = noiseSource;
      this.rumbleFilter = rumbleFilter;
      this.rumbleGain = rumbleGain;
      this.airFilter = airFilter;
      this.airGain = airGain;
      this.initialized = true;
    } catch (err) {
      console.warn('[audio] синтезатор ТЭД не создан', err);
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

  /** Короткий контрольный тон по нажатию «Включить звук» — через тот же контекст. */
  public playActivationTone(): void {
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.exponentialRampToValueAtTime(980, now + 0.12);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    } catch {
      // При запрещённом/закрытом контексте звук не должен ломать управление.
    }
  }

  /**
   * Обновляет синтез каждый кадр по скорости (м/с), тяговому моменту (Н*м),
   * рекуперации (Н*м) и наличию напряжения 600 В.
   */
  public update(
    forwardSpeedMps: number,
    motorTorqueNm: number,
    regenTorqueNm: number,
    hasPower: boolean
  ): void {
    if (
      !this.initialized ||
      !this.ctx ||
      !this.masterGain ||
      !this.motorOsc ||
      !this.motorFilter ||
      !this.motorGain ||
      !this.whineOsc ||
      !this.whineOscDetuned ||
      !this.whineFilter ||
      !this.whineGain ||
      !this.inverterOsc ||
      !this.inverterGain ||
      !this.rumbleFilter ||
      !this.rumbleGain ||
      !this.airGain
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    if (this.muted || this.ctx.state !== 'running') {
      this.masterGain.gain.setTargetAtTime(0, now, 0.05);
      return;
    }

    const speedAbs = Math.abs(forwardSpeedMps);
    const speedNorm = Math.min(1, speedAbs / 18); // ~65 км/ч
    const loadTorque = Math.abs(motorTorqueNm) + Math.abs(regenTorqueNm) * 0.7;
    const loadNorm = hasPower ? Math.min(1, loadTorque / 1400) : 0;

    // На стоянке остаётся тихий гул силовой установки, если КС под напряжением;
    // без питания и без движения — тишина. Это также слышно на динамике телефона.
    const idlePowered = hasPower && speedAbs < 0.35 && loadNorm < 0.08;
    const targetVolume = idlePowered
      ? 0.078
      : speedAbs < 0.15 && loadNorm < 0.05
        ? 0
        : Math.min(0.24, 0.055 + speedNorm * 0.105 + loadNorm * 0.075);

    // Частоты: двигатель 42→112 Гц, редуктор/зубчатая передача 240→880 Гц,
    // инвертор 2,8→4,2 кГц (чем ниже нагрузка, тем тише свист).
    const motorFreq = 42 + speedNorm * 70 + loadNorm * 6;
    const whineFreq = 240 + speedNorm * 640;
    const inverterFreq = 2800 + speedNorm * 1400;

    this.motorOsc.frequency.setTargetAtTime(motorFreq, now, 0.06);
    this.motorFilter.frequency.setTargetAtTime(200 + speedNorm * 260 + loadNorm * 120, now, 0.06);
    this.motorGain.gain.setTargetAtTime((idlePowered ? 0.44 : 0.34) + loadNorm * 0.4, now, 0.06);

    this.whineOsc.frequency.setTargetAtTime(whineFreq, now, 0.07);
    this.whineOscDetuned.frequency.setTargetAtTime(whineFreq, now, 0.07);
    this.whineFilter.frequency.setTargetAtTime(whineFreq, now, 0.07);
    this.whineGain.gain.setTargetAtTime((idlePowered ? 0.13 : 0.07) + speedNorm * 0.3 + loadNorm * 0.12, now, 0.07);
    if (this.vibratoGain) {
      // Глубина вибрато растёт с оборотами — на скорости вой «плывёт»
      this.vibratoGain.gain.setTargetAtTime(1.6 + speedNorm * 4.2, now, 0.1);
    }

    this.inverterOsc.frequency.setTargetAtTime(inverterFreq, now, 0.08);
    this.inverterGain.gain.setTargetAtTime((idlePowered ? 0.02 : 0.012) + loadNorm * 0.05, now, 0.08);

    this.rumbleFilter.frequency.setTargetAtTime(90 + speedNorm * 90, now, 0.08);
    this.rumbleGain.gain.setTargetAtTime(0.16 + speedNorm * 0.42, now, 0.08);
    if (this.airFilter) {
      this.airFilter.frequency.setTargetAtTime(600 + speedNorm * 700, now, 0.08);
    }
    this.airGain.gain.setTargetAtTime(0.05 + speedNorm * 0.22, now, 0.08);

    this.masterGain.gain.setTargetAtTime(targetVolume, now, 0.06);
  }

  public dispose(): void {
    try {
      this.motorOsc?.stop();
      this.whineOsc?.stop();
      this.whineOscDetuned?.stop();
      this.vibratoOsc?.stop();
      this.inverterOsc?.stop();
      this.noiseSource?.stop();
    } catch {
      // ignore
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.masterGain = null;
    this.motorOsc = null;
    this.motorFilter = null;
    this.motorGain = null;
    this.whineOsc = null;
    this.whineOscDetuned = null;
    this.whineFilter = null;
    this.whineGain = null;
    this.vibratoOsc = null;
    this.vibratoGain = null;
    this.inverterOsc = null;
    this.inverterGain = null;
    this.noiseSource = null;
    this.rumbleFilter = null;
    this.rumbleGain = null;
    this.airFilter = null;
    this.airGain = null;
    this.initialized = false;
  }
}
