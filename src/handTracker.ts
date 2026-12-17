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
import { GestureTrigger } from './gestureTrigger';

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

interface SmoothedHandSlot {
  active: boolean;
  lastSeenMs: number;
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  palmSize: number;
  handedness: 'Left' | 'Right';
  isFingerGun: boolean;
  recoil: number;
  trigger: GestureTrigger;
}

export class HandTracker {
  private handLandmarker: HandLandmarker | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
  private readonly player = new PlayerLock();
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
  private dualWieldEnabled = false;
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
    this.player.reset();
    this.engine = engine;
    this.state.engine = engine;
    this.calibration = this.loadSavedCalibration(engine);
    this.slots[0].active = false;
    this.slots[1].active = false;
    for (const slot of this.slots) slot.trigger.reset();
    if (this.state.cameraActive) {
      await this.ensureModelLoaded();
    }
  }

  public setGesturesEnabled(enabled: boolean): void {
    this.gesturesEnabled = enabled;
    for (const slot of this.slots) slot.trigger.reset();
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
      autoDistance: false,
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
      isFingerGun: false,
      recoil: 0,
      trigger: new GestureTrigger(),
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
    for (const slot of this.slots) slot.trigger.reset();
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
          ? 'TV Arm Aim live! Point 1 or 2 hands toward the TV!'
          : 'Finger-gun tracker live! Hold up 1 or 2 hands.';
      return true;
    } catch (err) {
      this.stopWebcam();
      const msg = err instanceof Error ? err.message : String(err);
      this.state.error = msg;
      this.state.statusText = `Camera unavailable: ${msg}`;
      return false;
    }
  }

  private startVideoFramePump(videoEl: HTMLVideoElement): void {
    this.stopVideoFramePump();
    this.player.reset();
    this.lastVideoTime = -1;
    this.lastInferMs = 0;
    this.hasNewVideoFrame = false;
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
    this.state.reticles = [];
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
      ? this.hasNewVideoFrame
      : videoTime !== this.lastVideoTime;

    if (shouldInfer) {
      this.hasNewVideoFrame = false;
      this.lastVideoTime = videoTime;
      // Filters and velocities run on camera time, independent of display refresh.
      const frameDt = Math.min(0.15, (nowMs - this.lastInferMs) / 1000);
      this.lastInferMs = nowMs;
      const ts = Math.max(this.lastDetectTs + 1, Math.floor(nowMs));
      this.lastDetectTs = ts;

      try {
        const t0 = performance.now();
        if (this.engine === 'pose-arm' && this.poseLandmarker) {
          const res = this.poseLandmarker.detectForVideo(this.videoEl, ts);
          this.checkGpuSpeed(performance.now() - t0);
          this.processPoseFrame(this.player.select(res.landmarks, nowMs), frameDt, nowMs, triggerInfo);
        } else if (this.handLandmarker) {
          const res = this.handLandmarker.detectForVideo(this.videoEl, ts);
          this.checkGpuSpeed(performance.now() - t0);
          this.processHandFrame(res.landmarks ?? [], res.handedness ?? [], frameDt, nowMs, triggerInfo);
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

    // Do not feed stale coordinates to the hold or gesture triggers.
    const reticles: AimReticle[] = [];
    for (let s = 0; s < 2; s++) {
      const slot = this.slots[s];
      if (!slot.active) continue;
      if (nowMs - slot.lastSeenMs > 120 || slot.lastSeenMs < this.lastInferMs) {
        slot.active = false;
        slot.trigger.reset();
        continue;
      }
      const trig = triggerInfo[s];
      reticles.push({
        id: s,
        handedness: slot.handedness,
        x: slot.x,
        y: slot.y,
        rawX: slot.rawX,
        rawY: slot.rawY,
        palmSize: slot.palmSize,
        armed: slot.trigger.progress === 1,
        isFingerGun: slot.isFingerGun,
        recoil: slot.recoil,
        handTriggered: this.gesturesEnabled && trig.kind !== null,
        handTriggerKind: this.gesturesEnabled ? trig.kind : null,
        fireX: trig.kind ? trig.fireX : slot.x,
        fireY: trig.kind ? trig.fireY : slot.y,
        lockProgress: slot.trigger.progress,
      });
    }
    if (!reticles.length) {
      this.state.handsDetected = 0;
      this.state.rawMirroredHands = [];
    }
    if (this.gesturesEnabled && reticles.length) {
      this.state.statusText = reticles.some((r) => r.armed)
        ? this.engine === 'pose-arm' ? 'Ready! Flick up and back' : 'Ready! Drop thumb or flick up and back'
        : 'Hold steady until the green ring fills';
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
          const wr = lms[a.indices[2]];
          const aspect = this.videoEl!.videoWidth / this.videoEl!.videoHeight;
          const lifted = wr.y < shoulderAvgY + shWidth * aspect;
          return { ...a, wr, lifted };
        })
        .filter((c) => c.lifted && visible(c.wr));

      // Keep using the selected arm until it drops out of the aiming zone.
      let activeCandidates = candidates;
      if (!this.dualWieldEnabled && candidates.length > 1) {
        const current = candidates.find((c) => this.slots[c.slotIdx].active);
        activeCandidates = [current ?? candidates.sort((a, b) => a.wr.y - b.wr.y)[0]];
      }

      for (const c of activeCandidates) {
        seenSlots.add(c.slotIdx);
        // Use the same joint at every distance so a blurred finger cannot
        // change the aim point or create a synthetic flick.
        const rawAimX = 1 - c.wr.x;
        const rawAimY = c.wr.y;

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

    this.state.handsDetected = seenSlots.size;
    if (seenSlots.size === 0) {
      this.state.statusText = 'Step into view & raise an arm to aim at the screen!';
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
    nowMs: number,
    triggerInfo: [
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
      { kind: 'thumb' | 'flick' | null; fireX: number; fireY: number },
    ]
  ): void {
    const maxHands = this.dualWieldEnabled ? 2 : 1;
    const hands = allLandmarks
      .map((lms, i) => ({ lms, label: allHandedness[i]?.[0]?.categoryName }))
      .filter(({ lms }) => inFrame(lms[0]) && inFrame(lms[9]) && inFrame(lms[8]));
    if (!this.dualWieldEnabled) {
      const rank = (hand: typeof hands[number]) => {
        const slot = this.slots[hand.label === 'Left' ? 0 : 1];
        return slot.active ? -1 : Math.abs(hand.lms[9].x - 0.5);
      };
      hands.sort((a, b) => rank(a) - rank(b));
    }
    const detectedCount = Math.min(maxHands, hands.length);
    this.state.handsDetected = detectedCount;
    this.state.rawMirroredHands = [];
    const seenSlots = new Set<number>();

    for (let i = 0; i < detectedCount; i++) {
      const { lms, label } = hands[i];
      const rawLabel = label ?? (i === 0 ? 'Right' : 'Left');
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

      const aspect = this.videoEl!.videoWidth / this.videoEl!.videoHeight;
      const d2 = (a: NormalizedLandmark, b: NormalizedLandmark) =>
        Math.hypot(a.x - b.x, (a.y - b.y) / aspect);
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

    if (nowMs - slot.lastSeenMs > 120) slot.active = false;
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

    // Manual calibration locks the range so turning a hand cannot rescale aim.
    const cal = this.calibration;
    const distScale = !cal.calibrated && cal.autoDistance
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
      slot.trigger.reset();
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
    slot.isFingerGun = isFingerGun;
    if (!this.gesturesEnabled || !isFingerGun) {
      slot.trigger.reset();
    } else {
      const shot = slot.trigger.update(
        { x: slot.x, y: slot.y, rawX: rawAimX, rawY: rawAimY, thumbRatio, time: nowMs },
        slot.palmSize,
        allowThumbHammer
      );
      if (shot) return shot;
    }
    return { kind: null, fireX: slot.x, fireY: slot.y };
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
