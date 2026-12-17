import { type MicState } from './types';

/**
 * Ultra-low-latency Web Audio transient detector for firing by saying "PEW!", "BANG!",
 * clapping, or snapping fingers (< 25ms response time, zero speech-to-text delay).
 */
export class MicPewTrigger {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private timeBuf: Float32Array<ArrayBuffer> | null = null;
  private freqBuf: Uint8Array<ArrayBuffer> | null = null;

  private prevLevel = 0;
  private noiseFloor = 0.03;
  private sensitivity = 0.62; // 0.1 (strict/loud) .. 1.0 (very sensitive)
  private lastFireMs = 0;
  private speakerSuppressUntilMs = 0;

  private state: MicState = {
    active: false,
    level: 0,
    noiseFloor: 0.03,
    threshold: 0.22,
    sensitivity: 0.62,
    triggeredThisFrame: false,
    lastTriggerMs: 0,
    error: null,
    statusText: 'Microphone off — click Enable Mic to shoot by yelling "PEW!"',
  };

  public getState(): MicState {
    return this.state;
  }

  public setSensitivity(val: number): void {
    this.sensitivity = Math.max(0.1, Math.min(1.0, val));
    this.state.sensitivity = this.sensitivity;
  }

  /**
   * Briefly raise immunity right after playing loud game SFX so speaker output doesn't re-trigger the mic.
   */
  public suppressBriefly(durationMs = 240): void {
    this.speakerSuppressUntilMs = Math.max(
      this.speakerSuppressUntilMs,
      performance.now() + durationMs
    );
  }

  public async start(): Promise<boolean> {
    this.state.error = null;
    this.state.statusText = 'Requesting microphone permission...';

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone API unavailable in this browser.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
        video: false,
      });

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.14;
      source.connect(analyser);

      this.stream = stream;
      this.audioCtx = ctx;
      this.analyser = analyser;
      this.timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      this.state.active = true;
      this.state.statusText = 'Mic live! Say "PEW!" or "BANG!" to fire!';
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.active = false;
      this.state.error = msg;
      this.state.statusText = `Mic unavailable: ${msg}`;
      return false;
    }
  }

  public stop(): void {
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this.analyser = null;
    this.state.active = false;
    this.state.level = 0;
    this.state.triggeredThisFrame = false;
    this.state.statusText = 'Microphone off';
  }

  public update(dt: number, nowMs: number): MicState {
    this.state.triggeredThisFrame = false;

    if (!this.state.active || !this.analyser || !this.timeBuf || !this.freqBuf || !this.audioCtx) {
      this.state.level = Math.max(0, this.state.level - dt * 4);
      return this.state;
    }

    this.analyser.getFloatTimeDomainData(this.timeBuf);
    this.analyser.getByteFrequencyData(this.freqBuf);

    // 1. RMS loudness
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < this.timeBuf.length; i++) {
      const v = Math.abs(this.timeBuf[i]);
      sumSq += v * v;
      if (v > peak) peak = v;
    }
    const rms = Math.sqrt(sumSq / this.timeBuf.length);

    // 2. Plosive / vocal attack band energy (700 Hz – 5500 Hz where "PEW!" & "BANG!" punch sharply)
    const binHz = this.audioCtx.sampleRate / this.analyser.fftSize;
    const minBin = Math.max(1, Math.floor(700 / binHz));
    const maxBin = Math.min(this.freqBuf.length - 1, Math.ceil(5500 / binHz));
    let bandSum = 0;
    let bandCount = 0;
    for (let b = minBin; b <= maxBin; b++) {
      bandSum += this.freqBuf[b] / 255;
      bandCount++;
    }
    const bandEnergy = bandCount > 0 ? bandSum / bandCount : 0;

    // Combined percussive level (0..1)
    const rawLevel = Math.min(1, rms * 2.6 + peak * 0.45 + bandEnergy * 0.65);

    // Adaptive ambient noise floor: tracks quiet room hum, ignores loud bursts
    if (rawLevel < this.noiseFloor + 0.12) {
      const adapt = 1 - Math.exp(-1.5 * dt);
      this.noiseFloor += (rawLevel - this.noiseFloor) * adapt;
    } else {
      // Very slow upward drift only if environment stays persistently loud
      this.noiseFloor += (rawLevel - this.noiseFloor) * Math.min(0.02, dt * 0.08);
    }
    this.noiseFloor = Math.max(0.015, Math.min(0.42, this.noiseFloor));

    // Sensitivity maps [0.1..1.0] -> margin above noise floor [0.42 .. 0.07]
    const margin = 0.44 - this.sensitivity * 0.37;
    const threshold = Math.min(0.85, this.noiseFloor + margin);

    const risingEdge = rawLevel - this.prevLevel > 0.022;
    const cooldownOk = nowMs - this.lastFireMs > 200;
    const notSuppressed = nowMs >= this.speakerSuppressUntilMs;

    if (rawLevel >= threshold && risingEdge && cooldownOk && notSuppressed) {
      this.lastFireMs = nowMs;
      this.state.triggeredThisFrame = true;
      this.state.lastTriggerMs = nowMs;
    }

    this.prevLevel = rawLevel;
    // Smooth meter display decay so VU bar is readable
    this.state.level = Math.max(rawLevel, this.state.level - dt * 2.4);
    this.state.noiseFloor = this.noiseFloor;
    this.state.threshold = threshold;

    return this.state;
  }
}
