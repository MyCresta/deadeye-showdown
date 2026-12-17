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

const AIM_CAL_KEYS: Record<TrackingEngine, string> = {
  'pose-arm': 'deadeye_aim_cal_pose_v2',
  'finger-gun': 'deadeye_aim_cal_hand_v2',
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
      refPalmSize: 0.22, // shoulder width reference at ~2m
      autoDistance: true,
    };
  }
  return {
    calibrated: false,
    centerRawX: 0.5,
    centerRawY: 0.58,
    halfSpanX: 0.30,
    halfSpanY: 0.24,
    refPalmSize: 0.145,
    autoDistance: true,
  };
}

interface AimSample {
  x: number;
  y: number;
  rawX: number;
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
  thumbDropConfirm: number;
  recoil: number;
  /** Rolling 320ms history for stillness-verified flicks & pre-gesture aim lock */
  history: AimSample[];
}

export class HandTracker {
  private handLandmarker: HandLandmarker | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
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
  private engine: TrackingEngine = 'pose-arm'; // Default to rock-solid TV / Living-Room Arm Aim!
  private dualWieldEnabled = true;
  private gesturesEnabled = false; // Strictly disabled in Deadeye Hold & during Calibration!
  private calibration: AimCalibration = this.loadSavedCalibration('pose-arm');

  private mousePos = { x: 0.5, y: 0.5 };
  private mouseRecoil = 0;

  private slots: [SmoothedHandSlot, SmoothedHandSlot] = [
    this.createSlot('Right'),
    this.createSlot('Left'),
  ];

  private state: HandTrackerState = {
    source: 'webcam',
    engine: 'pose-arm',
    ready: false,
    cameraActive: false,
    handsDetected: 0,
    reticles: [],
    rawMirroredHands: [],
    error: null,
    statusText: 'Ready to enable webcam tracker (TV Arm Aim)',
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
          typeof parsed.refPalmSize === 'number' &&
          parsed.halfSpanX > 0.03 &&
          parsed.halfSpanY > 0.025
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
    this.engine = engine;
    this.state.engine = engine;
    this.calibration = this.loadSavedCalibration(engine);
    this.slots[0].active = false;
    this.slots[1].active = false;
    this.slots[0].history = [];
    this.slots[1].history = [];
    if (this.state.cameraActive) {
      await this.ensureModelLoaded();
    }
  }

  public setGesturesEnabled(enabled: boolean): void {
    this.gesturesEnabled = enabled;
    if (!enabled) {
      this.slots[0].thumbDropConfirm = 0;
      this.slots[1].thumbDropConfirm = 0;
    }
  }

  /**
   * Solve exact pinhole-camera screen mapping from 2 steady target locks:
   *   p1 aimed at screen (t1x, t1y), p2 aimed at screen (t2x, t2y).
   * Handles camera mounted above a large TV AND living-room distance!
   */
  public applyTwoPointCalibration(
    p1: { rawX: number; rawY: number; palmSize: number; screenX: number; screenY: number },
    p2: { rawX: number; rawY: number; palmSize: number; screenX: number; screenY: number }
  ): { ok: boolean; error?: string } {
    const dRawX = p2.rawX - p1.rawX;
    const dRawY = p2.rawY - p1.rawY;
    const dScrX = p2.screenX - p1.screenX;
    const dScrY = p2.screenY - p1.screenY;

    if (Math.abs(dRawX) < 0.032 || Math.abs(dRawY) < 0.022) {
      return {
        ok: false,
        error: 'Both points were too close together — point clearly at Top-Left, then Bottom-Right!',
      };
    }

    const fullSpanX = dRawX / dScrX;
    const fullSpanY = dRawY / dScrY;
    if (fullSpanX <= 0.04 || fullSpanY <= 0.03) {
      return {
        ok: false,
        error: 'Aimed in reversed order — point at Top-Left (1) first, then Bottom-Right (2)!',
      };
    }

    const halfSpanX = clamp(fullSpanX * 0.5, 0.04, 0.65);
    const halfSpanY = clamp(fullSpanY * 0.5, 0.03, 0.55);
    const centerRawX = p1.rawX + (0.5 - p1.screenX) * fullSpanX;
    const centerRawY = p1.rawY + (0.5 - p1.screenY) * fullSpanY;
    const refPalmSize = clamp((p1.palmSize + p2.palmSize) * 0.5, 0.04, 0.45);

    this.calibration = {
      calibrated: true,
      centerRawX: clamp(centerRawX, 0.12, 0.88),
      centerRawY: clamp(centerRawY, 0.12, 0.9),
      halfSpanX,
      halfSpanY,
      refPalmSize,
      autoDistance: true,
    };

    try {
      localStorage.setItem(AIM_CAL_KEYS[this.engine], JSON.stringify(this.calibration));
    } catch {
      // ignore storage errors
    }
    return { ok: true };
  }

