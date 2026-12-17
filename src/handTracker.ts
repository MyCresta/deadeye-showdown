import {
  FilesetResolver,
  HandLandmarker,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import {
  type AimCalibration,
  type AimReticle,
  type AimSource,
  type HandTrackerState,
} from './types';

const AIM_CAL_KEY = 'deadeye_aim_cal_v1';

// Default calibration assumes a typical webcam mounted ABOVE the monitor bezel
function defaultCalibration(): AimCalibration {
  return {
    calibrated: false,
    centerRawX: 0.5,
    centerRawY: 0.59,
    halfSpanX: 0.34,
    halfSpanY: 0.27,
    refPalmSize: 0.145,
    autoDistance: true,
  };
}

interface AimSample {
  x: number;
  y: number;
  rawY: number;
  thumbRatio: number;
  t: number;
}

interface SmoothedHandSlot {
  active: boolean;
  lastSeenMs: number;
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  palmSize: number;
  handedness: 'Left' | 'Right';
  armed: boolean;
  isFingerGun: boolean;
  lastHandFireMs: number;
  recoil: number;
  /** Rolling 280ms history for recoil-flick detection, relative thumb drop, & pre-flick aim lock! */
  history: AimSample[];
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private initializing = false;
  private activeDelegate: 'GPU' | 'CPU' = 'GPU';
  private lastVideoTime = -1;
  private lastInferMs = 0;
  private hasNewVideoFrame = false;
  private vfcHandle: number | null = null;
  private slowGpuFrames = 0;
  private lastDetectTs = 0;
  private consecutiveErrors = 0;

  private source: AimSource = 'webcam';
  private dualWieldEnabled = true;
  private calibration: AimCalibration = this.loadSavedCalibration();

  private mousePos = { x: 0.5, y: 0.5 };
  private mouseRecoil = 0;

  private slots: [SmoothedHandSlot, SmoothedHandSlot] = [
    this.createSlot('Right'),
    this.createSlot('Left'),
  ];

  private state: HandTrackerState = {
    source: 'webcam',
    ready: false,
    cameraActive: false,
    handsDetected: 0,
    reticles: [],
    rawMirroredHands: [],
    error: null,
    statusText: 'Ready to enable webcam hand tracker',
  };

  private loadSavedCalibration(): AimCalibration {
    try {
      const raw = localStorage.getItem(AIM_CAL_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AimCalibration>;
        if (
          typeof parsed.centerRawX === 'number' &&
          typeof parsed.centerRawY === 'number' &&
          typeof parsed.halfSpanX === 'number' &&
          typeof parsed.halfSpanY === 'number' &&
          typeof parsed.refPalmSize === 'number' &&
          parsed.halfSpanX > 0.05 &&
          parsed.halfSpanY > 0.05
        ) {
          return {
            calibrated: Boolean(parsed.calibrated),
            centerRawX: parsed.centerRawX,
            centerRawY: parsed.centerRawY,
            halfSpanX: parsed.halfSpanX,
            halfSpanY: parsed.halfSpanY,
            refPalmSize: parsed.refPalmSize,
            autoDistance: parsed.autoDistance ?? true,
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultCalibration();
  }

  public getCalibration(): AimCalibration {
    return { ...this.calibration };
  }

  /**
   * Solve exact pinhole-camera screen mapping from 2 real shots:
   *   p1 aimed at screen (t1x, t1y), p2 aimed at screen (t2x, t2y).
   * Handles camera mounted above/below/offset from monitor AND distance Z!
   */
  public applyTwoPointCalibration(
    p1: { rawX: number; rawY: number; palmSize: number; screenX: number; screenY: number },
    p2: { rawX: number; rawY: number; palmSize: number; screenX: number; screenY: number }
  ): { ok: boolean; error?: string } {
    const dRawX = p2.rawX - p1.rawX;
    const dRawY = p2.rawY - p1.rawY;
    const dScrX = p2.screenX - p1.screenX;
    const dScrY = p2.screenY - p1.screenY;

    if (Math.abs(dRawX) < 0.06 || Math.abs(dRawY) < 0.05) {
      return {
        ok: false,
        error: 'Both shots were too close together — aim clearly at each corner target!',
      };
    }

    // Solve linear mapping: screen = 0.5 + (raw - centerRaw) / (2 * halfSpan)
    const fullSpanX = dRawX / dScrX;
    const fullSpanY = dRawY / dScrY;
    if (fullSpanX <= 0.08 || fullSpanY <= 0.08) {
      return {
        ok: false,
        error: 'Aimed in reversed order — shoot Top-Left first, then Bottom-Right!',
      };
    }

    const halfSpanX = clamp(fullSpanX * 0.5, 0.08, 0.65);
    const halfSpanY = clamp(fullSpanY * 0.5, 0.06, 0.55);
    const centerRawX = p1.rawX + (0.5 - p1.screenX) * fullSpanX;
    const centerRawY = p1.rawY + (0.5 - p1.screenY) * fullSpanY;
    const refPalmSize = clamp((p1.palmSize + p2.palmSize) * 0.5, 0.04, 0.38);

    this.calibration = {
      calibrated: true,
      centerRawX: clamp(centerRawX, 0.15, 0.85),
      centerRawY: clamp(centerRawY, 0.15, 0.9),
      halfSpanX,
      halfSpanY,
      refPalmSize,
      autoDistance: true,
    };

    try {
      localStorage.setItem(AIM_CAL_KEY, JSON.stringify(this.calibration));
    } catch {
      // ignore storage errors
    }
    return { ok: true };
  }

  public resetCalibration(): void {
    this.calibration = defaultCalibration();
    try {
      localStorage.removeItem(AIM_CAL_KEY);
    } catch {
      // ignore
    }
  }

  private createSlot(handedness: 'Left' | 'Right'): SmoothedHandSlot {
    return {
      active: false,
      lastSeenMs: 0,
      x: 0.5,
      y: 0.5,
      rawX: 0.5,
      rawY: 0.58,
      palmSize: 0.145,
      handedness,
      armed: false,
      isFingerGun: false,
      lastHandFireMs: 0,
      recoil: 0,
      history: [],
    };
  }

  public getState(): HandTrackerState {
    return this.state;
  }

  public getSource(): AimSource {
    return this.source;
  }

  public setSource(source: AimSource): void {
    this.source = source;
    this.state.source = source;
    if (source === 'mouse') {
      this.state.ready = true;
      this.state.error = null;
      this.state.statusText = 'Mouse Aim active (Click, Space, or yell PEW!)';
    } else {
      this.state.statusText = this.state.cameraActive
        ? 'Point your finger-gun at the screen!'
        : 'Camera not started';
    }
  }

  public setDualWield(enabled: boolean): void {
    this.dualWieldEnabled = enabled;
  }

  public isDualWield(): boolean {
    return this.dualWieldEnabled;
  }

  public setMousePosition(nx: number, ny: number): void {
    this.mousePos.x = clamp(nx, 0, 1);
    this.mousePos.y = clamp(ny, 0, 1);
  }

  public addRecoil(reticleId: number): void {
    if (this.source === 'mouse') {
      this.mouseRecoil = 1;
      return;
    }
    const slot = this.slots[reticleId];
    if (slot) slot.recoil = 1;
  }

  public async ensureModelLoaded(forceCpu = false): Promise<void> {
    if ((this.landmarker && !forceCpu) || this.initializing) return;
    this.initializing = true;
    this.state.statusText = forceCpu
      ? 'Switching Hand AI to CPU mode...'
      : 'Loading MediaPipe Hand AI...';

    try {
      if (this.landmarker) {
        try {
          this.landmarker.close();
        } catch {
          // ignore
        }
        this.landmarker = null;
      }

      const base = import.meta.env.BASE_URL;
      const vision = await FilesetResolver.forVisionTasks(`${base}wasm`);
      const build = async (delegate: 'GPU' | 'CPU') => {
        this.activeDelegate = delegate;
        return HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: `${base}models/hand_landmarker.task`,
            delegate,
          },
          runningMode: 'VIDEO',
          numHands: 2,
          // Lower thresholds help built-in laptop cams track distant/angled hands reliably
          minHandDetectionConfidence: 0.28,
          minHandPresenceConfidence: 0.28,
          minTrackingConfidence: 0.26,
        });
      };

      const isFirefox = /firefox/i.test(navigator.userAgent);
      if (forceCpu || isFirefox) {
        this.landmarker = await build('CPU');
      } else {
        try {
          this.landmarker = await build('GPU');
        } catch {
          this.landmarker = await build('CPU');
        }
      }

      this.consecutiveErrors = 0;
      this.slowGpuFrames = 0;
      this.state.ready = true;
      this.state.error = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.error = `Failed to load Hand AI: ${msg}`;
      this.state.statusText = this.state.error;
      throw err;
    } finally {
      this.initializing = false;
    }
  }

  public async startWebcam(videoEl: HTMLVideoElement): Promise<boolean> {
    this.videoEl = videoEl;
    this.source = 'webcam';
    this.state.source = 'webcam';
    this.state.error = null;
    this.state.statusText = 'Requesting camera permission...';

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Webcam API unavailable in this browser context.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 960 },
          height: { ideal: 540 },
          frameRate: { ideal: 60 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.stream = stream;
      videoEl.srcObject = stream;
      videoEl.playsInline = true;
      videoEl.muted = true;
      await videoEl.play();

      this.startVideoFramePump(videoEl);
      this.state.cameraActive = true;
      await this.ensureModelLoaded();
      this.state.statusText = 'Finger-gun tracker live! Hold up 1 or 2 hands.';
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.cameraActive = false;
      this.state.error = msg;
      this.state.statusText = `Camera unavailable: ${msg}`;
      return false;
    }
  }

  private startVideoFramePump(videoEl: HTMLVideoElement): void {
    this.stopVideoFramePump();
    this.hasNewVideoFrame = true;
    const vAny = videoEl as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof vAny.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        this.hasNewVideoFrame = true;
        if (this.videoEl === videoEl && this.stream) {
          this.vfcHandle = vAny.requestVideoFrameCallback!(onFrame);
        }
      };
      this.vfcHandle = vAny.requestVideoFrameCallback(onFrame);
    }
  }

  private stopVideoFramePump(): void {
    if (this.vfcHandle !== null && this.videoEl) {
      const vAny = this.videoEl as HTMLVideoElement & {
        cancelVideoFrameCallback?: (handle: number) => void;
      };
      if (typeof vAny.cancelVideoFrameCallback === 'function') {
        try {
          vAny.cancelVideoFrameCallback(this.vfcHandle);
        } catch {
          // ignore
        }
      }
    }
    this.vfcHandle = null;
    this.hasNewVideoFrame = false;
  }

  public stopWebcam(): void {
    this.stopVideoFramePump();
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.state.cameraActive = false;
    this.state.handsDetected = 0;
    this.state.rawMirroredHands = [];
    this.slots[0].active = false;
    this.slots[1].active = false;
  }

  public update(dt: number, nowMs: number): HandTrackerState {
    // Decay visual recoil
    this.mouseRecoil = Math.max(0, this.mouseRecoil - dt * 6.5);
    this.slots[0].recoil = Math.max(0, this.slots[0].recoil - dt * 6.5);
    this.slots[1].recoil = Math.max(0, this.slots[1].recoil - dt * 6.5);

    if (this.source === 'mouse') {
      this.state.handsDetected = 1;
      this.state.rawMirroredHands = [];
      this.state.reticles = [
        {
          id: 0,
          handedness: 'Mouse',
          x: this.mousePos.x,
          y: this.mousePos.y,
          rawX: this.mousePos.x,
          rawY: this.mousePos.y,
          palmSize: 0.15,
          armed: true,
          isFingerGun: true,
          recoil: this.mouseRecoil,
          handTriggered: false,
          handTriggerKind: null,
          fireX: this.mousePos.x,
          fireY: this.mousePos.y,
          lockProgress: 0,
        },
      ];
      return this.state;
    }

    if (
      !this.landmarker ||
      !this.videoEl ||
      !this.state.cameraActive ||
      this.videoEl.readyState < 2 ||
      this.videoEl.videoWidth <= 0 ||
      this.videoEl.videoHeight <= 0
    ) {
      this.state.reticles = [];
      return this.state;
    }

    const videoTime = this.videoEl.currentTime;
    const triggerInfo: [
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
    ] = [
      { kind: null, fireX: this.slots[0].x, fireY: this.slots[0].y },
      { kind: null, fireX: this.slots[1].x, fireY: this.slots[1].y },
    ];

    const usesVfc = this.vfcHandle !== null;
    const shouldInfer = usesVfc
      ? this.hasNewVideoFrame || nowMs - this.lastInferMs >= 45
      : videoTime !== this.lastVideoTime || nowMs - this.lastInferMs >= 33;

    if (shouldInfer) {
      this.hasNewVideoFrame = false;
      this.lastVideoTime = videoTime;
      this.lastInferMs = nowMs;
      const ts = Math.max(this.lastDetectTs + 1, Math.floor(nowMs));
      this.lastDetectTs = ts;

      try {
        const t0 = performance.now();
        const res = this.landmarker.detectForVideo(this.videoEl, ts);
        const inferMs = performance.now() - t0;
        this.consecutiveErrors = 0;

        if (this.activeDelegate === 'GPU') {
          if (inferMs > 48) {
            this.slowGpuFrames += 1;
            if (this.slowGpuFrames >= 10) {
              void this.ensureModelLoaded(true);
            }
          } else {
            this.slowGpuFrames = Math.max(0, this.slowGpuFrames - 1);
          }
        }

        const maxHands = this.dualWieldEnabled ? 2 : 1;
        const detectedCount = Math.min(maxHands, res.landmarks?.length ?? 0);
        this.state.handsDetected = detectedCount;
        this.state.rawMirroredHands = [];

        const seenSlots = new Set<number>();

        for (let i = 0; i < detectedCount; i++) {
          const lms = res.landmarks[i];
          const rawLabel = res.handedness?.[i]?.[0]?.categoryName ?? (i === 0 ? 'Right' : 'Left');
          // In mirrored selfie view, MediaPipe's label is flipped relative to user's own hand
          const userHand: 'Left' | 'Right' = rawLabel === 'Left' ? 'Right' : 'Left';

          // Assign Right hand -> slot 0, Left hand -> slot 1 (fallback to free slot if same label)
          let slotIdx = userHand === 'Right' ? 0 : 1;
          if (seenSlots.has(slotIdx)) {
            slotIdx = slotIdx === 0 ? 1 : 0;
          }
          seenSlots.add(slotIdx);

          const mirrored = lms.map((p) => ({ x: 1 - p.x, y: p.y }));
          this.state.rawMirroredHands.push({ handedness: userHand, landmarks: mirrored });

          const fired = this.updateSlotFromLandmarks(this.slots[slotIdx], lms, userHand, dt, nowMs);
          triggerInfo[slotIdx] = fired;
        }

        for (let s = 0; s < 2; s++) {
          // 240ms dropout grace so brief motion-blur or low-cam flicker doesn't kill your crosshair!
          if (!seenSlots.has(s) && nowMs - this.slots[s].lastSeenMs > 240) {
            this.slots[s].active = false;
            this.slots[s].history = [];
          }
        }

        if (detectedCount === 0) {
          this.state.statusText = 'Raise your finger-gun into camera view!';
        } else if (detectedCount === 2) {
          this.state.statusText = 'DUAL WIELD! Flick UP, drop thumb, or yell PEW!';
        } else {
          this.state.statusText = 'Locked! Flick finger-gun UP or drop thumb to fire!';
        }
      } catch (err) {
        this.consecutiveErrors += 1;
        console.warn('HandTracker detectForVideo error:', err);
        if (this.consecutiveErrors >= 3 && this.activeDelegate === 'GPU') {
          void this.ensureModelLoaded(true);
        }
      }
    }

    const reticles: AimReticle[] = [];
    for (let s = 0; s < 2; s++) {
      const slot = this.slots[s];
      if (!slot.active) continue;
      const trig = triggerInfo[s];
      reticles.push({
        id: s,
        handedness: slot.handedness,
        x: slot.x,
        y: slot.y,
        rawX: slot.rawX,
        rawY: slot.rawY,
        palmSize: slot.palmSize,
        armed: slot.armed,
        isFingerGun: slot.isFingerGun,
        recoil: slot.recoil,
        handTriggered: trig.kind !== null,
        handTriggerKind: trig.kind,
        fireX: trig.kind ? trig.fireX : slot.x,
        fireY: trig.kind ? trig.fireY : slot.y,
        lockProgress: 0,
      });
    }
    this.state.reticles = reticles;
    return this.state;
  }

  private updateSlotFromLandmarks(
    slot: SmoothedHandSlot,
    lms: NormalizedLandmark[],
    handedness: 'Left' | 'Right',
    dt: number,
    nowMs: number
  ): { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number } {
    const wrist = lms[0];
    const thumbTip = lms[4];
    const indexMcp = lms[5];
    const indexPip = lms[6];
    const indexTip = lms[8];
    const middleMcp = lms[9];
    const ringMcp = lms[13];
    const ringTip = lms[16];
    const pinkyMcp = lms[17];
    const pinkyTip = lms[20];

    const dist2d = (a: NormalizedLandmark, b: NormalizedLandmark) =>
      Math.hypot(a.x - b.x, a.y - b.y);

    // Rotation-resistant palm scale proxy for distance Z estimation (max of height & width)
    const rawPalmScale = Math.max(
      0.035,
      dist2d(wrist, middleMcp),
      dist2d(indexMcp, pinkyMcp) * 1.18
    );

    // Mirrored index fingertip + gentle directional lead from knuckle -> tip
    const tipMx = 1 - indexTip.x;
    const tipMy = indexTip.y;
    const mcpMx = 1 - indexMcp.x;
    const mcpMy = indexMcp.y;

    const rawAimX = tipMx + (tipMx - mcpMx) * 0.22;
    const rawAimY = tipMy + (tipMy - mcpMy) * 0.18;

    if (!Number.isFinite(rawAimX) || !Number.isFinite(rawAimY) || !Number.isFinite(rawPalmScale)) {
      return { kind: null, fireX: slot.x, fireY: slot.y };
    }

    // Smooth palm size slowly (0.45s time constant) so slight wrist rotation doesn't wobble aim,
    // while stepping closer/farther adapts cleanly via pinhole camera geometry!
    if (!slot.active) {
      slot.palmSize = rawPalmScale;
      slot.rawX = rawAimX;
      slot.rawY = rawAimY;
    } else {
      const palmAlpha = 1 - Math.exp(-2.4 * Math.max(dt, 0.008));
      slot.palmSize += (rawPalmScale - slot.palmSize) * palmAlpha;
      const rawAlpha = 1 - Math.exp(-16 * Math.max(dt, 0.008));
      slot.rawX += (rawAimX - slot.rawX) * rawAlpha;
      slot.rawY += (rawAimY - slot.rawY) * rawAlpha;
    }

    // Pinhole-camera distance compensation:
    const cal = this.calibration;
    const distScale = cal.autoDistance
      ? clamp(slot.palmSize / Math.max(0.04, cal.refPalmSize), 0.62, 1.58)
      : 1.0;

    const effCenterX = 0.5 + (cal.centerRawX - 0.5) * distScale;
    const effCenterY = 0.5 + (cal.centerRawY - 0.5) * distScale;
    const effHalfSpanX = Math.max(0.06, cal.halfSpanX * distScale);
    const effHalfSpanY = Math.max(0.05, cal.halfSpanY * distScale);

    const targetX = clamp(0.5 + (rawAimX - effCenterX) / (2 * effHalfSpanX), 0.015, 0.985);
    const targetY = clamp(0.5 + (rawAimY - effCenterY) / (2 * effHalfSpanY), 0.02, 0.98);

    if (!slot.active) {
      slot.x = targetX;
      slot.y = targetY;
      slot.active = true;
      slot.history = [];
    } else {
      const dist = Math.hypot(targetX - slot.x, targetY - slot.y);
      const speed = dist / Math.max(dt, 0.008);
      const cutoff = 8.5 + Math.min(32, speed * 14);
      const alpha = 1 - Math.exp(-cutoff * Math.max(dt, 0.008));
      slot.x += (targetX - slot.x) * alpha;
      slot.y += (targetY - slot.y) * alpha;
    }

    slot.handedness = handedness;
    slot.lastSeenMs = nowMs;

    // Finger-gun gesture check
    const palmSize = Math.max(0.04, dist2d(wrist, middleMcp));
    const indexExt = dist2d(wrist, indexTip) > dist2d(wrist, indexPip) * 1.06;
    const ringCurled = dist2d(wrist, ringTip) < dist2d(wrist, ringMcp) * 1.38;
    const pinkyCurled = dist2d(wrist, pinkyTip) < dist2d(wrist, pinkyMcp) * 1.38;

    slot.armed = indexExt || dist2d(indexMcp, indexTip) > palmSize * 0.45;
    slot.isFingerGun = indexExt && (ringCurled || pinkyCurled);

    // Record rolling 280ms history for reliable silent gestures + pre-flick aim-lock!
    const thumbRatio = dist2d(thumbTip, indexMcp) / palmSize;
    slot.history.push({ x: slot.x, y: slot.y, rawY: rawAimY, thumbRatio, t: nowMs });
    while (slot.history.length > 0 && nowMs - slot.history[0].t > 280) {
      slot.history.shift();
    }

    // Helper: fetch the locked aim point ~105ms BEFORE the trigger motion started
    // so flicking your gun upward or dropping your thumb NEVER pulls your shot off target!
    const getPreGestureAim = (lookbackMs: number) => {
      const targetT = nowMs - lookbackMs;
      let best = slot.history[0];
      let bestDiff = Infinity;
      for (const s of slot.history) {
        const diff = Math.abs(s.t - targetT);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = s;
        }
      }
      return best ? { x: best.x, y: best.y } : { x: slot.x, y: slot.y };
    };

    const cooldownOk = nowMs - slot.lastHandFireMs > 340;
    if (cooldownOk && slot.armed && slot.history.length >= 4) {
      // 1. RELATIVE THUMB-HAMMER DROP (works at any angle / distance!)
      let maxThumb = 0;
      for (const s of slot.history) {
        if (nowMs - s.t <= 170 && s.thumbRatio > maxThumb) maxThumb = s.thumbRatio;
      }
      if (maxThumb - thumbRatio > 0.145 && thumbRatio < 0.62) {
        slot.lastHandFireMs = nowMs;
        const locked = getPreGestureAim(85);
        return { kind: 'thumb', fireX: locked.x, fireY: locked.y };
      }

      // 2. RECOIL FLICK-UP ("POW!" upward finger-gun kick — ultra-reliable on laptop cams!)
      // Find sample ~95ms ago
      let prevSample: AimSample | null = null;
      for (const s of slot.history) {
        const age = nowMs - s.t;
        if (age >= 55 && age <= 145) {
          prevSample = s;
          break;
        }
      }
      if (prevSample) {
        const dtSec = Math.max(0.04, (nowMs - prevSample.t) / 1000);
        const dyScreen = slot.y - prevSample.y; // negative = flicked UP!
        const dxScreen = slot.x - prevSample.x;
        const vyUp = -dyScreen / dtSec;
        const vxAbs = Math.abs(dxScreen) / dtSec;

        // Sharp upward kick where vertical kick strongly dominates horizontal travel
        if (dyScreen < -0.055 && vyUp > 0.95 && vyUp > vxAbs * 1.45) {
          slot.lastHandFireMs = nowMs;
          const locked = getPreGestureAim(115);
          return { kind: 'flick', fireX: locked.x, fireY: locked.y };
        }
      }
    }

    return { kind: null, fireX: slot.x, fireY: slot.y };
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
