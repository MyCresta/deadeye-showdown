export type GameMode = 'duel' | 'saloon';
export type AimSource = 'webcam' | 'mouse';
export type TrackingEngine = 'pose-arm' | 'finger-gun';
export type FireMode = 'raise-hand' | 'mic-and-hand' | 'deadeye-hold';

export interface AimCalibration {
  calibrated: boolean;
  /** Mirrored raw hand coordinate (0..1) corresponding to screen center (0.5, 0.5) */
  centerRawX: number;
  centerRawY: number;
  /** Half-width and half-height of the aiming range in camera coordinates */
  halfSpanX: number;
  halfSpanY: number;
}

export interface AimReticle {
  id: number; // 0 = first hand (gold/red), 1 = second hand (cyan/gold)
  handedness: 'Left' | 'Right' | 'Mouse';
  /** Calibrated normalized screen coordinates 0..1 */
  x: number;
  y: number;
  /** Raw mirrored aim point (used during 2-point calibration) */
  rawX: number;
  rawY: number;
  sampleMs: number;
  /** Visual recoil kick 0..1 */
  recoil: number;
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
  trigger: 'mic' | 'raise' | 'hold' | 'click';
}
