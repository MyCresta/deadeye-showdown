import { HandTracker } from './handTracker';
import { MicPewTrigger } from './micTrigger';
import { WesternSoundFx } from './soundFx';
import {
  type AimSource,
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
  private readonly btnMute = document.getElementById('btn-mute') as HTMLButtonElement;
  private readonly chkDual = document.getElementById('chk-dual-wield') as HTMLInputElement;

  // Game State
  private mode: GameMode = 'duel';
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
    this.syncSetupVisibility();

    requestAnimationFrame(this.loop);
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

    // Aim source toggle
    document.querySelectorAll<HTMLButtonElement>('#aim-toggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = btn.dataset.aim as AimSource;
        this.hands.setSource(src);
        document.querySelectorAll('#aim-toggle .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (src === 'mouse') {
          this.hands.stopWebcam();
          this.pipPlaceholder.classList.remove('hidden');
        }
        this.syncSetupVisibility();
      });
    });

    this.chkDual.addEventListener('change', () => {
      this.hands.setDualWield(this.chkDual.checked);
    });

    this.btnEnableBoth.addEventListener('click', async () => {
      this.btnEnableBoth.disabled = true;
      this.btnEnableBoth.textContent = 'Starting Camera & Mic...';
      const [camOk, micOk] = await Promise.all([
        this.hands.startWebcam(this.videoEl),
        this.mic.start(),
      ]);
      this.btnEnableBoth.disabled = false;
      this.btnEnableBoth.textContent =
        camOk && micOk ? '📷 + 🎙️ Both Active ✓' : 'Retry Camera & Mic';

      if (camOk) this.pipPlaceholder.classList.add('hidden');
      if (micOk) this.btnEnableMic.textContent = '🎙️ Mic Active ✓';

      if (camOk && micOk) {
        this.setupHwStatus.textContent = 'Ready! Point your finger-gun and yell "PEW!" to test the meter below!';
      } else {
        const camErr = camOk ? 'Cam OK' : `Cam: ${this.hands.getState().error ?? 'off'}`;
        const micErr = micOk ? 'Mic OK' : `Mic: ${this.mic.getState().error ?? 'off'}`;
        this.setupHwStatus.textContent = `${camErr} • ${micErr} (Mouse/Spacebar still work!)`;
      }
    });

    this.btnEnableMic.addEventListener('click', async () => {
      this.btnEnableMic.disabled = true;
      const ok = await this.mic.start();
      this.btnEnableMic.disabled = false;
      this.btnEnableMic.textContent = ok ? '🎙️ Mic Active ✓' : 'Retry Mic';
      this.setupHwStatus.textContent = ok
        ? 'Mic live! Test yelling "PEW!" or "BANG!" below!'
        : this.mic.getState().statusText;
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

    // Spacebar fires all active reticles (great keyboard backup!)
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.repeat) {
        if (this.phase === 'menu') {
          e.preventDefault();
          void this.startMatch();
          return;
        }
        if (this.phase !== 'gameover') {
          e.preventDefault();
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
    // If webcam mode is chosen and camera isn't live yet, auto-start camera (and mic if not active)
    if (this.hands.getSource() === 'webcam' && !this.hands.getState().cameraActive) {
      const camOk = await this.hands.startWebcam(this.videoEl);
      if (camOk) {
        this.pipPlaceholder.classList.add('hidden');
      } else {
        this.setupHwStatus.textContent = `${this.hands.getState().error ?? 'Camera unavailable'} — switch to Mouse Aim to play without a camera!`;
        return;
      }
    }
    if (!this.mic.getState().active && this.hands.getSource() === 'webcam') {
      // Try enabling mic quietly too; if denied, player can still use Thumb Hammer / Space / Click
      const micOk = await this.mic.start();
      if (micOk) this.btnEnableMic.textContent = '🎙️ Mic Active ✓';
    }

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
    if (reticles.length === 0) {
      // Fallback center shot if mic fired with no hands visible
      this.fireShot({ x: 0.5, y: 0.5, reticleId: 0, trigger });
      return;
    }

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

    hState.rawMirroredHands.forEach((hand, idx) => {
      const col = idx === 1 ? '#38bdf8' : '#facc15';
      this.handCtx.strokeStyle = col;
      this.handCtx.lineWidth = 2.5;
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = hand.landmarks[a];
        const pb = hand.landmarks[b];
        this.handCtx.beginPath();
        this.handCtx.moveTo(pa.x * w, pa.y * h);
        this.handCtx.lineTo(pb.x * w, pb.y * h);
        this.handCtx.stroke();
      }
      // Highlight index fingertip (aim point) & thumb tip (hammer)
      const tip = hand.landmarks[8];
      const thumb = hand.landmarks[4];
      this.handCtx.fillStyle = '#ef4444';
      this.handCtx.beginPath();
      this.handCtx.arc(tip.x * w, tip.y * h, 6, 0, Math.PI * 2);
      this.handCtx.fill();

      this.handCtx.fillStyle = '#22c55e';
      this.handCtx.beginPath();
      this.handCtx.arc(thumb.x * w, thumb.y * h, 4.5, 0, Math.PI * 2);
      this.handCtx.fill();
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

      if (micState.triggeredThisFrame) {
        this.micFlashTimer = 0.28;
        if (this.phase === 'menu') {
          // Live setup mic test! Play a crisp gunshot & flash "PEW DETECTED!"
          this.mic.suppressBriefly(250);
          this.sfx.playGunshot();
        } else if (this.phase !== 'gameover') {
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

      // Independent per-hand Thumb-Hammer trigger!
      if (this.phase !== 'menu' && this.phase !== 'gameover') {
        for (const r of handState.reticles) {
          if (r.thumbTriggered) {
            this.fireShot({ x: r.x, y: r.y, reticleId: r.id, trigger: 'thumb' });
          }
        }
      }

      // Update active gameplay phase
      this.updateGameplay(dt);

      // Render stage & PiP hand skeleton
      this.stage.render(dt, this.mode, this.targets, handState.reticles);
      this.drawHandPiP();
    } catch (err) {
      console.error('Deadeye frame error recovered:', err);
    }
  };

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
          this.hudCueText.textContent = '⚡ FIRE!! AIM & YELL "PEW!" ⚡';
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
