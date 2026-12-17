import { HandTracker } from './handTracker';
import { MicPewTrigger } from './micTrigger';
import { WesternSoundFx } from './soundFx';
import {
  type FireMode,
  type GameMode,
  type ShotEvent,
} from './types';
import {
  type ActiveTarget,
  OUTLAW_ROSTER,
  SALOON_SLOTS,
  WesternStageRenderer,
} from './westernStage';

type AppPhase = 'menu' | 'duel_standoff' | 'duel_resolve' | 'saloon_active' | 'gameover';

const BEST_BOUNTY_KEY = 'deadeye_best_bounty_v1';
const BEST_DRAW_KEY = 'deadeye_best_draw_v1';

// MediaPipe Hand 21-landmark connections for PiP overlay
const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

class DeadeyeShowdownApp {
  private readonly canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  private readonly reticleOverlay = document.getElementById('reticle-overlay') as HTMLCanvasElement;
  private readonly reticleCtx = this.reticleOverlay.getContext('2d')!;
  private readonly stage: WesternStageRenderer;
  private readonly hands = new HandTracker();
  private readonly mic = new MicPewTrigger();
  private readonly sfx = new WesternSoundFx();

  // DOM elements
  private readonly videoEl = document.getElementById('webcam-video') as HTMLVideoElement;
  private readonly handCanvas = document.getElementById('hand-canvas') as HTMLCanvasElement;
  private readonly handCtx = this.handCanvas.getContext('2d')!;
  private readonly pipPanel = document.getElementById('pip-panel')!;
  private readonly pipPlaceholder = document.getElementById('pip-placeholder')!;
  private readonly pipDot = document.getElementById('pip-dot')!;
  private readonly pipStatus = document.getElementById('pip-status')!;
  private readonly dualBadge = document.getElementById('dual-badge')!;

  private readonly micHud = document.getElementById('mic-hud')!;
  private readonly micDot = document.getElementById('mic-dot')!;
  private readonly micFireBadge = document.getElementById('mic-fire-badge')!;
  private readonly vuFill = document.getElementById('vu-fill')!;
  private readonly vuThreshold = document.getElementById('vu-threshold')!;
  private readonly micStatusShort = document.getElementById('mic-status-short')!;
  private readonly micSensHud = document.getElementById('mic-sens-hud') as HTMLInputElement;

  private readonly setupVuFill = document.getElementById('setup-vu-fill')!;
  private readonly setupVuThreshold = document.getElementById('setup-vu-threshold')!;
  private readonly setupPewFlash = document.getElementById('setup-pew-flash')!;
  private readonly micSensSetup = document.getElementById('mic-sens-setup') as HTMLInputElement;
  private readonly setupSensVal = document.getElementById('setup-sens-val')!;
  private readonly setupHwStatus = document.getElementById('setup-hw-status')!;
  private readonly setupBestScore = document.getElementById('setup-best-score')!;
  private readonly setupBestDraw = document.getElementById('setup-best-draw')!;
  private readonly modeDesc = document.getElementById('mode-desc')!;

  private readonly hudTop = document.getElementById('hud-top')!;
  private readonly hudScore = document.getElementById('hud-score')!;
  private readonly hudCombo = document.getElementById('hud-combo')!;
  private readonly hudRound = document.getElementById('hud-round')!;
  private readonly hudFastest = document.getElementById('hud-fastest')!;
  private readonly hudOutlawName = document.getElementById('hud-outlaw-name')!;
  private readonly hudCueText = document.getElementById('hud-cue-text')!;
  private readonly hudLives = document.getElementById('hud-lives')!;

  private readonly centerStamp = document.getElementById('center-stamp')!;
  private readonly stampTop = document.getElementById('stamp-top')!;
  private readonly stampMain = document.getElementById('stamp-main')!;
  private readonly stampSub = document.getElementById('stamp-sub')!;

  private readonly setupOverlay = document.getElementById('setup-overlay')!;
  private readonly gameoverOverlay = document.getElementById('gameover-overlay')!;
  private readonly goScore = document.getElementById('go-score')!;
  private readonly goKills = document.getElementById('go-kills')!;
  private readonly goFastest = document.getElementById('go-fastest')!;
  private readonly goBest = document.getElementById('go-best')!;

  private readonly btnEnableBoth = document.getElementById('btn-enable-both') as HTMLButtonElement;
  private readonly btnEnableMic = document.getElementById('btn-enable-mic') as HTMLButtonElement;
  private readonly btnCalibrateAim = document.getElementById('btn-calibrate-aim') as HTMLButtonElement;
  private readonly btnCalHud = document.getElementById('btn-cal-hud') as HTMLButtonElement;
  private readonly btnCamHud = document.getElementById('btn-cam-hud') as HTMLButtonElement;
  private readonly btnMicHud = document.getElementById('btn-mic-hud') as HTMLButtonElement;
  private readonly btnMute = document.getElementById('btn-mute') as HTMLButtonElement;
  private readonly chkDual = document.getElementById('chk-dual-wield') as HTMLInputElement;

  private readonly calOverlay = document.getElementById('cal-overlay')!;
  private readonly calTarget = document.getElementById('cal-target')!;
  private readonly calTargetNum = document.getElementById('cal-target-num')!;
  private readonly calTitle = document.getElementById('cal-title')!;
  private readonly calFeedback = document.getElementById('cal-feedback')!;
  private readonly fireModeHint = document.getElementById('fire-mode-hint')!;
  private readonly micMeterBlock = document.getElementById('mic-meter-block')!;

  private hoveredMenuBtn: HTMLButtonElement | null = null;
  private lastMenuShootMs = 0;
  private menuDwellSec = 0;

  // Deadeye Auto-Lock dwell timers per reticle slot (0, 1)
  private targetDwell: [
    { uid: number; sec: number; cooldown: number },
    { uid: number; sec: number; cooldown: number },
  ] = [
    { uid: -1, sec: 0, cooldown: 0 },
    { uid: -1, sec: 0, cooldown: 0 },
  ];

  // 2-Point Hold-Steady Light-Gun Calibration State (zero accidental bounce!)
  private calActive = false;
  private calStep: 1 | 2 = 1;
  private calPoint1: { rawX: number; rawY: number; palmSize: number } | null = null;
  private calSteadySec = 0;
  private calCooldownSec = 0;
  private calAnchorRaw: { x: number; y: number } | null = null;
  private readonly calTargets = [
    { x: 0.18, y: 0.20, label: 'POINT AT TARGET 1 (TOP-LEFT)' },
    { x: 0.82, y: 0.80, label: 'POINT AT TARGET 2 (BOTTOM-RIGHT)' },
  ];

  // Game State
  private mode: GameMode = 'duel';
  private fireMode: FireMode = 'hand-silent';
  private phase: AppPhase = 'menu';
  private score = 0;
  private bestBounty = 0;
  private bestDrawSec: number | null = null;
  private matchFastestDraw: number | null = null;
  private combo = 0;
  private lives = 3;
  private round = 0;
  private kills = 0;
  private nextTargetUid = 1;

