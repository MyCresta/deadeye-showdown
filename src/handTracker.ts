import {
  FilesetResolver,
  HandLandmarker,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import { type AimReticle, type AimSource, type HandTrackerState } from './types';

interface SmoothedHandSlot {
  active: boolean;
  x: number;
  y: number;
  handedness: 'Left' | 'Right';
  armed: boolean;
  isFingerGun: boolean;
  thumbCocked: boolean;
  thumbCockTimeMs: number;
  lastThumbFireMs: number;
  recoil: number;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private initializing = false;
  private activeDelegate: 'GPU' | 'CPU' = 'GPU';
  private lastVideoTime = -1;
  private lastDetectTs = 0;
  private consecutiveErrors = 0;

  private source: AimSource = 'webcam';
  private dualWieldEnabled = true;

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

  private createSlot(handedness: 'Left' | 'Right'): SmoothedHandSlot {
    return {
      active: false,
      x: 0.5,
      y: 0.5,
      handedness,
      armed: false,
      isFingerGun: false,
      thumbCocked: false,
      thumbCockTimeMs: 0,
      lastThumbFireMs: 0,
      recoil: 0,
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
          minHandDetectionConfidence: 0.45,
          minHandPresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
      };

      if (forceCpu) {
        this.landmarker = await build('CPU');
      } else {
        try {
          this.landmarker = await build('GPU');
        } catch {
          this.landmarker = await build('CPU');
        }
      }

      this.consecutiveErrors = 0;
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
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.stream = stream;
      videoEl.srcObject = stream;
      videoEl.playsInline = true;
      videoEl.muted = true;
      await videoEl.play();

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

  public stopWebcam(): void {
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
          armed: true,
          isFingerGun: true,
          recoil: this.mouseRecoil,
          thumbTriggered: false,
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
    const triggeredFlags: [boolean, boolean] = [false, false];

    if (videoTime !== this.lastVideoTime) {
      this.lastVideoTime = videoTime;
      const ts = Math.max(this.lastDetectTs + 1, Math.floor(nowMs));
      this.lastDetectTs = ts;

      try {
        const res = this.landmarker.detectForVideo(this.videoEl, ts);
        this.consecutiveErrors = 0;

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
          triggeredFlags[slotIdx] = fired;
        }

        for (let s = 0; s < 2; s++) {
          if (!seenSlots.has(s)) {
            this.slots[s].active = false;
            this.slots[s].thumbCocked = false;
          }
        }

        if (detectedCount === 0) {
          this.state.statusText = 'Raise your finger-gun into camera view!';
        } else if (detectedCount === 2) {
          this.state.statusText = 'DUAL WIELD ACTIVE! Aim both hands & yell PEW!';
        } else {
          this.state.statusText = 'Finger-gun locked! Aim & yell PEW! (or drop thumb)';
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
      reticles.push({
        id: s,
        handedness: slot.handedness,
        x: slot.x,
        y: slot.y,
        armed: slot.armed,
        isFingerGun: slot.isFingerGun,
        recoil: slot.recoil,
        thumbTriggered: triggeredFlags[s],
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
  ): boolean {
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

    // Mirrored index fingertip + slight directional pointing lead from knuckle -> tip
    const tipMx = 1 - indexTip.x;
    const tipMy = indexTip.y;
    const mcpMx = 1 - indexMcp.x;
    const mcpMy = indexMcp.y;

    const leadX = tipMx + (tipMx - mcpMx) * 0.28;
    const leadY = tipMy + (tipMy - mcpMy) * 0.24;

    // Remap comfortable inner camera zone [0.11..0.89] x [0.10..0.88] -> full screen [0..1]
    const targetX = clamp((leadX - 0.11) / 0.78, 0.02, 0.98);
    const targetY = clamp((leadY - 0.10) / 0.78, 0.03, 0.97);

    if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
      return false;
    }

    if (!slot.active) {
      slot.x = targetX;
      slot.y = targetY;
      slot.active = true;
    } else {
      // Adaptive smoothing: ultra-steady when holding target, snappy on quick flicks!
      const dist = Math.hypot(targetX - slot.x, targetY - slot.y);
      const speed = dist / Math.max(dt, 0.008);
      const cutoff = 8.5 + Math.min(32, speed * 14);
      const alpha = 1 - Math.exp(-cutoff * Math.max(dt, 0.008));
      slot.x += (targetX - slot.x) * alpha;
      slot.y += (targetY - slot.y) * alpha;
    }

    slot.handedness = handedness;

    // Finger-gun gesture check
    const dist2d = (a: NormalizedLandmark, b: NormalizedLandmark) =>
      Math.hypot(a.x - b.x, a.y - b.y);

    const palmSize = Math.max(0.04, dist2d(wrist, middleMcp));
    const indexExt = dist2d(wrist, indexTip) > dist2d(wrist, indexPip) * 1.06;
    const ringCurled = dist2d(wrist, ringTip) < dist2d(wrist, ringMcp) * 1.38;
    const pinkyCurled = dist2d(wrist, pinkyTip) < dist2d(wrist, pinkyMcp) * 1.38;

    slot.armed = indexExt || dist2d(indexMcp, indexTip) > palmSize * 0.45;
    slot.isFingerGun = indexExt && (ringCurled || pinkyCurled);

    // Thumb-hammer drop detection (optional silent trigger: thumb up -> snap down!)
    const thumbRatio = dist2d(thumbTip, indexMcp) / palmSize;
    let thumbFired = false;

    if (thumbRatio > 0.72) {
      slot.thumbCocked = true;
      slot.thumbCockTimeMs = nowMs;
    } else if (
      slot.thumbCocked &&
      thumbRatio < 0.53 &&
      slot.armed &&
      nowMs - slot.lastThumbFireMs > 280 &&
      nowMs - slot.thumbCockTimeMs < 1500
    ) {
      slot.thumbCocked = false;
      slot.lastThumbFireMs = nowMs;
      thumbFired = true;
    }

    return thumbFired;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
