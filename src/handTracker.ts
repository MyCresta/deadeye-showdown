import {
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import {
  type AimCalibration,
  type AimReticle,
  type AimSource,
  type HandTrackerState,
  type TrackingEngine,
} from './types';
import { PlayerLock, inFrame, visible } from './playerLock';
import { AimFilter, RaiseTrigger } from './aim';

const AIM_CAL_KEYS: Record<TrackingEngine, string> = {
  'pose-arm': 'deadeye_aim_cal_pose_v2',
  'finger-gun': 'deadeye_aim_cal_hand_v4',
};

const POSE_LM = {
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_PINKY: 17,
  RIGHT_PINKY: 18,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
} as const;

// Default calibration assumes a webcam mounted ABOVE a monitor or TV
function defaultCalibration(engine: TrackingEngine): AimCalibration {
  if (engine === 'pose-arm') {
    return {
      calibrated: false,
      centerRawX: 0.5,
      centerRawY: 0.56,
      halfSpanX: 0.28,
      halfSpanY: 0.22,
    };
  }
  return {
    calibrated: false,
    centerRawX: 0.5,
    centerRawY: 0.45,
    halfSpanX: 0.28,
    halfSpanY: 0.28,
  };
}

interface SmoothedHandSlot {
  active: boolean;
  lastSeenMs: number;
  aim: AimFilter;
  rawX: number;
  rawY: number;
  knuckles: { x: number; y: number };
  shoulderWidth: number;
  scaleSamples: number;
  handedness: 'Left' | 'Right';
  recoil: number;
}

export class HandTracker {
  private handLandmarker: HandLandmarker | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
  private readonly player = new PlayerLock();
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private initializing: Promise<void> | null = null;
  private activeDelegate: 'GPU' | 'CPU' = 'GPU';
  private lastVideoTime = -1;
  private lastInferMs = 0;
  private framePending = false;
  private vfcHandle: number | null = null;
  private slowGpuFrames = 0;
  private lastDetectTs = 0;
  private consecutiveErrors = 0;

  private source: AimSource = 'webcam';
  private engine: TrackingEngine = 'finger-gun';
  private dualWieldEnabled = false;
  private raiseEnabled = false;
  private readonly raise = new RaiseTrigger();
  public raisedThisFrame = false;
  private calibration: AimCalibration = this.loadSavedCalibration(this.engine);

  private mousePos = { x: 0.5, y: 0.5 };
  private mouseRecoil = 0;

  private slots: [SmoothedHandSlot, SmoothedHandSlot] = [
    this.createSlot('Right'),
    this.createSlot('Left'),
  ];

  private state: HandTrackerState = {
    source: 'webcam',
    engine: this.engine,
    ready: false,
    cameraActive: false,
    handsDetected: 0,
    reticles: [],
    rawMirroredHands: [],
    error: null,
    statusText: 'Enable the camera to aim with your fingertip',
  };

  private loadSavedCalibration(engine: TrackingEngine): AimCalibration {
    try {
      const raw = localStorage.getItem(AIM_CAL_KEYS[engine]);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AimCalibration>;
        if (
          typeof parsed.centerRawX === 'number' &&
          typeof parsed.centerRawY === 'number' &&
          typeof parsed.halfSpanX === 'number' &&
          typeof parsed.halfSpanY === 'number' &&
          parsed.halfSpanX > 0.03 &&
          parsed.halfSpanY > 0.025
        ) {
          return {
            calibrated: Boolean(parsed.calibrated),
            centerRawX: parsed.centerRawX,
            centerRawY: parsed.centerRawY,
            halfSpanX: parsed.halfSpanX,
            halfSpanY: parsed.halfSpanY,
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultCalibration(engine);
  }

  public getCalibration(): AimCalibration {
    return { ...this.calibration };
  }

  public getEngine(): TrackingEngine {
    return this.engine;
  }

  public async setEngine(engine: TrackingEngine): Promise<void> {
    if (this.engine === engine) return;
    this.player.reset();
    this.engine = engine;
    this.state.engine = engine;
    this.state.rawMirroredHands = [];
    this.state.reticles = [];
    this.state.handsDetected = 0;
    this.calibration = this.loadSavedCalibration(engine);
    this.slots[0].active = false;
    this.slots[1].active = false;
    this.raise.reset();
    if (this.state.cameraActive) {
      await this.ensureModelLoaded();
    }
  }

  public setRaiseEnabled(enabled: boolean): void {
    this.raiseEnabled = enabled;
    this.raise.reset();
  }

  public calibrationHint(
    first: { rawX: number; rawY: number },
    second: { rawX: number; rawY: number }
  ): string {
    const finger = this.engine === 'finger-gun';
    const right = second.rawX - first.rawX < (finger ? 0.10 : 0.032);
    const down = second.rawY - first.rawY < (finger ? 0.09 : 0.022);
    if (right && down) return 'Move your hand down and to the right.';
    if (right) return 'Move your hand farther right.';
    if (down) return 'Move your hand a little lower.';
    return '';
  }

  // Map two comfortable hand positions to the two calibration targets.
  public applyTwoPointCalibration(
    p1: { rawX: number; rawY: number; screenX: number; screenY: number },
    p2: { rawX: number; rawY: number; screenX: number; screenY: number }
  ): { ok: boolean; error?: string } {
    const dRawX = p2.rawX - p1.rawX;
    const dRawY = p2.rawY - p1.rawY;
    const dScrX = p2.screenX - p1.screenX;
    const dScrY = p2.screenY - p1.screenY;

    const hint = this.calibrationHint(p1, p2);
    if (hint) return { ok: false, error: hint };

    const fullSpanX = dRawX / dScrX;
    const fullSpanY = dRawY / dScrY;

    const halfSpanX = clamp(fullSpanX * 0.5, 0.04, 0.65);
    const halfSpanY = clamp(fullSpanY * 0.5, 0.03, 0.55);
    const centerRawX = p1.rawX + (0.5 - p1.screenX) * fullSpanX;
    const centerRawY = p1.rawY + (0.5 - p1.screenY) * fullSpanY;

    this.calibration = {
      calibrated: true,
      centerRawX: clamp(centerRawX, 0.12, 0.88),
      centerRawY: clamp(centerRawY, 0.12, 0.9),
      halfSpanX,
      halfSpanY,
    };

    for (const slot of this.slots) slot.active = false;
    try {
      localStorage.setItem(AIM_CAL_KEYS[this.engine], JSON.stringify(this.calibration));
    } catch {
      // ignore storage errors
    }
    return { ok: true };
  }

  public resetCalibration(): void {
    this.calibration = defaultCalibration(this.engine);
    for (const slot of this.slots) slot.active = false;
    try {
      localStorage.removeItem(AIM_CAL_KEYS[this.engine]);
    } catch {
      // ignore
    }
  }

  private createSlot(handedness: 'Left' | 'Right'): SmoothedHandSlot {
    return {
      active: false,
      lastSeenMs: 0,
      aim: new AimFilter(),
      rawX: 0.5,
      rawY: 0.56,
      knuckles: { x: 0.5, y: 0.5 },
      shoulderWidth: 0,
      scaleSamples: 0,
      handedness,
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
        ? 'Point at the screen to aim!'
        : 'Camera not started';
    }
  }

  public setDualWield(enabled: boolean): void {
    if (enabled === this.dualWieldEnabled) return;
    this.dualWieldEnabled = enabled;
    for (const slot of this.slots) slot.active = false;
    this.raise.reset();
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
    // The start screen lets players switch while the first model is loading.
    // Check the selected engine again when the in-flight request finishes.
    while (this.initializing) await this.initializing;
    const hasCurrent =
      this.engine === 'pose-arm' ? this.poseLandmarker !== null : this.handLandmarker !== null;
    if (hasCurrent && !forceCpu) return;
    this.initializing = this.loadModel(forceCpu);
    try {
      await this.initializing;
    } finally {
      this.initializing = null;
    }
  }

  private async loadModel(forceCpu: boolean): Promise<void> {
    this.state.statusText = forceCpu
      ? 'Switching Tracker AI to WASM SIMD CPU...'
      : this.engine === 'pose-arm'
        ? 'Loading TV / Room Arm Aim AI...'
        : 'Loading Fingertip...';

    try {
      const base = import.meta.env.BASE_URL;
      const vision = await FilesetResolver.forVisionTasks(`${base}wasm`);
      const isFirefox = /firefox/i.test(navigator.userAgent);

      if (this.engine === 'pose-arm') {
        if (this.poseLandmarker) {
          try {
            this.poseLandmarker.close();
          } catch {
            // ignore
          }
          this.poseLandmarker = null;
        }
        const buildPose = async (delegate: 'GPU' | 'CPU') => {
          this.activeDelegate = delegate;
          return PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: `${base}models/pose_landmarker_lite.task`,
              delegate,
            },
            runningMode: 'VIDEO',
            numPoses: 2,
            minPoseDetectionConfidence: 0.32,
            minPosePresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });
        };
        if (forceCpu || isFirefox) {
          this.poseLandmarker = await buildPose('CPU');
        } else {
          try {
            this.poseLandmarker = await buildPose('GPU');
          } catch {
            this.poseLandmarker = await buildPose('CPU');
          }
        }
      } else {
        if (this.handLandmarker) {
          try {
            this.handLandmarker.close();
          } catch {
            // ignore
          }
          this.handLandmarker = null;
        }
        const buildHand = async (delegate: 'GPU' | 'CPU') => {
          this.activeDelegate = delegate;
          return HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: `${base}models/hand_landmarker.task`,
              delegate,
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.35,
            minHandPresenceConfidence: 0.45,
            minTrackingConfidence: 0.45,
          });
        };
        if (forceCpu || isFirefox) {
          this.handLandmarker = await buildHand('CPU');
        } else {
          try {
            this.handLandmarker = await buildHand('GPU');
          } catch {
            this.handLandmarker = await buildHand('CPU');
          }
        }
      }

      this.consecutiveErrors = 0;
      this.slowGpuFrames = 0;
      this.state.ready = true;
      this.state.error = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.error = `Failed to load Aim AI: ${msg}`;
      this.state.statusText = this.state.error;
      throw err;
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
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.stream = stream;
      videoEl.srcObject = stream;
      videoEl.playsInline = true;
      videoEl.muted = true;
      await videoEl.play();

      // Keep the preview and normalized overlay in the same camera coordinates.
      videoEl.parentElement!.style.aspectRatio = `${videoEl.videoWidth} / ${videoEl.videoHeight}`;

      this.startVideoFramePump(videoEl);
      this.state.cameraActive = true;
      await this.ensureModelLoaded();
      this.state.statusText =
        this.engine === 'pose-arm'
          ? 'Raise an arm to aim with your wrist.'
          : 'Show your index finger and move your hand to aim.';
      return true;
    } catch (err) {
      this.stopWebcam();
      const msg = err instanceof Error ? err.message : String(err);
      this.state.error = msg;
      this.state.statusText = `Camera unavailable — ${msg}`;
      return false;
    }
  }

  private startVideoFramePump(videoEl: HTMLVideoElement): void {
    this.stopVideoFramePump();
    this.player.reset();
    this.lastVideoTime = -1;
    this.lastInferMs = 0;
    this.framePending = true;
    if (typeof videoEl.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (this.videoEl === videoEl && this.stream) {
          this.framePending = true;
          this.vfcHandle = videoEl.requestVideoFrameCallback(onFrame);
        }
      };
      this.vfcHandle = videoEl.requestVideoFrameCallback(onFrame);
    }
  }

  private stopVideoFramePump(): void {
    if (this.vfcHandle !== null) this.videoEl?.cancelVideoFrameCallback(this.vfcHandle);
    this.vfcHandle = null;
    this.framePending = false;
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
    this.state.statusText = 'Camera off';
    this.state.reticles = [];
    this.state.handsDetected = 0;
    this.state.rawMirroredHands = [];
    this.slots[0].active = false;
    this.slots[1].active = false;
  }

  public update(dt: number, nowMs: number): HandTrackerState {
    this.raisedThisFrame = false;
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
          sampleMs: nowMs,
          recoil: this.mouseRecoil,
          lockProgress: 0,
        },
      ];
      return this.state;
    }

    const activeModel = this.engine === 'pose-arm' ? this.poseLandmarker : this.handLandmarker;
    if (!activeModel || !this.videoEl || !this.state.cameraActive) {
      this.state.reticles = [];
      return this.state;
    }

    const video = this.videoEl;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      this.state.reticles = [];
      this.state.handsDetected = 0;
      this.state.rawMirroredHands = [];
      this.state.statusText = 'Waiting for camera video';
      return this.state;
    }

    // Each callback announces a new frame, even when mediaTime repeats.
    // Consume the newest frame once and time the filter on the game clock.
    const fresh = this.vfcHandle === null ? video.currentTime !== this.lastVideoTime : this.framePending;
    if (fresh) {
      this.framePending = false;
      this.lastVideoTime = video.currentTime;
      const frameDt = Math.min(0.1, (nowMs - this.lastInferMs) / 1000);
      this.lastInferMs = nowMs;
      const ts = Math.max(this.lastDetectTs + 1, Math.floor(nowMs));
      this.lastDetectTs = ts;

      try {
        const t0 = performance.now();
        if (this.engine === 'pose-arm' && this.poseLandmarker) {
          const res = this.poseLandmarker.detectForVideo(this.videoEl, ts);
          this.checkGpuSpeed(performance.now() - t0);
          this.processPoseFrame(this.player.select(res.landmarks, nowMs), frameDt, nowMs);
        } else if (this.handLandmarker) {
          const res = this.handLandmarker.detectForVideo(this.videoEl, ts);
          this.checkGpuSpeed(performance.now() - t0);
          this.processHandFrame(res.landmarks ?? [], res.handedness ?? [], frameDt, nowMs);
        }
        this.consecutiveErrors = 0;
      } catch (err) {
        this.consecutiveErrors += 1;
        this.state.statusText = 'Tracking error — restart the camera';
        console.warn('HandTracker detectForVideo error:', err);
        if (this.consecutiveErrors === 3 && this.activeDelegate === 'GPU') {
          void this.ensureModelLoaded(true);
        }
      }
    }

    // Do not feed stale coordinates to the hold or gesture triggers.
    const reticles: AimReticle[] = [];
    for (let s = 0; s < 2; s++) {
      const slot = this.slots[s];
      if (!slot.active) continue;
      if (nowMs - slot.lastSeenMs > 300) slot.active = false;
      if (nowMs - slot.lastSeenMs > 120 || slot.lastSeenMs < this.lastInferMs) continue;
      slot.aim.advance(dt);
      reticles.push({
        id: s,
        handedness: slot.handedness,
        x: slot.aim.x,
        y: slot.aim.y,
        rawX: slot.rawX,
        rawY: slot.rawY,
        sampleMs: slot.lastSeenMs,
        recoil: slot.recoil,
        lockProgress: 0,
      });
    }
    if (!reticles.length) {
      this.state.handsDetected = 0;
      this.state.rawMirroredHands = [];
      if (nowMs - this.lastInferMs > 120) this.state.statusText = 'Waiting for camera frames';
    }
    if (this.raiseEnabled && reticles.length) {
      this.state.statusText = this.raise.ready ? 'Lift free hand to fire' : 'Lower free hand into view';
    }
    this.state.reticles = reticles;
    return this.state;
  }

  private checkGpuSpeed(inferMs: number): void {
    if (this.activeDelegate === 'GPU') {
      if (inferMs > 140) {
        this.slowGpuFrames += 1;
        if (this.slowGpuFrames >= 25) {
          this.slowGpuFrames = 0;
          void this.ensureModelLoaded(true);
        }
      } else {
        this.slowGpuFrames = 0;
      }
    }
  }

  // Arm Aim uses the raised wrist. Right arm is slot 0, left arm is slot 1.
  private processPoseFrame(
    lms: NormalizedLandmark[] | null,
    dt: number,
    nowMs: number
  ): void {
    this.state.rawMirroredHands = [];
    const seenSlots = new Set<number>();

    if (lms && lms.length > 20) {
      const lSh = lms[POSE_LM.LEFT_SHOULDER];
      const rSh = lms[POSE_LM.RIGHT_SHOULDER];
      const shWidth = clamp(Math.hypot(lSh.x - rSh.x, lSh.y - rSh.y), 0.055, 0.55);
      const shoulderAvgY = (lSh.y + rSh.y) * 0.5;

      const arms: Array<{
        slotIdx: 0 | 1;
        label: 'Right' | 'Left';
        indices: [number, number, number, number, number];
      }> = [
        {
          slotIdx: 0,
          label: 'Right',
          indices: [
            POSE_LM.RIGHT_SHOULDER,
            POSE_LM.RIGHT_ELBOW,
            POSE_LM.RIGHT_WRIST,
            POSE_LM.RIGHT_INDEX,
            POSE_LM.RIGHT_PINKY,
          ],
        },
        {
          slotIdx: 1,
          label: 'Left',
          indices: [
            POSE_LM.LEFT_SHOULDER,
            POSE_LM.LEFT_ELBOW,
            POSE_LM.LEFT_WRIST,
            POSE_LM.LEFT_INDEX,
            POSE_LM.LEFT_PINKY,
          ],
        },
      ];

      // Determine which arms are lifted to aim (wrist above waist level)
      const candidates = arms
        .map((a) => {
          const wr = lms[a.indices[2]];
          const aspect = this.videoEl!.videoWidth / this.videoEl!.videoHeight;
          const lifted = wr.y < shoulderAvgY + shWidth * aspect;
          return { ...a, wr, lifted };
        })
        .filter((c) => c.lifted && visible(c.wr));

      // Keep using the selected arm until it drops out of the aiming zone.
      let activeCandidates = candidates;
      if (!this.dualWieldEnabled) {
        const current = this.slots.findIndex((slot) => slot.active);
        activeCandidates = current >= 0
          ? candidates.filter((c) => c.slotIdx === current)
          : candidates.sort((a, b) => a.wr.y - b.wr.y).slice(0, 1);
      }

      for (const c of activeCandidates) {
        if (this.raiseEnabled) {
          const other = lms[c.slotIdx === 0 ? POSE_LM.LEFT_WRIST : POSE_LM.RIGHT_WRIST];
          if (visible(other)) {
            const aspect = this.videoEl!.videoWidth / this.videoEl!.videoHeight;
            this.raisedThisFrame = this.raise.update((shoulderAvgY - other.y) / (shWidth * aspect), nowMs);
          }
        }
        seenSlots.add(c.slotIdx);
        // Use the same joint at every distance so a blurred finger cannot
        // change the aim point.
        const rawAimX = 1 - c.wr.x;
        const rawAimY = c.wr.y;

        this.state.rawMirroredHands.push({
          handedness: c.label,
          kind: 'arm',
          landmarks: c.indices.map((i) => ({ x: 1 - lms[i].x, y: lms[i].y })),
        });

        this.updateSlotMapped(this.slots[c.slotIdx], rawAimX, rawAimY, c.label, dt, nowMs, shWidth);
      }
    }

    this.state.handsDetected = seenSlots.size;
    if (seenSlots.size === 0) {
      this.state.statusText = 'Face the camera and raise one wrist';
    } else if (seenSlots.size === 2) {
      this.state.statusText = 'Both arms tracked';
    } else {
      this.state.statusText = 'Arm tracked';
    }
  }

  private processHandFrame(
    allLandmarks: NormalizedLandmark[][],
    allHandedness: Array<Array<{ categoryName?: string }>>,
    dt: number,
    nowMs: number
  ): void {
    // A close hand can have its wrist below the frame. Only require the
    // fingertip and the two knuckles that actually control this sight.
    const hands = allLandmarks
      .map((lms, i) => ({
        lms,
        label: allHandedness[i]?.[0]?.categoryName === 'Left' ? 'Right' as const : 'Left' as const,
        x: 1 - (lms[5].x + lms[9].x) / 2,
        y: (lms[5].y + lms[9].y) / 2,
      }))
      .filter(({ lms }) => inFrame(lms[5]) && inFrame(lms[9]) && inFrame(lms[8]));

    for (const slot of this.slots) {
      if (nowMs - slot.lastSeenMs > 300) slot.active = false;
    }
    type Hand = typeof hands[number];
    const distance = (slot: SmoothedHandSlot, hand: Hand) =>
      Math.hypot(hand.x - slot.knuckles.x, hand.y - slot.knuckles.y);
    const cost = (slot: SmoothedHandSlot, hand: Hand) => {
      // Prefer continuity over an occasional left/right label flip.
      const mismatch = slot.handedness === hand.label ? 0 : 0.06;
      return slot.active ? distance(slot, hand) + mismatch : 0.25 + mismatch;
    };

    this.state.rawMirroredHands = [];
    const track = (slot: SmoothedHandSlot, hand: Hand) => {
      const { lms, label, x, y } = hand;
      slot.knuckles = { x, y };
      this.state.rawMirroredHands.push({
        handedness: label,
        kind: 'hand',
        landmarks: lms.map((p) => ({ x: 1 - p.x, y: p.y })),
      });
      this.updateSlotMapped(slot, 1 - lms[8].x, lms[8].y, label, dt, nowMs);
    };

    const [a, b] = this.slots;
    const [first, second] = hands;
    if (first && !this.dualWieldEnabled) {
      const rank = (hand: Hand) => a.active ? cost(a, hand) : Math.abs(hand.x - 0.5);
      const swap = second && rank(second) < rank(first);
      const pointer = swap ? second : first;
      const free = swap ? first : second;
      if (!a.active || distance(a, pointer) < 0.18 || a.handedness === pointer.label) {
        if (!a.active) this.raise.reset();
        track(a, pointer);
        if (this.raiseEnabled && free) {
          this.raisedThisFrame = this.raise.update((0.5 - free.lms[9].y) / 0.4, nowMs);
        }
      }
    } else if (second) {
      const swap = cost(a, second) + cost(b, first) < cost(a, first) + cost(b, second);
      track(a, swap ? second : first);
      track(b, swap ? first : second);
    } else if (first) {
      track(cost(a, first) <= cost(b, first) ? a : b, first);
    }

    this.state.handsDetected = this.state.rawMirroredHands.length;
    this.state.statusText = ['Show your palm and index finger closer to the camera', 'Fingertip tracked', 'Both hands tracked'][this.state.handsDetected];
  }

  private updateSlotMapped(
    slot: SmoothedHandSlot,
    rawAimX: number,
    rawAimY: number,
    handedness: 'Left' | 'Right',
    dt: number,
    nowMs: number,
    shoulderWidth?: number
  ): void {
    const first = !slot.active || nowMs - slot.lastSeenMs > 300;
    const cal = this.calibration;

    // Only Arm Aim estimates reach. Fingertip always uses a fixed range,
    // including after re-acquisition or a change of hand pose.
    let scale = 1;
    if (shoulderWidth !== undefined && !cal.calibrated) {
      if (first) slot.scaleSamples = 0;
      if (slot.scaleSamples < 8) {
        slot.scaleSamples++;
        slot.shoulderWidth += (shoulderWidth - slot.shoulderWidth) / slot.scaleSamples;
      }
      scale = clamp(slot.shoulderWidth / 0.22, 0.55, 1.7);
    }

    const centerX = 0.5 + (cal.centerRawX - 0.5) * scale;
    const centerY = 0.5 + (cal.centerRawY - 0.5) * scale;
    const spanX = 2 * cal.halfSpanX * scale;
    const spanY = 2 * cal.halfSpanY * scale;
    const x = clamp(0.5 + (rawAimX - centerX) / spanX, 0.015, 0.985);
    const y = clamp(0.5 + (rawAimY - centerY) / spanY, 0.02, 0.98);
    const knuckles = this.engine === 'finger-gun' ? {
      x: (slot.knuckles.x - centerX) / spanX,
      y: (slot.knuckles.y - centerY) / spanY,
    } : undefined;
    const noiseX = clamp(0.006 / spanX, 0.018, 0.036);
    const noiseY = clamp(0.008 / spanY, 0.021, 0.042);
    slot.aim.sample(x, y, dt, first, noiseX, noiseY, knuckles);
    slot.rawX = rawAimX;
    slot.rawY = rawAimY;
    slot.active = true;
    slot.handedness = handedness;
    slot.lastSeenMs = nowMs;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
