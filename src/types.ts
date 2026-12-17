export type GameMode = 'duel' | 'saloon';
export type AimSource = 'webcam' | 'mouse';
export type TrackingEngine = 'pose-arm' | 'finger-gun';
export type FireMode = 'hand-silent' | 'mic-and-hand' | 'deadeye-hold';

export interface AimCalibration {
  calibrated: boolean;
  /** Mirrored raw hand coordinate (0..1) corresponding to screen center (0.5, 0.5) */
  centerRawX: number;
  centerRawY: number;
  /** Half-width & half-height of screen in raw camera coords at refPalmSize */
  halfSpanX: number;
  halfSpanY: number;
  /** Reference palm scale at calibration distance for pinhole Z-distance compensation */
  refPalmSize: number;
  /** Whether to dynamically compensate for stepping closer/farther */
  autoDistance: boolean;
}

export interface AimReticle {
  id: number; // 0 = first hand (gold/red), 1 = second hand (cyan/gold)
  handedness: 'Left' | 'Right' | 'Mouse';
  /** Calibrated normalized screen coordinates 0..1 */
  x: number;
  y: number;
  /** Raw mirrored aim point & palm scale (used during 2-point calibration) */
  rawX: number;
  rawY: number;
  palmSize: number;
  /** True when hand is pointing / ready to shoot */
  armed: boolean;
  /** True when classic finger-gun gesture (index out, ring/pinky curled) */
  isFingerGun: boolean;
  /** Visual recoil kick 0..1 */
  recoil: number;
  /** True on the exact frame thumb-hammer OR recoil-flick triggered */
  handTriggered: boolean;
  /** Which hand gesture fired this frame */
  handTriggerKind: 'thumb' | 'flick' | null;
  /** Pre-gesture aim-locked screen coordinate (right before recoil flick / thumb drop!) */
  fireX: number;
  fireY: number;
  /** Optional 0..1 progress ring for Deadeye Auto-Lock hold mode */
  lockProgress: number;
}

export interface HandTrackerState {
  source: AimSource;
  engine: TrackingEngine;
  ready: boolean;
  cameraActive: boolean;
  handsDetected: number;
  reticles: AimReticle[];
  rawMirroredHands: Array<{
    handedness: 'Left' | 'Right';
    kind: 'arm' | 'hand';
    landmarks: Array<{ x: number; y: number }>;
  }>;
  error: string | null;
  statusText: string;
}

export interface MicState {
  active: boolean;
  level: number; // 0..1 current visual meter level
  noiseFloor: number; // 0..1 ambient baseline
  threshold: number; // 0..1 trigger threshold
  sensitivity: number; // 0.1..1.0 user slider
  triggeredThisFrame: boolean;
  lastTriggerMs: number;
  error: string | null;
  statusText: string;
}

export interface ShotEvent {
  x: number; // 0..1 screen coords
  y: number; // 0..1 screen coords
  reticleId: number;
  trigger: 'mic' | 'thumb' | 'flick' | 'hold' | 'click';
}