  private targets: ActiveTarget[] = [];
  private duelWaitTimer = 0;
  private duelFireTriggered = false;
  private resolveTimer = 0;
  private saloonSpawnTimer = 0;
  private saloonBottleTimer = 4.0;
  private micFlashTimer = 0;
  private lastFrameMs = performance.now();

  constructor() {
    this.stage = new WesternStageRenderer(this.canvas);
    this.bestBounty = Number(localStorage.getItem(BEST_BOUNTY_KEY) || '0') || 0;
    const savedDraw = Number(localStorage.getItem(BEST_DRAW_KEY) || '0');
    this.bestDrawSec = savedDraw > 0 ? savedDraw : null;

    this.refreshRecords();
    this.bindUI();
    this.resizeReticleOverlay();
    window.addEventListener('resize', () => this.resizeReticleOverlay());
    this.syncSetupVisibility();
    this.syncFireModeUI();
    this.syncHardwareButtons();

    requestAnimationFrame(this.loop);
  }

  private syncFireModeUI(): void {
    document.querySelectorAll<HTMLButtonElement>('#fire-mode-toggle .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.fire === this.fireMode);
    });
    const useMic = this.fireMode === 'mic-and-hand';
    this.menuDwellSec = 0;
    for (const slot of this.targetDwell) {
      slot.uid = -1;
      slot.sec = 0;
      slot.cooldown = 0;
    }
    this.micMeterBlock.classList.toggle('hidden', !useMic);
    this.micHud.classList.toggle('hidden', !useMic && !this.mic.getState().active);
    this.hands.setGesturesEnabled(this.fireMode === 'hand-silent' && !this.calActive);