  public resetCalibration(): void {
    this.calibration = defaultCalibration(this.engine);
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
      x: 0.5,
      y: 0.5,
      rawX: 0.5,
      rawY: 0.56,
      palmSize: 0.2,
      handedness,
      armed: false,
      isFingerGun: false,
      lastHandFireMs: 0,
      thumbDropConfirm: 0,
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
        ? 'Point at the screen to aim!'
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
    const hasCurrent =
      this.engine === 'pose-arm' ? this.poseLandmarker !== null : this.handLandmarker !== null;
    if ((hasCurrent && !forceCpu) || this.initializing) return;
    this.initializing = true;
    this.state.statusText = forceCpu
      ? 'Switching Tracker AI to WASM SIMD CPU...'
      : this.engine === 'pose-arm'
        ? 'Loading TV / Room Arm Aim AI...'
        : 'Loading Close-Up Finger-Gun AI...';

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
            numPoses: 1,
            minPoseDetectionConfidence: 0.30,
            minPosePresenceConfidence: 0.30,
            minTrackingConfidence: 0.30,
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
            minHandDetectionConfidence: 0.30,
            minHandPresenceConfidence: 0.30,
            minTrackingConfidence: 0.28,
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
          width: { ideal: this.engine === 'pose-arm' ? 640 : 960 },
          height: { ideal: this.engine === 'pose-arm' ? 360 : 540 },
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
      this.state.statusText =
        this.engine === 'pose-arm'
          ? 'TV Arm Aim live! Point 1 or 2 hands toward the TV!'
          : 'Finger-gun tracker live! Hold up 1 or 2 hands.';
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

    const activeModel = this.engine === 'pose-arm' ? this.poseLandmarker : this.handLandmarker;
    if (
      !activeModel ||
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
        if (this.engine === 'pose-arm' && this.poseLandmarker) {
          const res = this.poseLandmarker.detectForVideo(this.videoEl, ts);
          this.checkGpuSpeed(performance.now() - t0);
          this.processPoseFrame(res.landmarks?.[0] ?? null, dt, nowMs, triggerInfo);
        } else if (this.handLandmarker) {
          const res = this.handLandmarker.detectForVideo(this.videoEl, ts);
          this.checkGpuSpeed(performance.now() - t0);
          this.processHandFrame(res.landmarks ?? [], res.handedness ?? [], dt, nowMs, triggerInfo);
        }
        this.consecutiveErrors = 0;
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
        handTriggered: this.gesturesEnabled && trig.kind !== null,
        handTriggerKind: this.gesturesEnabled ? trig.kind : null,
        fireX: trig.kind ? trig.fireX : slot.x,
        fireY: trig.kind ? trig.fireY : slot.y,
        lockProgress: 0,
      });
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

