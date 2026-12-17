export class WesternSoundFx {
  private ctx: AudioContext | null = null;
  private muted = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  private ensure(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private noiseBurst(
    duration: number,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    gainPeak: number,
    delay = 0
  ): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * duration * 0.28));
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    const t0 = ctx.currentTime + delay;
    filter.frequency.setValueAtTime(startFreq, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(t0);
  }

  private tone(
    freq: number,
    delay: number,
    dur: number,
    type: OscillatorType,
    gainPeak: number,
    endFreq?: number
  ): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t0 + dur);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  /** Classic punchy six-shooter BANG! + canyon echo */
  public playGunshot(): void {
    this.tone(190, 0, 0.14, 'sawtooth', 0.22, 42);
    this.noiseBurst(0.24, 'bandpass', 2400, 320, 0.36, 0);
    this.noiseBurst(0.18, 'lowpass', 900, 180, 0.14, 0.11); // Canyon echo
  }

  /** Western bullet ricochet ZING! on miss */
  public playRicochet(): void {
    this.tone(1850, 0.03, 0.22, 'sine', 0.11, 520);
    this.tone(2400, 0.06, 0.18, 'triangle', 0.07, 940);
  }

  /** Outlaw hit — crisp target ding + cartoon thud */
  public playHit(combo = 1): void {
    const boost = Math.min(1.3, 1 + (combo - 1) * 0.05);
    this.tone(587.33 * boost, 0.02, 0.11, 'triangle', 0.16);
    this.tone(880 * boost, 0.08, 0.18, 'triangle', 0.18);
  }

  /** Dramatic Western standoff whistle (Morricone tribute) */
  public playStandoffWhistle(): void {
    this.tone(784, 0.0, 0.14, 'sine', 0.11);
    this.tone(1046.5, 0.14, 0.14, 'sine', 0.11);
    this.tone(784, 0.28, 0.14, 'sine', 0.11);
    this.tone(1046.5, 0.42, 0.14, 'sine', 0.11);
    this.tone(784, 0.56, 0.36, 'sine', 0.12, 659.25);
  }

  /** Sharp brass bell / sting right when "FIRE!!" flashes */
  public playFireCue(): void {
    this.tone(1174.66, 0, 0.28, 'triangle', 0.22);
    this.tone(1760, 0.01, 0.24, 'sine', 0.16);
    this.tone(587.33, 0, 0.3, 'sawtooth', 0.09);
  }

  /** Foul early draw / innocent shot buzzer */
  public playFoul(): void {
    this.tone(220, 0, 0.16, 'sawtooth', 0.18, 175);
    this.tone(155, 0.17, 0.32, 'sawtooth', 0.18, 110);
  }

  /** Outlaw shoots you — heavy blast + sad slide */
  public playPlayerHit(): void {
    this.playGunshot();
    this.tone(330, 0.12, 0.35, 'sawtooth', 0.14, 110);
  }

  /** Bottle shatter bonus */
  public playBottleShatter(): void {
    this.noiseBurst(0.18, 'highpass', 3200, 6000, 0.22, 0);
    this.tone(1568, 0, 0.12, 'sine', 0.14);
    this.tone(2093, 0.06, 0.16, 'sine', 0.14);
  }

  /** Victory fanfare after clearing a duel or wave */
  public playVictory(): void {
    this.tone(523.25, 0.0, 0.12, 'triangle', 0.15);
    this.tone(659.25, 0.1, 0.12, 'triangle', 0.15);
    this.tone(783.99, 0.2, 0.14, 'triangle', 0.16);
    this.tone(1046.5, 0.32, 0.32, 'triangle', 0.2);
  }
}