    if (this.fireMode === 'deadeye-hold') {
      this.fireModeHint.innerHTML =
        '<strong>Deadeye Hold</strong> fires after 0.40 seconds on a target.';
    } else if (this.fireMode === 'mic-and-hand') {
      this.fireModeHint.innerHTML =
        '<strong>Mic mode</strong> responds to sharp sounds, including background noise. Use in a quiet room.';
    } else {
      this.fireModeHint.innerHTML =
        '<strong>Hold steady</strong> until the green ring fills. Flick up and back, or lower a raised thumb in Finger-Gun mode.';
    }
    const subtitle = document.querySelector<HTMLElement>('.game-subtitle')!;
    subtitle.textContent = this.hands.getSource() === 'mouse'
      ? 'Aim with the mouse and click to shoot.'
      : this.fireModeHint.textContent;
  }

  private resizeReticleOverlay(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxPixels = 1920 * 1080;
    const pixels = w * h * rawDpr * rawDpr;
    const dpr = pixels <= maxPixels ? rawDpr : Math.max(0.5, rawDpr * Math.sqrt(maxPixels / pixels));
    this.reticleOverlay.width = Math.floor(w * dpr);
    this.reticleOverlay.height = Math.floor(h * dpr);
    this.reticleOverlay.style.width = `${w}px`;
    this.reticleOverlay.style.height = `${h}px`;
    this.reticleCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private syncHardwareButtons(): void {
    const camOn = this.hands.getState().cameraActive;
    const micOn = this.mic.getState().active;

    this.btnEnableBoth.textContent = camOn ? '🟢 Camera: ON (Turn Off)' : '📷 Camera: Off (Enable)';
    this.btnEnableBoth.classList.toggle('hw-on', camOn);
    this.btnEnableMic.textContent = micOn ? '🟢 Mic: ON (Turn Off)' : '🎙️ Mic: Off (Enable)';
    this.btnEnableMic.classList.toggle('hw-on', micOn);

    this.btnCamHud.classList.toggle('hw-on', camOn);
    this.btnCamHud.classList.toggle('hw-off', !camOn);
    this.btnCamHud.title = camOn ? 'Camera ON — Click to Turn Off' : 'Camera OFF — Click to Turn On';

    this.btnMicHud.classList.toggle('hw-on', micOn);
    this.btnMicHud.classList.toggle('hw-off', !micOn);
    this.btnMicHud.title = micOn ? 'Mic ON — Click to Turn Off' : 'Mic OFF — Click to Turn On';

    const cal = this.hands.getCalibration();
    this.btnCalibrateAim.textContent = cal.calibrated ? '🎯 Aim Calibrated ✓' : '🎯 Calibrate Aim';
    this.btnCalibrateAim.classList.toggle('calibrated', cal.calibrated);
    this.btnCalHud.classList.toggle('hw-on', cal.calibrated);

    this.pipPlaceholder.classList.toggle('hidden', camOn);
  }

  private async startCalibration(): Promise<void> {
    if (this.hands.getSource() !== 'webcam' || !this.hands.getState().cameraActive) {
      await this.toggleCamera();
      if (!this.hands.getState().cameraActive) return;
    }
    this.calActive = true;
    this.calStep = 1;
    this.calPoint1 = null;
    this.calSteadySec = 0;
    this.calCooldownSec = 0.85;
    this.calAnchorRaw = null;
    this.hands.setGesturesEnabled(false); // Never allow phantom flicks to hijack calibration!
    this.updateCalibrationUI('Point naturally at Target 1 and hold steady for 1 second...');
    this.calOverlay.classList.remove('hidden');
  }

  private closeCalibration(): void {
    this.calActive = false;
    this.calPoint1 = null;
    this.calSteadySec = 0;
    this.calAnchorRaw = null;
    this.calOverlay.classList.add('hidden');
    this.hands.setGesturesEnabled(this.fireMode === 'hand-silent');
    this.syncHardwareButtons();
  }

  private updateCalibrationUI(feedback = ''): void {
    const t = this.calTargets[this.calStep - 1];
    this.calTarget.style.left = `${t.x * 100}%`;
    this.calTarget.style.top = `${t.y * 100}%`;
    this.calTargetNum.textContent = String(this.calStep);
    this.calTitle.textContent = t.label;
    this.calFeedback.textContent = feedback;
  }

  private updateCalibrationHold(dt: number, reticles: ReturnType<HandTracker['getState']>['reticles']): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.reticleCtx.clearRect(0, 0, w, h);

    if (this.calCooldownSec > 0) {
      this.calCooldownSec = Math.max(0, this.calCooldownSec - dt);
      this.calSteadySec = 0;
      this.calAnchorRaw = null;
      return;
    }

    if (reticles.length === 0) {
      this.calSteadySec = 0;
      this.calAnchorRaw = null;
      this.calFeedback.textContent = 'Raise one arm clearly in camera view and point at the target...';
      return;
    }

    const r = reticles[0];
    if (!this.calAnchorRaw) {
      this.calAnchorRaw = { x: r.rawX, y: r.rawY };
      this.calSteadySec = 0;
    } else {
      const drift = Math.hypot(r.rawX - this.calAnchorRaw.x, r.rawY - this.calAnchorRaw.y);
      if (drift < 0.032) {
        this.calSteadySec += dt;
        // Gently track center of steady hold
        this.calAnchorRaw.x += (r.rawX - this.calAnchorRaw.x) * 0.12;
        this.calAnchorRaw.y += (r.rawY - this.calAnchorRaw.y) * 0.12;
      } else {
        this.calAnchorRaw = { x: r.rawX, y: r.rawY };
        this.calSteadySec = Math.max(0, this.calSteadySec - dt * 2.5);
      }
    }

    const HOLD_SEC = 1.1;
    const pct = Math.min(1, this.calSteadySec / HOLD_SEC);
    const t = this.calTargets[this.calStep - 1];
    const tx = t.x * w;
    const ty = t.y * h;

    // Draw crisp emerald steady-lock progress ring directly around the bullseye!
    if (pct > 0.03) {
      this.reticleCtx.save();
      this.reticleCtx.strokeStyle = '#22c55e';
      this.reticleCtx.lineWidth = 7;
      this.reticleCtx.shadowColor = '#22c55e';
      this.reticleCtx.shadowBlur = 16;
      this.reticleCtx.beginPath();
      this.reticleCtx.arc(tx, ty, 52, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
      this.reticleCtx.stroke();
      this.reticleCtx.restore();
      this.calFeedback.textContent = `Hold steady... locking Target ${this.calStep} (${Math.round(pct * 100)}%)`;
    } else {
      this.calFeedback.textContent = `Point at Target ${this.calStep} and hold steady for 1 second (or press Space)`;
    }

    if (this.calSteadySec >= HOLD_SEC) {
      this.captureCalibrationShot();
    }
  }

  private captureCalibrationShot(): void {
    if (this.calCooldownSec > 0) return;
    const reticles = this.hands.getState().reticles;
    if (reticles.length === 0) {
      this.sfx.playFoul();
      this.calFeedback.textContent = 'No arm/hand detected — hold your pointing hand clearly in view!';
      return;
    }

    const r = reticles[0];
    this.mic.suppressBriefly(600);
    this.sfx.playGunshot();
    this.calSteadySec = 0;
    this.calAnchorRaw = null;

    if (this.calStep === 1) {
      this.calPoint1 = { rawX: r.rawX, rawY: r.rawY, palmSize: r.palmSize };
      this.calStep = 2;
      this.calCooldownSec = 1.15; // Give player clean time to move to Target 2!
      this.sfx.playHit(1);
      this.updateCalibrationUI('✓ Target 1 locked! Now point at Bottom-Right & hold steady...');
      return;
    }

    if (this.calStep === 2 && this.calPoint1) {
      const res = this.hands.applyTwoPointCalibration(
        { ...this.calPoint1, screenX: this.calTargets[0].x, screenY: this.calTargets[0].y },
        { rawX: r.rawX, rawY: r.rawY, palmSize: r.palmSize, screenX: this.calTargets[1].x, screenY: this.calTargets[1].y }
      );
      if (!res.ok) {
        this.sfx.playFoul();
        this.calStep = 1;
        this.calPoint1 = null;
        this.calCooldownSec = 1.15;
        this.updateCalibrationUI(res.error ?? 'Try again — point at Top-Left, then Bottom-Right!');
        return;
      }

      this.sfx.playVictory();
      this.closeCalibration();
      this.setupHwStatus.textContent =
        '🎯 Aim calibrated to your exact TV & camera position!';
      this.stage.spawnPopText(0.5, 0.45, '🎯 AIM CALIBRATED!', '#22c55e', 1.35);
    }
  }

  private async toggleCamera(): Promise<void> {
    if (this.hands.getState().cameraActive) {
      this.hands.stopWebcam();
      this.syncHardwareButtons();
      this.setupHwStatus.textContent = 'Camera turned off. Re-enable anytime or use Mouse Aim.';
      return;
    }
    this.hands.setSource('webcam');
    this.syncFireModeUI();
    const curEng = this.hands.getEngine();
    document.querySelectorAll<HTMLButtonElement>('#aim-toggle .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.aim === curEng);
    });
    this.syncSetupVisibility();
    this.btnEnableBoth.disabled = true;
    this.btnEnableBoth.textContent = 'Starting Camera...';
    const ok = await this.hands.startWebcam(this.videoEl);
    this.btnEnableBoth.disabled = false;
    this.syncHardwareButtons();
    this.setupHwStatus.textContent = ok
      ? 'Camera live! Raise your aiming hand and face the camera.'
      : `${this.hands.getState().error ?? 'Camera unavailable'} (Mouse Aim still works!)`;
  }

  private async toggleMic(): Promise<void> {
    if (this.mic.getState().active) {
      this.mic.stop();
      this.syncHardwareButtons();
      this.fireMode = 'hand-silent';
      this.syncFireModeUI();
      this.setupHwStatus.textContent = 'Microphone off. Flick / Thumb mode selected.';
      return;
    }
    this.btnEnableMic.disabled = true;
    this.btnEnableMic.textContent = 'Starting Mic...';
    const ok = await this.mic.start();
    this.btnEnableMic.disabled = false;
    if (ok) {
      this.fireMode = 'mic-and-hand';
      this.syncFireModeUI();
    }
    this.syncHardwareButtons();
    this.setupHwStatus.textContent = ok
      ? 'Mic live! Test yelling "PEW!" or aim at DRAW! START SHOWDOWN and yell "PEW!"'
      : this.mic.getState().statusText;
  }

  private refreshRecords(): void {
    this.setupBestScore.textContent = `$${this.bestBounty}`;
    this.setupBestDraw.textContent = this.bestDrawSec ? `${this.bestDrawSec.toFixed(2)}s` : '--';
  }

  private bindUI(): void {
    // Mode toggle
    document.querySelectorAll<HTMLButtonElement>('#mode-toggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mode = btn.dataset.mode as GameMode;
        document.querySelectorAll('#mode-toggle .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.modeDesc.textContent =
          this.mode === 'duel'
            ? 'Classic Wild Gunman! Wait for "FIRE!!", then aim & yell "PEW!" faster than the outlaw. Watch out for Twin Desperados!'
            : 'Arcade Saloon Wave! Outlaws kick open doors & windows — dual-wield to cover both sides, spare innocent townsfolk, smash bonus bottles!';
      });
    });

    // Aim source & tracking engine toggle (TV Pose-Arm vs Close-Up Finger-Gun vs Mouse)
    document.querySelectorAll<HTMLButtonElement>('#aim-toggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.aim;
        document.querySelectorAll('#aim-toggle .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (val === 'mouse') {
          this.hands.setSource('mouse');
          this.hands.stopWebcam();
          this.pipPlaceholder.classList.remove('hidden');
        } else {
          this.hands.setSource('webcam');
          void this.hands.setEngine(val === 'finger-gun' ? 'finger-gun' : 'pose-arm').then(() => {
            this.syncHardwareButtons();
          });
        }
        this.syncSetupVisibility();
        this.syncFireModeUI();
      });
    });

    // Fire trigger mode toggle (Silent Hand Flick/Thumb vs Deadeye Hold vs Mic PEW!)
    document.querySelectorAll<HTMLButtonElement>('#fire-mode-toggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.fireMode = btn.dataset.fire as FireMode;
        if (this.fireMode !== 'mic-and-hand' && this.mic.getState().active) {
          this.mic.stop();
        }
        this.syncFireModeUI();
        this.syncHardwareButtons();
      });
    });

    this.chkDual.addEventListener('change', () => {
      this.hands.setDualWield(this.chkDual.checked);
    });

    this.btnEnableBoth.addEventListener('click', () => {
      void this.toggleCamera();
    });

    this.btnEnableMic.addEventListener('click', () => {
      void this.toggleMic();
    });

    this.btnCamHud.addEventListener('click', () => {
      void this.toggleCamera();
    });

    this.btnMicHud.addEventListener('click', () => {
      void this.toggleMic();
    });

    this.btnCalibrateAim.addEventListener('click', () => {
      void this.startCalibration();
    });

    this.btnCalHud.addEventListener('click', () => {
      void this.startCalibration();
    });

    document.getElementById('btn-cal-cancel')!.addEventListener('click', () => {
      this.closeCalibration();
    });

    document.getElementById('btn-cal-reset')!.addEventListener('click', () => {
      this.hands.resetCalibration();
      this.closeCalibration();
      this.setupHwStatus.textContent = 'Reset to default Camera-Above-Screen aim offset.';
    });

    const syncSensitivity = (rawPct: number) => {
      const clamped = Math.max(15, Math.min(95, rawPct));
      this.mic.setSensitivity(clamped / 100);
      this.micSensSetup.value = String(clamped);
      this.micSensHud.value = String(clamped);
      this.setupSensVal.textContent = `${clamped}%`;
    };

    this.micSensSetup.addEventListener('input', () => syncSensitivity(Number(this.micSensSetup.value)));
    this.micSensHud.addEventListener('input', () => syncSensitivity(Number(this.micSensHud.value)));

    document.getElementById('btn-start-game')!.addEventListener('click', () => {
      this.mode = 'duel';
      void this.startMatch();
    });
    document.getElementById('btn-start-saloon')!.addEventListener('click', () => {
      this.mode = 'saloon';
      void this.startMatch();
    });
    document.getElementById('btn-play-again')!.addEventListener('click', () => {
      void this.startMatch();
    });
    document.getElementById('btn-back-setup')!.addEventListener('click', () => {
      this.returnToMenu();
    });
    document.getElementById('btn-menu')!.addEventListener('click', () => {
      this.returnToMenu();
    });

    this.btnMute.addEventListener('click', () => {
      const muted = this.sfx.toggleMute();
      this.btnMute.textContent = muted ? '🔇' : '🔊';
    });

    // Mouse aiming & click firing
    window.addEventListener('pointermove', (e) => {
      this.hands.setMousePosition(e.clientX / Math.max(1, window.innerWidth), e.clientY / Math.max(1, window.innerHeight));
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.phase === 'menu' || this.phase === 'gameover') return;
      const nx = e.clientX / Math.max(1, window.innerWidth);
      const ny = e.clientY / Math.max(1, window.innerHeight);
      this.hands.setMousePosition(nx, ny);
      this.fireShot({ x: nx, y: ny, reticleId: 0, trigger: 'click' });
    });

    // Spacebar fires all active reticles (or captures calibration shot; Escape cancels calibration)
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.calActive) {
        this.closeCalibration();
        return;
      }
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        if (this.calActive) {
          this.captureCalibrationShot();
          return;
        }
        if (this.phase === 'menu') {
          void this.startMatch();
          return;
        }
        if (this.phase !== 'gameover') {
          this.fireActiveReticles('click');
        }
      }
    });
  }

  private syncSetupVisibility(): void {
    const isMouse = this.hands.getSource() === 'mouse';
    this.pipPanel.classList.toggle('hidden', isMouse);
  }

  private async startMatch(): Promise<void> {
    if (this.hands.getSource() === 'webcam' && !this.hands.getState().cameraActive) {
      const camOk = await this.hands.startWebcam(this.videoEl);
      this.syncHardwareButtons();
      if (!camOk) {
        this.setupHwStatus.textContent = `${this.hands.getState().error ?? 'Camera unavailable'} — switch to Mouse Aim to play without a camera!`;
        return;
      }
    }
    // Only auto-start microphone when Mic "PEW!" mode is selected (keeps silent office modes quiet!)
    if (this.fireMode === 'mic-and-hand' && !this.mic.getState().active && this.hands.getSource() === 'webcam') {
      await this.mic.start();
      this.syncHardwareButtons();
    }

    this.hands.setGesturesEnabled(this.fireMode === 'hand-silent');
    this.score = 0;
    this.combo = 0;
    this.lives = 3;
    this.round = 0;
    this.kills = 0;
    this.matchFastestDraw = null;
    this.targets = [];
    this.stage.clearEffects();

    this.setupOverlay.classList.add('hidden');
    this.gameoverOverlay.classList.add('hidden');
    this.centerStamp.classList.add('hidden');
    this.hudTop.classList.remove('hidden');
    this.syncSetupVisibility();
    this.updateHud();

    if (this.mode === 'duel') {
      this.startNextDuelRound();
    } else {
      this.round = 1;
      this.saloonSpawnTimer = 0.6;
      this.saloonBottleTimer = 4.5;
      this.phase = 'saloon_active';
      this.hudOutlawName.textContent = 'DEADEYE SALOON — WAVE #1';
      this.hudCueText.textContent = 'BLAST OUTLAWS! SPARE TOWNSFOLK!';
      this.hudCueText.classList.add('fire');
      this.sfx.playStandoffWhistle();
      this.updateHud();
    }
  }

  private returnToMenu(): void {
    this.phase = 'menu';
    this.targets = [];
    this.hudTop.classList.add('hidden');
    this.gameoverOverlay.classList.add('hidden');
    this.centerStamp.classList.add('hidden');
    this.setupOverlay.classList.remove('hidden');
    this.refreshRecords();
    this.syncSetupVisibility();
  }

  private startNextDuelRound(): void {
    this.round += 1;
    this.targets = [];
    this.centerStamp.classList.add('hidden');
    this.duelFireTriggered = false;
    this.duelWaitTimer = 1.65 + Math.random() * 2.15;

    // Every 3rd round is a TWIN DESPERADOS 2-outlaw showdown (awesome for Dual Wield!)
    const isTwinRound = this.round >= 3 && this.round % 3 === 0;
    // Draw window starts fair (~1.65s) and tightens each round
    const drawWindow = Math.max(0.72, 1.65 - (this.round - 1) * 0.085);

    if (isTwinRound) {
      const s1 = OUTLAW_ROSTER[Math.floor(Math.random() * OUTLAW_ROSTER.length)];
      const s2 = OUTLAW_ROSTER[(OUTLAW_ROSTER.indexOf(s1) + 2) % OUTLAW_ROSTER.length];
      this.targets.push(
        this.createOutlaw(s1, 0.31, 0.57, 0.94, drawWindow + 0.35, -1),
        this.createOutlaw(s2, 0.69, 0.57, 0.94, drawWindow + 0.35, -1)
      );
      this.hudOutlawName.textContent = '★ TWIN DESPERADOS ★';
    } else {
      const style = OUTLAW_ROSTER[(this.round - 1) % OUTLAW_ROSTER.length];
      const spawnX = 0.36 + Math.random() * 0.28;
      this.targets.push(this.createOutlaw(style, spawnX, 0.57, 1.08, drawWindow, -1));
      this.hudOutlawName.textContent = style.name;
    }

    this.hudCueText.textContent = 'HOLD YOUR FIRE... WAIT FOR "FIRE!!"';
    this.hudCueText.classList.remove('fire');
    this.phase = 'duel_standoff';
    this.sfx.playStandoffWhistle();
    this.updateHud();
  }

  private createOutlaw(
    style: (typeof OUTLAW_ROSTER)[number],
    x: number,
    y: number,
    scale: number,
    drawWindowSec: number,
    slotIndex: number
  ): ActiveTarget {
    return {
      uid: this.nextTargetUid++,
      kind: 'outlaw',
      style,
      x,
      y,
      radiusX: 0.085 * scale,
      radiusY: 0.19 * scale,
      scale,
      state: 'entering',
      stateTimer: 0,
      drawWindowSec,
      fireElapsedSec: 0,
      slotIndex,
      hitSpin: Math.random() > 0.5 ? 1 : -1,
      hatFlyY: 0,
      hatFlyX: 0,
    };
  }

  private spawnSaloonTarget(): void {
    const occupied = new Set(this.targets.filter((t) => t.slotIndex >= 0).map((t) => t.slotIndex));
    const freeSlots = SALOON_SLOTS.map((_, i) => i).filter((i) => !occupied.has(i));
    if (freeSlots.length === 0) return;

    const slotIdx = freeSlots[Math.floor(Math.random() * freeSlots.length)];
    const slot = SALOON_SLOTS[slotIdx];
    const isInnocent = Math.random() < 0.18 && this.targets.some((t) => t.kind === 'outlaw');
    const style = OUTLAW_ROSTER[Math.floor(Math.random() * OUTLAW_ROSTER.length)];

    const waveNum = 1 + Math.floor(this.kills / 7);
    const drawWindow = Math.max(1.25, 2.75 - (waveNum - 1) * 0.16);

    const target: ActiveTarget = {
      uid: this.nextTargetUid++,
      kind: isInnocent ? 'innocent' : 'outlaw',
      style,
      x: slot.x,
      y: slot.y + 0.02,
      radiusX: slot.w * 0.52,
      radiusY: slot.h * 0.55,
      scale: slot.isDoor ? 0.72 : 0.58,
      state: 'entering',
      stateTimer: 0,
      drawWindowSec: isInnocent ? 2.1 : drawWindow,
      fireElapsedSec: 0,
      slotIndex: slotIdx,
      hitSpin: Math.random() > 0.5 ? 1 : -1,
      hatFlyY: 0,
      hatFlyX: 0,
    };
    this.targets.push(target);
  }

  private spawnBonusBottle(): void {
    const fromLeft = Math.random() > 0.5;
    this.targets.push({
      uid: this.nextTargetUid++,
      kind: 'bottle',
      style: OUTLAW_ROSTER[0],
      x: fromLeft ? 0.05 : 0.95,
      y: 0.72,
      radiusX: 0.048,
      radiusY: 0.065,
      scale: 1,
      state: 'fire_ready',
      stateTimer: 0,
      drawWindowSec: 4,
      fireElapsedSec: 0,
      slotIndex: -1,
      hitSpin: 1,
      hatFlyY: 0,
      hatFlyX: 0,
      vx: fromLeft ? 0.34 : -0.34,
      vy: -0.58,
    });
  }

  private fireActiveReticles(trigger: 'mic' | 'click'): void {
    const reticles = this.hands.getState().reticles;

    // Dual-wield power! Yelling "PEW!" fires ALL armed reticles simultaneously!
    for (const r of reticles) {
      this.fireShot({ x: r.x, y: r.y, reticleId: r.id, trigger });
    }
  }

  private fireShot(shot: ShotEvent): void {
    this.hands.addRecoil(shot.reticleId);
    this.mic.suppressBriefly(240);
    this.sfx.playGunshot();

    // Find closest hittable target under crosshair (generous arcade hitbox for fun finger-gun feel!)
    let hitTarget: ActiveTarget | null = null;
    let bestDist = Infinity;

    for (const t of this.targets) {
      if (t.state === 'hit' || t.state === 'fired_at_player' || t.state === 'fled') continue;
      const dx = (shot.x - t.x) / (t.radiusX * 1.25);
      const dy = (shot.y - t.y) / (t.radiusY * 1.18);
      const d = Math.hypot(dx, dy);
      if (d <= 1.0 && d < bestDist) {
        bestDist = d;
        hitTarget = t;
      }
    }

    // DUEL EARLY-DRAW FOUL CHECK
    if (this.phase === 'duel_standoff' && !this.duelFireTriggered) {
      this.stage.triggerShotFX(shot.x, shot.y, false, 'FOUL!');
      this.sfx.playFoul();
      this.combo = 0;
      this.lives -= 1;
      this.stage.triggerDamageFlash();
      this.showStamp('EARLY DRAW!', 'FOUL!!', 'Wait for "FIRE!!" next time!', 'bad');
      this.updateHud();
      this.phase = 'duel_resolve';
      this.resolveTimer = 1.9;
      return;
    }

    if (!hitTarget) {
      this.stage.triggerShotFX(shot.x, shot.y, false, shot.trigger === 'mic' ? 'PEW!' : 'MISS');
      this.sfx.playRicochet();
      return;
    }

    // HIT BONUS BOTTLE
    if (hitTarget.kind === 'bottle') {
      hitTarget.state = 'hit';
      hitTarget.stateTimer = 0;
      this.score += 250;
      this.stage.triggerShotFX(shot.x, shot.y, true, '+$250 BOTTLE!');
      this.sfx.playBottleShatter();
      this.updateHud();
      return;
    }

    // HIT INNOCENT TOWNSFOLK (Saloon Mode)
    if (hitTarget.kind === 'innocent') {
      hitTarget.state = 'hit';
      hitTarget.stateTimer = 0;
      this.combo = 0;
      this.lives -= 1;
      this.stage.triggerShotFX(shot.x, shot.y, false, 'INNOCENT!');
      this.stage.triggerDamageFlash();
      this.sfx.playFoul();
      this.updateHud();
      if (this.lives <= 0) {
        this.triggerGameOver();
      }
      return;
    }

    // HIT OUTLAW!
    hitTarget.state = 'hit';
    hitTarget.stateTimer = 0;
    this.kills += 1;
    this.combo += 1;

    const drawSec = Math.max(0.08, hitTarget.fireElapsedSec);
    if (this.mode === 'duel') {
      if (this.matchFastestDraw === null || drawSec < this.matchFastestDraw) {
        this.matchFastestDraw = drawSec;
      }
      if (this.bestDrawSec === null || drawSec < this.bestDrawSec) {
        this.bestDrawSec = drawSec;
        localStorage.setItem(BEST_DRAW_KEY, String(this.bestDrawSec));
      }
    }

    const speedBonus = Math.round(Math.max(50, (1.8 - drawSec) * 260));
    const pts = Math.round((150 + speedBonus) * (1 + Math.min(2, (this.combo - 1) * 0.2)));
    this.score += pts;
    if (this.score > this.bestBounty) {
      this.bestBounty = this.score;
      localStorage.setItem(BEST_BOUNTY_KEY, String(this.bestBounty));
    }

    this.sfx.playHit(this.combo);
    this.stage.triggerShotFX(
      shot.x,
      shot.y,
      true,
      this.mode === 'duel' ? `${drawSec.toFixed(2)}s! +$${pts}` : `+$${pts}`
    );
    this.updateHud();

    // In Duel mode, check if ALL outlaws in this round are down!
    if (this.phase === 'duel_standoff') {
      const remaining = this.targets.filter((t) => t.kind === 'outlaw' && t.state !== 'hit');
      if (remaining.length === 0) {
        this.sfx.playVictory();
        const tag = drawSec < 0.45 ? 'LIGHTNING DEADEYE!' : 'QUICKDRAW!';
        this.showStamp(tag, 'BULLSEYE!', `DRAW TIME: ${drawSec.toFixed(2)}s  •  +$${pts}`, 'good');
        this.phase = 'duel_resolve';
        this.resolveTimer = 1.85;
      }
    }
  }

  private showStamp(top: string, main: string, sub: string, kind: 'good' | 'bad'): void {
    this.centerStamp.classList.remove('hidden', 'good', 'bad');
    this.centerStamp.classList.add(kind);
    void this.centerStamp.offsetWidth;
    this.stampTop.textContent = top;
    this.stampMain.textContent = main;
    this.stampSub.textContent = sub;
  }

  private updateHud(): void {
    this.hudScore.textContent = `$${this.score}`;
    const displayRound = this.mode === 'saloon' ? 1 + Math.floor(this.kills / 7) : Math.max(1, this.round);
    this.hudRound.textContent = `#${displayRound}`;
    this.hudFastest.textContent = this.matchFastestDraw
      ? `${this.matchFastestDraw.toFixed(2)}s`
      : '--';
    this.hudLives.textContent =
      '⭐'.repeat(Math.max(0, this.lives)) + '☆'.repeat(Math.max(0, 3 - this.lives));

    if (this.combo >= 2) {
      this.hudCombo.classList.remove('hidden');
      this.hudCombo.querySelector('.value')!.textContent = `x${this.combo} STREAK!`;
    } else {
      this.hudCombo.classList.add('hidden');
    }

    if (this.mode === 'saloon' && this.phase === 'saloon_active') {
      this.hudOutlawName.textContent = `DEADEYE SALOON — WAVE #${displayRound}`;
    }
  }

  private triggerGameOver(): void {
    this.phase = 'gameover';
    this.hudTop.classList.add('hidden');
    this.centerStamp.classList.add('hidden');
    this.goScore.textContent = `$${this.score}`;
    this.goKills.textContent = String(this.kills);
    this.goFastest.textContent = this.matchFastestDraw ? `${this.matchFastestDraw.toFixed(2)}s` : '--';
    this.goBest.textContent = `$${this.bestBounty}`;
    this.gameoverOverlay.classList.remove('hidden');
  }

  private drawHandPiP(): void {
    const w = this.handCanvas.width;
    const h = this.handCanvas.height;
    this.handCtx.clearRect(0, 0, w, h);

    const hState = this.hands.getState();
    this.pipStatus.textContent = hState.statusText;
    this.pipDot.classList.toggle('live', hState.handsDetected > 0);
    this.pipDot.classList.toggle('warn', hState.cameraActive && hState.handsDetected === 0);
    this.dualBadge.classList.toggle('hidden', hState.handsDetected < 2);

    const ARM_EDGES: Array<[number, number]> = [
      [0, 1],
      [1, 2],
      [2, 3],
      [2, 4],
      [3, 4],
    ];

    hState.rawMirroredHands.forEach((hand, idx) => {
      const col = idx === 1 ? '#38bdf8' : '#facc15';
      this.handCtx.strokeStyle = col;
      this.handCtx.lineWidth = hand.kind === 'arm' ? 3.2 : 2.5;
      const edges = hand.kind === 'arm' ? ARM_EDGES : HAND_CONNECTIONS;
      for (const [a, b] of edges) {
        const pa = hand.landmarks[a];
        const pb = hand.landmarks[b];
        if (!pa || !pb) continue;
        this.handCtx.beginPath();
        this.handCtx.moveTo(pa.x * w, pa.y * h);
        this.handCtx.lineTo(pb.x * w, pb.y * h);
        this.handCtx.stroke();
      }
      if (hand.kind === 'arm') {
        const tip = hand.landmarks[3] ?? hand.landmarks[2];
        if (tip) {
          this.handCtx.fillStyle = '#ef4444';
          this.handCtx.beginPath();
          this.handCtx.arc(tip.x * w, tip.y * h, 6, 0, Math.PI * 2);
          this.handCtx.fill();
        }
      } else {
        const tip = hand.landmarks[8];
        const thumb = hand.landmarks[4];
        if (tip) {
          this.handCtx.fillStyle = '#ef4444';
          this.handCtx.beginPath();
          this.handCtx.arc(tip.x * w, tip.y * h, 6, 0, Math.PI * 2);
          this.handCtx.fill();
        }
        if (thumb) {
          this.handCtx.fillStyle = '#22c55e';
          this.handCtx.beginPath();
          this.handCtx.arc(thumb.x * w, thumb.y * h, 4.5, 0, Math.PI * 2);
          this.handCtx.fill();
        }
      }
    });
  }

  private loop = (nowMs: number): void => {
    // Schedule next frame FIRST so no transient error can ever freeze the game!
    requestAnimationFrame(this.loop);

    try {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      const handState = this.hands.update(dt, nowMs);
      const micState = this.mic.update(dt, nowMs);

      // Update live Mic VU meters (both in Setup and HUD)
      const lvlPct = `${Math.round(micState.level * 100)}%`;
      const thrPct = `${Math.round(micState.threshold * 100)}%`;
      this.vuFill.style.width = lvlPct;
      this.vuThreshold.style.left = thrPct;
      this.setupVuFill.style.width = lvlPct;
      this.setupVuThreshold.style.left = thrPct;
      this.micDot.classList.toggle('live', micState.active);
      this.micStatusShort.textContent = micState.active ? 'LIVE' : 'Off';

      const inModal = this.phase === 'menu' || this.phase === 'gameover';
      if (this.calActive) {
        this.updateCalibrationHold(dt, handState.reticles);
      } else if (inModal) {
        this.updateMenuReticles(handState.reticles, dt);
      } else {
        this.clearMenuReticles();
      }

      if (micState.triggeredThisFrame && this.fireMode === 'mic-and-hand' && !this.calActive) {
        this.micFlashTimer = 0.28;
        if (inModal) {
          this.mic.suppressBriefly(320);
          this.sfx.playGunshot();
          this.tryShootHoveredMenuButton(nowMs);
        } else {
          this.fireActiveReticles('mic');
        }
      }

      if (this.micFlashTimer > 0) {
        this.micFlashTimer = Math.max(0, this.micFlashTimer - dt);
        this.micFireBadge.classList.add('flash');
        this.setupPewFlash.classList.add('active');
      } else {
        this.micFireBadge.classList.remove('flash');
        this.setupPewFlash.classList.remove('active');
      }

      // Independent per-hand Flick/Thumb Trigger — ONLY active when fireMode === 'hand-silent' and NOT calibrating!
      if (!this.calActive && this.fireMode === 'hand-silent') {
        for (const r of handState.reticles) {
          if (r.handTriggered && r.handTriggerKind) {
            if (inModal) {
              this.sfx.playGunshot();
              this.tryShootHoveredMenuButton(nowMs);
            } else {
              this.fireShot({
                x: r.fireX,
                y: r.fireY,
                reticleId: r.id,
                trigger: r.handTriggerKind,
              });
            }
          }
        }
      }

      // Deadeye Hold (Auto-Lock) mode: hold steady on target for 0.40s to auto-fire (zero phantom shots!)
      if (!this.calActive && !inModal && this.fireMode === 'deadeye-hold') {
        this.updateDeadeyeHoldLocks(dt, handState.reticles);
      }

      // Update active gameplay phase (paused while calibrating!)
      if (!this.calActive) {
        this.updateGameplay(dt);
      }

      // Render stage & PiP hand skeleton
      this.stage.render(dt, this.mode, this.targets, handState.reticles);
      this.drawHandPiP();
    } catch (err) {
      console.error('Deadeye frame error recovered:', err);
    }
  };

  private clearMenuReticles(): void {
    this.reticleCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    if (this.hoveredMenuBtn) {
      this.hoveredMenuBtn.classList.remove('aim-targeted');
      this.hoveredMenuBtn = null;
    }
  }

  private updateMenuReticles(reticles: ReturnType<HandTracker['getState']>['reticles'], dt: number): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.reticleCtx.clearRect(0, 0, w, h);

    // Only draw overlay reticles & shoot-to-click when webcam finger-guns are active
    if (this.hands.getSource() !== 'webcam' || reticles.length === 0) {
      if (this.hoveredMenuBtn) {
        this.hoveredMenuBtn.classList.remove('aim-targeted');
        this.hoveredMenuBtn = null;
      }
      return;
    }

    const activeModal = this.phase === 'gameover' ? this.gameoverOverlay : this.setupOverlay;
    const buttons = Array.from(activeModal.querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => !b.disabled && b.offsetParent !== null
    );

    let matchedBtn: HTMLButtonElement | null = null;
    let matchedReticle: (typeof reticles)[number] | null = null;

    for (const r of reticles) {
      const px = (r.handTriggered ? r.fireX : r.x) * w;
      const py = (r.handTriggered ? r.fireY : r.y) * h;
      let hitThis = false;

      for (const btn of buttons) {
        const rect = btn.getBoundingClientRect();
        if (px >= rect.left - 8 && px <= rect.right + 8 && py >= rect.top - 8 && py <= rect.bottom + 8) {
          matchedBtn = btn;
          matchedReticle = r;
          hitThis = true;
          break;
        }
      }

      // Draw crisp crosshair right above the modal!
      const col = hitThis ? '#facc15' : r.id === 1 ? '#38bdf8' : '#ef4444';
      const rad = hitThis ? 20 : 24;
      this.reticleCtx.save();
      this.reticleCtx.translate(px, py);
      this.reticleCtx.strokeStyle = col;
      this.reticleCtx.lineWidth = hitThis ? 4 : 3;
      this.reticleCtx.shadowColor = col;
      this.reticleCtx.shadowBlur = hitThis ? 14 : 4;
      this.reticleCtx.beginPath();
      this.reticleCtx.arc(0, 0, rad, 0, Math.PI * 2);
      this.reticleCtx.stroke();
      this.reticleCtx.shadowBlur = 0;
      this.reticleCtx.beginPath();
      this.reticleCtx.moveTo(-rad - 8, 0);
      this.reticleCtx.lineTo(-6, 0);
      this.reticleCtx.moveTo(6, 0);
      this.reticleCtx.lineTo(rad + 8, 0);
      this.reticleCtx.moveTo(0, -rad - 8);
      this.reticleCtx.lineTo(0, -6);
      this.reticleCtx.moveTo(0, 6);
      this.reticleCtx.lineTo(0, rad + 8);
      this.reticleCtx.stroke();
      this.reticleCtx.fillStyle = '#fff';
      this.reticleCtx.beginPath();
      this.reticleCtx.arc(0, 0, 3, 0, Math.PI * 2);
      this.reticleCtx.fill();
      if (r.lockProgress > 0) {
        this.reticleCtx.strokeStyle = '#22c55e';
        this.reticleCtx.beginPath();
        this.reticleCtx.arc(0, 0, rad + 7, -Math.PI / 2, -Math.PI / 2 + r.lockProgress * 2 * Math.PI);
        this.reticleCtx.stroke();
      }
      this.reticleCtx.restore();
    }

    if (this.hoveredMenuBtn !== matchedBtn) {
      this.hoveredMenuBtn?.classList.remove('aim-targeted');
      this.hoveredMenuBtn = matchedBtn;
      this.hoveredMenuBtn?.classList.add('aim-targeted');
      this.menuDwellSec = 0;
    } else if (matchedBtn && this.fireMode === 'deadeye-hold') {
      // In Deadeye Hold mode, holding finger-gun on a menu button for 0.65s clicks it hands-free!
      this.menuDwellSec += dt;
      const pct = Math.min(1, this.menuDwellSec / 0.65);
      const rRing = matchedReticle ?? reticles[0];
      if (rRing) {
        this.reticleCtx.save();
        this.reticleCtx.strokeStyle = '#22c55e';
        this.reticleCtx.lineWidth = 5;
        this.reticleCtx.beginPath();
        this.reticleCtx.arc(rRing.x * w, rRing.y * h, 28, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
        this.reticleCtx.stroke();
        this.reticleCtx.restore();
      }
      if (this.menuDwellSec >= 0.65) {
        this.menuDwellSec = 0;
        this.sfx.playGunshot();
        this.tryShootHoveredMenuButton(performance.now());
      }
    }
  }

  private updateDeadeyeHoldLocks(
    dt: number,
    reticles: ReturnType<HandTracker['getState']>['reticles']
  ): void {
    const HOLD_TIME = 0.40;
    this.targetDwell.forEach((slot, id) => {
      if (!reticles.some((r) => r.id === id)) {
        slot.uid = -1;
        slot.sec = 0;
      }
    });

    for (const r of reticles) {
      const slot = this.targetDwell[r.id];
      if (!slot) continue;
      slot.cooldown = Math.max(0, slot.cooldown - dt);
      r.lockProgress = 0;
      if (slot.cooldown > 0) continue;

      // Only auto-lock onto ACTIVE shootable outlaws ("FIRE!!") or bonus bottles — NEVER innocents or waiting outlaws!
      let hit: ActiveTarget | null = null;
      let bestDist = Infinity;
      for (const t of this.targets) {
        if (t.kind === 'innocent') continue;
        if (t.state !== 'fire_ready') continue;
        const dx = (r.x - t.x) / (t.radiusX * 1.25);
        const dy = (r.y - t.y) / (t.radiusY * 1.18);
        const d = Math.hypot(dx, dy);
        if (d <= 1.0 && d < bestDist) {
          bestDist = d;
          hit = t;
        }
      }

      if (hit) {
        if (slot.uid === hit.uid) {
          slot.sec += dt;
        } else {
          slot.uid = hit.uid;
          slot.sec = dt;
        }
        r.lockProgress = Math.min(1, slot.sec / HOLD_TIME);
        if (slot.sec >= HOLD_TIME) {
          slot.sec = 0;
          slot.uid = -1;
          slot.cooldown = 0.25;
          r.lockProgress = 0;
          this.fireShot({ x: r.x, y: r.y, reticleId: r.id, trigger: 'hold' });
        }
      } else {
        slot.uid = -1;
        slot.sec = Math.max(0, slot.sec - dt * 2.5);
      }
    }
  }

  private tryShootHoveredMenuButton(nowMs: number): void {
    if (!this.hoveredMenuBtn || nowMs - this.lastMenuShootMs < 450) return;
    this.lastMenuShootMs = nowMs;
    const btn = this.hoveredMenuBtn;
    btn.classList.remove('aim-targeted');
    this.hoveredMenuBtn = null;
    btn.click();
  }

  private updateGameplay(dt: number): void {
    // Animate targets (entering, hit hat-fly, bottles)
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i];
      t.stateTimer += dt;

      if (t.kind === 'bottle') {
        if (t.state === 'hit') {
          this.targets.splice(i, 1);
          continue;
        }
        t.vy = (t.vy ?? 0) + 0.72 * dt;
        t.x += (t.vx ?? 0) * dt;
        t.y += (t.vy ?? 0) * dt;
        if (t.y > 1.15 || t.x < -0.1 || t.x > 1.1) {
          this.targets.splice(i, 1);
        }
        continue;
      }

      if (t.state === 'entering' && t.stateTimer >= 0.28) {
        t.state = this.mode === 'saloon' && t.kind === 'outlaw' ? 'fire_ready' : 'waiting';
        t.stateTimer = 0;
        if (t.state === 'fire_ready') {
          this.sfx.playFireCue();
        }
      } else if (t.state === 'hit') {
        t.hatFlyY -= dt * 1.9;
        t.hatFlyX += t.hitSpin * dt * 0.65;
        if (this.mode === 'saloon' && t.stateTimer > 0.75) {
          this.targets.splice(i, 1);
        }
      } else if (t.kind === 'innocent' && t.state === 'waiting' && t.stateTimer >= t.drawWindowSec) {
        this.targets.splice(i, 1);
      }
    }

    if (this.phase === 'duel_standoff') {
      if (!this.duelFireTriggered) {
        this.duelWaitTimer -= dt;
        if (this.duelWaitTimer <= 0) {
          this.duelFireTriggered = true;
          for (const t of this.targets) {
            if (t.kind === 'outlaw' && t.state !== 'hit') {
              t.state = 'fire_ready';
              t.fireElapsedSec = 0;
            }
          }
          this.hudCueText.textContent = this.hands.getSource() === 'mouse' ? 'FIRE! CLICK'
            : this.fireMode === 'hand-silent' ? 'FIRE! FLICK UP AND BACK'
            : this.fireMode === 'deadeye-hold' ? 'FIRE! HOLD ON TARGET' : 'FIRE! YELL "PEW!"';
          this.hudCueText.classList.add('fire');
          this.sfx.playFireCue();
        }
      } else {
        // Tick draw timer for all standing outlaws
        let outlawWon = false;
        for (const t of this.targets) {
          if (t.kind === 'outlaw' && t.state === 'fire_ready') {
            t.fireElapsedSec += dt;
            if (t.fireElapsedSec >= t.drawWindowSec) {
              t.state = 'fired_at_player';
              outlawWon = true;
            }
          }
        }
        if (outlawWon) {
          this.combo = 0;
          this.lives -= 1;
          this.sfx.playPlayerHit();
          this.stage.triggerDamageFlash();
          this.showStamp('OUTDRAWN!', 'TOO SLOW!', `${this.lives} SHERIFF ${this.lives === 1 ? 'STAR' : 'STARS'} LEFT`, 'bad');
          this.updateHud();
          this.phase = 'duel_resolve';
          this.resolveTimer = 2.0;
        }
      }
    } else if (this.phase === 'duel_resolve') {
      this.resolveTimer -= dt;
      if (this.resolveTimer <= 0) {
        if (this.lives <= 0) {
          this.triggerGameOver();
        } else {
          this.startNextDuelRound();
        }
      }
    } else if (this.phase === 'saloon_active') {
      const waveNum = 1 + Math.floor(this.kills / 7);
      const maxSimultaneous = Math.min(4, 2 + Math.floor(waveNum / 2));

      this.saloonSpawnTimer -= dt;
      const activeCount = this.targets.filter((t) => t.kind !== 'bottle' && t.state !== 'hit').length;
      if (this.saloonSpawnTimer <= 0 && activeCount < maxSimultaneous) {
        this.spawnSaloonTarget();
        this.saloonSpawnTimer = Math.max(0.65, 1.45 - waveNum * 0.1);
      }

      this.saloonBottleTimer -= dt;
      if (this.saloonBottleTimer <= 0) {
        this.spawnBonusBottle();
        this.saloonBottleTimer = 5.5 + Math.random() * 4.5;
      }

      // Tick saloon outlaws
      for (let i = this.targets.length - 1; i >= 0; i--) {
        const t = this.targets[i];
        if (t.kind === 'outlaw' && t.state === 'fire_ready') {
          t.fireElapsedSec += dt;
          if (t.fireElapsedSec >= t.drawWindowSec) {
            t.state = 'fired_at_player';
            t.stateTimer = 0;
            this.combo = 0;
            this.lives -= 1;
            this.sfx.playPlayerHit();
            this.stage.triggerDamageFlash();
            this.stage.spawnPopText(t.x, t.y - 0.1, 'SHOT YOU!', '#ef4444', 1.15);
            this.updateHud();
            if (this.lives <= 0) {
              this.triggerGameOver();
              return;
            }
          }
        } else if (t.state === 'fired_at_player' && t.stateTimer > 0.65) {
          this.targets.splice(i, 1);
        }
      }
    }
  }
}

new DeadeyeShowdownApp();