  /**
   * Rock-solid TV / Living-Room Arm Aim using MediaPipe Pose (works at 1m–4m distance!).
   * Tracks Right Arm -> slot 0, Left Arm -> slot 1 (only activates raised/pointing arms!).
   */
  private processPoseFrame(
    lms: NormalizedLandmark[] | null,
    dt: number,
    nowMs: number,
    triggerInfo: [
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
    ]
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
          const sh = lms[a.indices[0]];
          const el = lms[a.indices[1]];
          const wr = lms[a.indices[2]];
          const idx = lms[a.indices[3]];
          const pnk = lms[a.indices[4]];
          const vis = wr.visibility ?? 0.85;
          const lifted = wr.y < shoulderAvgY + shWidth * 1.15;
          return { ...a, sh, el, wr, idx, pnk, vis, lifted };
        })
        .filter((c) => c.vis > 0.25 && c.lifted && c.wr.x > -0.05 && c.wr.x < 1.05 && c.wr.y > -0.05 && c.wr.y < 1.05);

      // In single-hand mode, pick whichever arm is raised highest!
      let activeCandidates = candidates;
      if (!this.dualWieldEnabled && candidates.length > 1) {
        candidates.sort((a, b) => a.wr.y - b.wr.y);
        activeCandidates = [candidates[0]];
      }

      for (const c of activeCandidates) {
        seenSlots.add(c.slotIdx);
        const idxVis = c.idx.visibility ?? 0;
        let rawAimX: number;
        let rawAimY: number;
        if (idxVis > 0.25) {
          rawAimX = 1 - (c.wr.x * 0.4 + c.idx.x * 0.6);
          rawAimY = c.wr.y * 0.4 + c.idx.y * 0.6;
        } else {
          // Smooth forearm extrapolation when fingers are tiny at TV distance!
          rawAimX = 1 - (c.wr.x + (c.wr.x - c.el.x) * 0.24);
          rawAimY = c.wr.y + (c.wr.y - c.el.y) * 0.24;
        }

        this.state.rawMirroredHands.push({
          handedness: c.label,
          kind: 'arm',
          landmarks: c.indices.map((i) => ({ x: 1 - lms[i].x, y: lms[i].y })),
        });

        triggerInfo[c.slotIdx] = this.updateSlotMapped(
          this.slots[c.slotIdx],
          rawAimX,
          rawAimY,
          shWidth,
          1.0, // no thumb ratio in Pose mode
          c.label,
          true,
          dt,
          nowMs,
          false
        );
      }
    }

    for (let s = 0; s < 2; s++) {
      if (!seenSlots.has(s) && nowMs - this.slots[s].lastSeenMs > 260) {
        this.slots[s].active = false;
        this.slots[s].history = [];
      }
    }

    this.state.handsDetected = seenSlots.size;
    if (seenSlots.size === 0) {
      this.state.statusText = 'Step into view & raise an arm to aim at the screen!';
    } else if (seenSlots.size === 2) {
      this.state.statusText = 'DUAL ARM AIM LOCKED! Hold on target to fire (or yell PEW!)';
    } else {
      this.state.statusText = 'TV Arm Aim locked! Hold steady on targets to shoot!';
    }
  }

  private processHandFrame(
    allLandmarks: NormalizedLandmark[][],
    allHandedness: Array<Array<{ categoryName?: string }>>,
    dt: number,
    nowMs: number,
    triggerInfo: [
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
    ]
  ): void {
    const maxHands = this.dualWieldEnabled ? 2 : 1;
    const detectedCount = Math.min(maxHands, allLandmarks.length);
    this.state.handsDetected = detectedCount;
    this.state.rawMirroredHands = [];
    const seenSlots = new Set<number>();

    for (let i = 0; i < detectedCount; i++) {
      const lms = allLandmarks[i];
      const rawLabel = allHandedness?.[i]?.[0]?.categoryName ?? (i === 0 ? 'Right' : 'Left');
      const userHand: 'Left' | 'Right' = rawLabel === 'Left' ? 'Right' : 'Left';

      let slotIdx = userHand === 'Right' ? 0 : 1;
      if (seenSlots.has(slotIdx)) slotIdx = slotIdx === 0 ? 1 : 0;
      seenSlots.add(slotIdx);

      const mirrored = lms.map((p) => ({ x: 1 - p.x, y: p.y }));
      this.state.rawMirroredHands.push({ handedness: userHand, kind: 'hand', landmarks: mirrored });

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

      const d2 = (a: NormalizedLandmark, b: NormalizedLandmark) => Math.hypot(a.x - b.x, a.y - b.y);
      const rawPalmScale = Math.max(0.035, d2(wrist, middleMcp), d2(indexMcp, pinkyMcp) * 1.18);

      const tipMx = 1 - indexTip.x;
      const tipMy = indexTip.y;
      const mcpMx = 1 - indexMcp.x;
      const mcpMy = indexMcp.y;
      const rawAimX = tipMx + (tipMx - mcpMx) * 0.2;
      const rawAimY = tipMy + (tipMy - mcpMy) * 0.16;

      const palmSize = Math.max(0.04, d2(wrist, middleMcp));
      const indexExt = d2(wrist, indexTip) > d2(wrist, indexPip) * 1.06;
      const ringCurled = d2(wrist, ringTip) < d2(wrist, ringMcp) * 1.38;
      const pinkyCurled = d2(wrist, pinkyTip) < d2(wrist, pinkyMcp) * 1.38;
      const isFingerGun = indexExt && (ringCurled || pinkyCurled);
      const thumbRatio = d2(thumbTip, indexMcp) / palmSize;

      triggerInfo[slotIdx] = this.updateSlotMapped(
        this.slots[slotIdx],
        rawAimX,
        rawAimY,
        rawPalmScale,
        thumbRatio,
        userHand,
        isFingerGun,
        dt,
        nowMs,
        true
      );
    }

    for (let s = 0; s < 2; s++) {
      if (!seenSlots.has(s) && nowMs - this.slots[s].lastSeenMs > 240) {
        this.slots[s].active = false;
        this.slots[s].history = [];
      }
    }

    if (detectedCount === 0) {
      this.state.statusText = 'Raise your finger-gun into camera view!';
    } else if (detectedCount === 2) {
      this.state.statusText = 'DUAL WIELD LOCKED!';
    } else {
      this.state.statusText = 'Finger-gun locked!';
    }
  }

  private updateSlotMapped(
    slot: SmoothedHandSlot,
    rawAimX: number,
    rawAimY: number,
    rawScale: number,
    thumbRatio: number,
    handedness: 'Left' | 'Right',
    isFingerGun: boolean,
    dt: number,
    nowMs: number,
    allowThumbHammer: boolean
  ): { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number } {
    if (!Number.isFinite(rawAimX) || !Number.isFinite(rawAimY) || !Number.isFinite(rawScale)) {
      return { kind: null, fireX: slot.x, fireY: slot.y };
    }

    if (!slot.active) {
      slot.palmSize = rawScale;
      slot.rawX = rawAimX;
      slot.rawY = rawAimY;
    } else {
      const palmAlpha = 1 - Math.exp(-2.0 * Math.max(dt, 0.008));
      slot.palmSize += (rawScale - slot.palmSize) * palmAlpha;
      const rawAlpha = 1 - Math.exp(-15 * Math.max(dt, 0.008));
      slot.rawX += (rawAimX - slot.rawX) * rawAlpha;
      slot.rawY += (rawAimY - slot.rawY) * rawAlpha;
    }

    // Pinhole-camera distance compensation
    const cal = this.calibration;
    const distScale = cal.autoDistance
      ? clamp(slot.palmSize / Math.max(0.04, cal.refPalmSize), 0.55, 1.7)
      : 1.0;

    const effCenterX = 0.5 + (cal.centerRawX - 0.5) * distScale;
    const effCenterY = 0.5 + (cal.centerRawY - 0.5) * distScale;
    const effHalfSpanX = Math.max(0.04, cal.halfSpanX * distScale);
    const effHalfSpanY = Math.max(0.03, cal.halfSpanY * distScale);

    const targetX = clamp(0.5 + (rawAimX - effCenterX) / (2 * effHalfSpanX), 0.015, 0.985);
    const targetY = clamp(0.5 + (rawAimY - effCenterY) / (2 * effHalfSpanY), 0.02, 0.98);

    if (!slot.active) {
      slot.x = targetX;
      slot.y = targetY;
      slot.active = true;
      slot.history = [];
      slot.thumbDropConfirm = 0;
    } else {
      const dist = Math.hypot(targetX - slot.x, targetY - slot.y);
      const speed = dist / Math.max(dt, 0.008);
      // Extra steady deadband when holding aim on a target, snappy when swinging across screen
      const cutoff = dist < 0.012 ? 5.5 : 8.5 + Math.min(28, speed * 12);
      const alpha = 1 - Math.exp(-cutoff * Math.max(dt, 0.008));
      slot.x += (targetX - slot.x) * alpha;
      slot.y += (targetY - slot.y) * alpha;
    }

    slot.handedness = handedness;
    slot.lastSeenMs = nowMs;
    slot.armed = true;
    slot.isFingerGun = isFingerGun;

    slot.history.push({ x: slot.x, y: slot.y, rawX: rawAimX, rawY: rawAimY, thumbRatio, t: nowMs });
    while (slot.history.length > 0 && nowMs - slot.history[0].t > 320) {
      slot.history.shift();
    }

    // Only run flick/thumb triggers when explicitly enabled (NEVER in Deadeye Hold or Calibration!)
    if (!this.gesturesEnabled) {
      return { kind: null, fireX: slot.x, fireY: slot.y };
    }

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

    const cooldownOk = nowMs - slot.lastHandFireMs > 480;
    if (cooldownOk && slot.history.length >= 6) {
      // 1. STRICT RELATIVE THUMB-HAMMER DROP (close-up Finger-Gun mode only, 2-frame confirm!)
      if (allowThumbHammer) {
        let maxThumb = 0;
        for (const s of slot.history) {
          if (nowMs - s.t <= 190 && s.thumbRatio > maxThumb) maxThumb = s.thumbRatio;
        }
        if (maxThumb - thumbRatio > 0.24 && thumbRatio < 0.56) {
          slot.thumbDropConfirm += 1;
          if (slot.thumbDropConfirm >= 2) {
            slot.thumbDropConfirm = 0;
            slot.lastHandFireMs = nowMs;
            const locked = getPreGestureAim(95);
            return { kind: 'thumb', fireX: locked.x, fireY: locked.y };
          }
        } else {
          slot.thumbDropConfirm = 0;
        }
      }

      // 2. STILLNESS-VERIFIED RECOIL FLICK-UP (raw camera units normalized by body/palm scale!)
      // Check that the hand was steady 120ms–260ms ago so simply raising your arm to aim NEVER fires!
      let preStart: AimSample | null = null;
      let preEnd: AimSample | null = null;
      for (const s of slot.history) {
        const age = nowMs - s.t;
        if (age >= 200 && age <= 300 && !preStart) preStart = s;
        if (age >= 75 && age <= 135) preEnd = s;
      }

      if (preStart && preEnd) {
        const scale = Math.max(0.06, slot.palmSize);
        const preMove = Math.hypot(preEnd.rawX - preStart.rawX, preEnd.rawY - preStart.rawY);
        const wasSteady = preMove < scale * 0.28;

        const dtSec = Math.max(0.045, (nowMs - preEnd.t) / 1000);
        const rawDy = rawAimY - preEnd.rawY; // negative = sharp upward kick!
        const rawDx = Math.abs(rawAimX - preEnd.rawX);
        const rawVyUp = -rawDy / dtSec;
        const rawVx = rawDx / dtSec;

        if (
          wasSteady &&
          rawDy < -scale * 0.30 &&
          rawVyUp > scale * 2.4 &&
          rawVyUp > rawVx * 2.0
        ) {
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
