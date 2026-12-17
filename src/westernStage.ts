import type { AimReticle, GameMode } from './types';

export interface OutlawStyle {
  id: string;
  name: string;
  hatColor: string;
  hatBand: string;
  coatColor: string;
  shirtColor: string;
  bandanaColor: string | null;
  skinColor: string;
  hatStyle: 'stetson' | 'sombrero' | 'bowler' | 'tall';
  mustache: boolean;
}

export const OUTLAW_ROSTER: OutlawStyle[] = [
  {
    id: 'rick',
    name: 'RATTLESNAKE RICK',
    hatColor: '#5c3317',
    hatBand: '#d97706',
    coatColor: '#7c2d12',
    shirtColor: '#f5e6c8',
    bandanaColor: '#dc2626',
    skinColor: '#f3c69f',
    hatStyle: 'stetson',
    mustache: false,
  },
  {
    id: 'jane',
    name: 'CALAMITY JANE',
    hatColor: '#3b1f3b',
    hatBand: '#facc15',
    coatColor: '#581c87',
    shirtColor: '#fef3c7',
    bandanaColor: '#eab308',
    skinColor: '#f7d1b0',
    hatStyle: 'stetson',
    mustache: false,
  },
  {
    id: 'bandito',
    name: 'EL BANDITO',
    hatColor: '#b45309',
    hatBand: '#ef4444',
    coatColor: '#b91c1c',
    shirtColor: '#fde68a',
    bandanaColor: null,
    skinColor: '#e2a778',
    hatStyle: 'sombrero',
    mustache: true,
  },
  {
    id: 'dan',
    name: 'DYNAMITE DAN',
    hatColor: '#1f2937',
    hatBand: '#ef4444',
    coatColor: '#374151',
    shirtColor: '#dc2626',
    bandanaColor: null,
    skinColor: '#f2c39b',
    hatStyle: 'bowler',
    mustache: true,
  },
  {
    id: 'jed',
    name: 'IRON-JAW JED',
    hatColor: '#111827',
    hatBand: '#94a3b8',
    coatColor: '#1e293b',
    shirtColor: '#cbd5e1',
    bandanaColor: '#0f172a',
    skinColor: '#e8bc96',
    hatStyle: 'tall',
    mustache: false,
  },
];

export type TargetKind = 'outlaw' | 'innocent' | 'bottle';
export type TargetState = 'entering' | 'waiting' | 'fire_ready' | 'hit' | 'fired_at_player' | 'fled';

export interface ActiveTarget {
  uid: number;
  kind: TargetKind;
  style: OutlawStyle;
  /** Normalized stage center x, y (0..1) */
  x: number;
  y: number;
  /** Normalized hitbox radius width/height */
  radiusX: number;
  radiusY: number;
  scale: number;
  state: TargetState;
  stateTimer: number;
  /** Seconds allowed to shoot once fire_ready begins */
  drawWindowSec: number;
  /** Seconds elapsed since fire_ready */
  fireElapsedSec: number;
  /** Saloon window slot index (0..5) or -1 in duel */
  slotIndex: number;
  /** Hit animation vars */
  hitSpin: number;
  hatFlyY: number;
  hatFlyX: number;
  /** For bottles flying horizontally */
  vx?: number;
  vy?: number;
  label?: string;
}

// A single screen-space hit test for the highlight, progress ring and shot.
export function targetAt(targets: ActiveTarget[], x: number, y: number, liveOnly: boolean): ActiveTarget | null {
  let closest: ActiveTarget | null = null;
  let best = Infinity;
  for (const t of targets) {
    if (t.state === 'hit' || t.state === 'fired_at_player' || t.state === 'fled') continue;
    if (liveOnly && (t.kind === 'innocent' || t.state !== 'fire_ready')) continue;
    const d = Math.hypot((x - t.x) / (t.radiusX * 1.25), (y - t.y) / (t.radiusY * 1.18));
    if (d <= 1 && d < best) {
      closest = t;
      best = d;
    }
  }
  return closest;
}

export interface BulletHole {
  x: number;
  y: number;
  life: number;
}

export interface PopText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
}

export interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

export interface SaloonSlot {
  x: number;
  y: number;
  w: number;
  h: number;
  isDoor: boolean;
}

/** Six saloon spawn windows/doors in normalized 0..1 canvas coords */
export const SALOON_SLOTS: SaloonSlot[] = [
  { x: 0.25, y: 0.37, w: 0.13, h: 0.19, isDoor: false }, // Upper Left window
  { x: 0.50, y: 0.36, w: 0.14, h: 0.20, isDoor: false }, // Upper Center window
  { x: 0.75, y: 0.37, w: 0.13, h: 0.19, isDoor: false }, // Upper Right window
  { x: 0.23, y: 0.67, w: 0.14, h: 0.21, isDoor: false }, // Lower Left porch window
  { x: 0.50, y: 0.70, w: 0.18, h: 0.26, isDoor: true },  // Center Swinging Saloon Doors
  { x: 0.77, y: 0.67, w: 0.14, h: 0.21, isDoor: false }, // Lower Right porch window
];

export class WesternStageRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private time = 0;
  private shake = 0;
  private muzzleFlash = 0;
  private damageFlash = 0;
  private tumbleweedX = -0.1;

  public readonly bulletHoles: BulletHole[] = [];
  public readonly popTexts: PopText[] = [];
  public readonly sparks: SparkParticle[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  public resize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxPixels = 1920 * 1080;
    const pixels = w * h * rawDpr * rawDpr;
    const dpr = pixels <= maxPixels ? rawDpr : Math.max(0.5, rawDpr * Math.sqrt(maxPixels / pixels));
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  public triggerShotFX(nx: number, ny: number, hit: boolean, label?: string): void {
    this.muzzleFlash = Math.max(this.muzzleFlash, 0.35);
    this.shake = Math.max(this.shake, hit ? 11 : 6);

    if (!hit) {
      this.bulletHoles.push({ x: nx, y: ny, life: 4.5 });
      if (this.bulletHoles.length > 18) this.bulletHoles.shift();
    }

    const sparkColor = hit ? '#facc15' : '#cbd5e1';
    const count = hit ? 20 : 10;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.08 + Math.random() * 0.26) * (hit ? 1.3 : 0.8);
      this.sparks.push({
        x: nx,
        y: ny,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 0.08,
        size: hit ? 3 + Math.random() * 4 : 2 + Math.random() * 2.5,
        color: i % 3 === 0 ? '#ff6b00' : sparkColor,
        life: 0,
        maxLife: 0.35 + Math.random() * 0.25,
      });
    }

    if (label) {
      this.popTexts.push({
        x: nx,
        y: ny - 0.05,
        text: label,
        color: hit ? '#fde047' : '#e2e8f0',
        life: 0,
        maxLife: 0.85,
        scale: hit ? 1.15 : 0.9,
      });
    }
  }

  public triggerDamageFlash(): void {
    this.damageFlash = 0.85;
    this.shake = 18;
  }

  public spawnPopText(nx: number, ny: number, text: string, color: string, scale = 1.1): void {
    this.popTexts.push({
      x: nx,
      y: ny,
      text,
      color,
      life: 0,
      maxLife: 1.0,
      scale,
    });
  }

  public clearEffects(): void {
    this.bulletHoles.length = 0;
    this.popTexts.length = 0;
    this.sparks.length = 0;
  }

  public render(
    dt: number,
    mode: GameMode,
    targets: ActiveTarget[],
    reticles: AimReticle[]
  ): void {
    this.time += dt;
    this.shake = Math.max(0, this.shake - dt * 36);
    this.muzzleFlash = Math.max(0, this.muzzleFlash - dt * 2.6);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 1.8);
    this.tumbleweedX += dt * 0.055;
    if (this.tumbleweedX > 1.15) this.tumbleweedX = -0.15;

    const ctx = this.ctx;
    const w = window.innerWidth;
    const h = window.innerHeight;

    ctx.save();
    if (this.shake > 0.3) {
      ctx.translate(
        (Math.random() - 0.5) * this.shake,
        (Math.random() - 0.5) * this.shake
      );
    }

    if (mode === 'duel') {
      this.drawDuelBackdrop(ctx, w, h);
    } else {
      this.drawSaloonBackdrop(ctx, w, h, targets);
    }

    // Bullet holes left in wood/dust
    for (let i = this.bulletHoles.length - 1; i >= 0; i--) {
      const bh = this.bulletHoles[i];
      bh.life -= dt;
      if (bh.life <= 0) {
        this.bulletHoles.splice(i, 1);
        continue;
      }
      const bx = bh.x * w;
      const by = bh.y * h;
      ctx.save();
      ctx.globalAlpha = Math.min(1, bh.life);
      ctx.fillStyle = '#0f0a08';
      ctx.beginPath();
      ctx.arc(bx, by, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#d6a26e';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }

    // Draw targets
    for (const target of targets) {
      if (target.kind === 'bottle') {
        this.drawBottle(ctx, w, h, target);
      } else {
        this.drawCharacter(ctx, w, h, target, mode === 'saloon');
      }
    }

    // Sparks
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.life += dt;
      if (sp.life >= sp.maxLife) {
        this.sparks.splice(i, 1);
        continue;
      }
      sp.vy += 0.55 * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      ctx.save();
      ctx.globalAlpha = 1 - sp.life / sp.maxLife;
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(sp.x * w, sp.y * h, sp.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Pop texts ("PEW!", "0.39s!", "FOUL!")
    for (let i = this.popTexts.length - 1; i >= 0; i--) {
      const pt = this.popTexts[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        this.popTexts.splice(i, 1);
        continue;
      }
      const progress = pt.life / pt.maxLife;
      const px = pt.x * w;
      const py = (pt.y - progress * 0.08) * h;
      ctx.save();
      ctx.globalAlpha = Math.min(1, (1 - progress) * 1.6);
      ctx.font = `900 ${Math.round(28 * pt.scale)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#1c0f08';
      ctx.strokeText(pt.text, px, py);
      ctx.fillStyle = pt.color;
      ctx.fillText(pt.text, px, py);
      ctx.restore();
    }

    // Muzzle flash & Damage vignette
    if (this.muzzleFlash > 0.01) {
      ctx.fillStyle = `rgba(255, 240, 170, ${this.muzzleFlash * 0.35})`;
      ctx.fillRect(0, 0, w, h);
    }
    if (this.damageFlash > 0.01) {
      const grad = ctx.createRadialGradient(w / 2, h / 2, w * 0.15, w / 2, h / 2, w * 0.65);
      grad.addColorStop(0, 'rgba(220, 38, 38, 0)');
      grad.addColorStop(1, `rgba(220, 38, 38, ${this.damageFlash * 0.72})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();

    // Draw dual-wield aiming crosshairs crisp & unshaken on top
    for (const reticle of reticles) {
      const hovered = targetAt(targets, reticle.x, reticle.y, true) !== null;
      this.drawCrosshair(ctx, w, h, reticle, hovered, reticles.length > 1);
    }
  }

  private drawDuelBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    // Blazing Western sunset gradient
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.66);
    sky.addColorStop(0, '#2c1338');
    sky.addColorStop(0.38, '#9a2a2a');
    sky.addColorStop(0.74, '#ea580c');
    sky.addColorStop(1, '#fcd34d');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h * 0.66);

    // Giant high-noon/sunset sun disc
    const sunGrad = ctx.createRadialGradient(w * 0.5, h * 0.44, 15, w * 0.5, h * 0.44, Math.min(w, h) * 0.24);
    sunGrad.addColorStop(0, '#fffbeb');
    sunGrad.addColorStop(0.55, 'rgba(253, 224, 71, 0.9)');
    sunGrad.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.44, Math.min(w, h) * 0.24, 0, Math.PI * 2);
    ctx.fill();

    // Distant Monument Valley mesas
    ctx.fillStyle = '#5c1d1e';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.64);
    ctx.lineTo(w * 0.08, h * 0.5);
    ctx.lineTo(w * 0.19, h * 0.5);
    ctx.lineTo(w * 0.24, h * 0.6);
    ctx.lineTo(w * 0.34, h * 0.55);
    ctx.lineTo(w * 0.43, h * 0.63);
    ctx.lineTo(w * 0.62, h * 0.62);
    ctx.lineTo(w * 0.72, h * 0.47);
    ctx.lineTo(w * 0.84, h * 0.47);
    ctx.lineTo(w * 0.89, h * 0.59);
    ctx.lineTo(w, h * 0.56);
    ctx.lineTo(w, h * 0.66);
    ctx.lineTo(0, h * 0.66);
    ctx.closePath();
    ctx.fill();

    // Silhouetted wooden frontier buildings on far left & right
    ctx.fillStyle = '#2d1613';
    ctx.fillRect(0, h * 0.38, w * 0.14, h * 0.3);
    ctx.fillRect(w * 0.14, h * 0.47, w * 0.07, h * 0.21);
    ctx.fillRect(w * 0.84, h * 0.36, w * 0.16, h * 0.32);
    ctx.fillRect(w * 0.78, h * 0.46, w * 0.06, h * 0.22);

    // Warm lit saloon windows in the side buildings
    ctx.fillStyle = 'rgba(251, 191, 36, 0.75)';
    ctx.fillRect(w * 0.03, h * 0.44, w * 0.04, h * 0.07);
    ctx.fillRect(w * 0.085, h * 0.44, w * 0.035, h * 0.07);
    ctx.fillRect(w * 0.88, h * 0.42, w * 0.04, h * 0.07);
    ctx.fillRect(w * 0.935, h * 0.42, w * 0.04, h * 0.07);

    // Dusty frontier road
    const ground = ctx.createLinearGradient(0, h * 0.63, 0, h);
    ground.addColorStop(0, '#b45309');
    ground.addColorStop(0.4, '#92400e');
    ground.addColorStop(1, '#451a03');
    ctx.fillStyle = ground;
    ctx.fillRect(0, h * 0.63, w, h * 0.37);

    // Perspective dusty road ruts
    ctx.strokeStyle = 'rgba(254, 215, 170, 0.16)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(w * 0.44, h * 0.63);
    ctx.lineTo(w * 0.15, h);
    ctx.moveTo(w * 0.56, h * 0.63);
    ctx.lineTo(w * 0.85, h);
    ctx.stroke();

    // Rolling tumbleweed
    const tx = this.tumbleweedX * w;
    const ty = h * 0.76 - Math.abs(Math.sin(this.time * 4.5)) * 16;
    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(this.time * 4.2);
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 2.5;
    for (let r = 0; r < 4; r++) {
      ctx.beginPath();
      ctx.ellipse(0, 0, 16, 11, (r * Math.PI) / 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawSaloonBackdrop(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    targets: ActiveTarget[]
  ): void {
    // Full twilight desert sky behind the entire saloon (clears every pixel cleanly each frame!)
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.88);
    sky.addColorStop(0, '#1e1b4b');
    sky.addColorStop(0.35, '#9a2a2a');
    sky.addColorStop(0.7, '#c2410c');
    sky.addColorStop(1, '#f59e0b');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Main Saloon wooden facade
    const left = w * 0.11;
    const right = w * 0.89;
    const facadeW = right - left;
    const top = h * 0.14;
    const facadeH = h * 0.76;

    const woodGrad = ctx.createLinearGradient(0, top, 0, top + facadeH);
    woodGrad.addColorStop(0, '#78350f');
    woodGrad.addColorStop(0.5, '#6b2f0e');
    woodGrad.addColorStop(1, '#451a03');
    ctx.fillStyle = woodGrad;
    ctx.fillRect(left, top, facadeW, facadeH);

    // Horizontal wood planks
    ctx.strokeStyle = 'rgba(20, 8, 2, 0.35)';
    ctx.lineWidth = 2;
    for (let y = top; y < top + facadeH; y += 22) {
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }

    // False-front parapet & giant "DEADEYE SALOON" signboard
    ctx.fillStyle = '#451a03';
    ctx.fillRect(left - 14, top - 16, facadeW + 28, 28);
    ctx.fillStyle = '#291005';
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 4;
    const signW = Math.min(440, facadeW * 0.56);
    ctx.fillRect(w / 2 - signW / 2, top + 12, signW, 52);
    ctx.strokeRect(w / 2 - signW / 2, top + 12, signW, 52);
    ctx.fillStyle = '#fde047';
    ctx.font = '900 26px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('★ DEADEYE SALOON ★', w / 2, top + 47);

    // Second-story balcony railing divider
    ctx.fillStyle = '#3b1806';
    ctx.fillRect(left - 18, h * 0.50, facadeW + 36, 20);

    // Porch boardwalk floor
    ctx.fillStyle = '#3a1b0a';
    ctx.fillRect(0, h * 0.87, w, h * 0.13);

    // Draw the 6 dark interior windows / swinging saloon doors
    for (let i = 0; i < SALOON_SLOTS.length; i++) {
      const slot = SALOON_SLOTS[i];
      const sw = slot.w * w;
      const sh = slot.h * h;
      const sx = slot.x * w - sw / 2;
      const sy = slot.y * h - sh / 2;

      // Dark saloon interior
      const occupied = targets.some((t) => t.slotIndex === i);
      ctx.fillStyle = occupied ? '#1c0f0a' : '#120906';
      ctx.fillRect(sx, sy, sw, sh);

      // Wooden window frame
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 6;
      ctx.strokeRect(sx, sy, sw, sh);

      // Swinging double doors flap at the bottom of slot 4
      if (slot.isDoor) {
        const openSwing = occupied ? 0.25 : 0.92;
        ctx.fillStyle = '#92400e';
        ctx.strokeStyle = '#451a03';
        ctx.lineWidth = 3;
        const doorH = sh * 0.44;
        const doorW = (sw * 0.48) * openSwing;
        ctx.fillRect(sx + 3, sy + sh - doorH - 4, doorW, doorH);
        ctx.strokeRect(sx + 3, sy + sh - doorH - 4, doorW, doorH);
        ctx.fillRect(sx + sw - doorW - 3, sy + sh - doorH - 4, doorW, doorH);
        ctx.strokeRect(sx + sw - doorW - 3, sy + sh - doorH - 4, doorW, doorH);
      }
    }
  }

  private drawCharacter(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    target: ActiveTarget,
    clippedWindow: boolean
  ): void {
    const cx = target.x * w;
    const cy = target.y * h;
    const unit = Math.min(w, h) * 0.22 * target.scale;

    ctx.save();
    if (clippedWindow && target.slotIndex >= 0) {
      const slot = SALOON_SLOTS[target.slotIndex];
      const sw = slot.w * w;
      const sh = slot.h * h;
      ctx.beginPath();
      ctx.rect(slot.x * w - sw / 2 + 2, slot.y * h - sh / 2 - unit * 0.45, sw - 4, sh + unit * 0.45);
      ctx.clip();
    }

    // Pop-up / tumble-back offset
    let offsetY = 0;
    let rot = 0;
    let alpha = 1;
    if (target.state === 'entering') {
      const p = Math.min(1, target.stateTimer / 0.28);
      offsetY = (1 - p) * unit * 1.1;
    } else if (target.state === 'hit') {
      offsetY = target.stateTimer * unit * 1.4;
      rot = target.hitSpin * target.stateTimer * 3.5;
      alpha = Math.max(0, 1 - target.stateTimer * 1.25);
    }

    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy + offsetY);
    ctx.rotate(rot);

    if (target.kind === 'innocent') {
      this.drawInnocentTownsfolk(ctx, unit);
    } else {
      this.drawOutlawBody(ctx, unit, target);
    }

    ctx.restore();

    // Danger timer ring & comic "FIRE!!" callout drawn cleanly outside clip
    if (target.kind === 'outlaw' && target.state === 'fire_ready') {
      const frac = Math.max(0, 1 - target.fireElapsedSec / target.drawWindowSec);
      const ringR = Math.max(target.radiusX * w, target.radiusY * h) * 0.92;
      ctx.save();
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = frac > 0.4 ? '#fde047' : '#ef4444';
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      ctx.stroke();

      // Comic "FIRE!!" burst
      const pulse = 1 + Math.sin(this.time * 28) * 0.08;
      ctx.translate(cx, cy - target.radiusY * h - 18);
      ctx.scale(pulse, pulse);
      ctx.font = '900 32px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#1c0f08';
      ctx.strokeText('FIRE!!', 0, 0);
      ctx.fillStyle = '#fde047';
      ctx.fillText('FIRE!!', 0, 0);
      ctx.restore();
    } else if (target.kind === 'innocent' && target.state !== 'hit') {
      ctx.save();
      ctx.font = '900 18px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#0f172a';
      ctx.strokeText("DON'T SHOOT!", cx, cy - target.radiusY * h - 8);
      ctx.fillStyle = '#38bdf8';
      ctx.fillText("DON'T SHOOT!", cx, cy - target.radiusY * h - 8);
      ctx.restore();
    }
  }

  private drawOutlawBody(ctx: CanvasRenderingContext2D, u: number, target: ActiveTarget): void {
    const s = target.style;
    const isFire = target.state === 'fire_ready' || target.state === 'fired_at_player';
    const isHit = target.state === 'hit';
    const sway = Math.sin(this.time * 3.5 + target.uid) * (u * 0.02);

    // Shadow underneath boots (in Duel mode)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.ellipse(0, u * 1.05, u * 0.52, u * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();

    // Boots & legs
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-u * 0.24, u * 0.42, u * 0.18, u * 0.62);
    ctx.fillRect(u * 0.06, u * 0.42, u * 0.18, u * 0.62);

    // Duster coat & torso
    ctx.fillStyle = s.coatColor;
    ctx.beginPath();
    ctx.roundRect(-u * 0.38, -u * 0.18 + sway, u * 0.76, u * 0.74, u * 0.12);
    ctx.fill();
    ctx.strokeStyle = '#1c0f08';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Inner shirt & shiny belt buckle
    ctx.fillStyle = s.shirtColor;
    ctx.fillRect(-u * 0.14, -u * 0.15 + sway, u * 0.28, u * 0.5);
    ctx.fillStyle = '#1c0f08';
    ctx.fillRect(-u * 0.36, u * 0.33 + sway, u * 0.72, u * 0.1);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(-u * 0.09, u * 0.31 + sway, u * 0.18, u * 0.14);

    // Arms & revolvers!
    ctx.strokeStyle = s.coatColor;
    ctx.lineWidth = u * 0.15;
    ctx.lineCap = 'round';
    if (isFire) {
      // Drawn forward aiming straight at player!
      ctx.beginPath();
      ctx.moveTo(-u * 0.34, -u * 0.05);
      ctx.lineTo(-u * 0.52, u * 0.08);
      ctx.moveTo(u * 0.34, -u * 0.05);
      ctx.lineTo(u * 0.52, u * 0.08);
      ctx.stroke();

      // Chrome revolver barrel pointing at camera
      for (const side of [-1, 1]) {
        ctx.fillStyle = '#94a3b8';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(side * u * 0.52, u * 0.06, u * 0.10, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#09090b';
        ctx.beginPath();
        ctx.arc(side * u * 0.52, u * 0.06, u * 0.045, 0, Math.PI * 2);
        ctx.fill();
      }
      // Blazing muzzle burst if outlaw fired!
      if (target.state === 'fired_at_player') {
        ctx.fillStyle = '#fef08a';
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(side * u * 0.52, u * 0.06, u * 0.24, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      // Hands hovering tensely over holsters
      ctx.beginPath();
      ctx.moveTo(-u * 0.34, -u * 0.04 + sway);
      ctx.lineTo(-u * 0.44, u * 0.34 + sway);
      ctx.moveTo(u * 0.34, -u * 0.04 + sway);
      ctx.lineTo(u * 0.44, u * 0.34 + sway);
      ctx.stroke();
    }

    // Head
    ctx.fillStyle = s.skinColor;
    ctx.strokeStyle = '#1c0f08';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, -u * 0.44 + sway, u * 0.26, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Eyes — flash electric yellow when FIRE!! or X-eyes when hit!
    if (isHit) {
      ctx.strokeStyle = '#1c0f08';
      ctx.lineWidth = 3.5;
      for (const ex of [-u * 0.09, u * 0.09]) {
        const ey = -u * 0.46 + sway;
        ctx.beginPath();
        ctx.moveTo(ex - 6, ey - 6);
        ctx.lineTo(ex + 6, ey + 6);
        ctx.moveTo(ex + 6, ey - 6);
        ctx.lineTo(ex - 6, ey + 6);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = isFire ? '#fde047' : '#111827';
      ctx.beginPath();
      ctx.arc(-u * 0.09, -u * 0.46 + sway, isFire ? u * 0.06 : u * 0.038, 0, Math.PI * 2);
      ctx.arc(u * 0.09, -u * 0.46 + sway, isFire ? u * 0.06 : u * 0.038, 0, Math.PI * 2);
      ctx.fill();
      if (isFire) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    // Bandana or mustache
    if (s.bandanaColor) {
      ctx.fillStyle = s.bandanaColor;
      ctx.beginPath();
      ctx.moveTo(-u * 0.24, -u * 0.36 + sway);
      ctx.lineTo(u * 0.24, -u * 0.36 + sway);
      ctx.lineTo(0, -u * 0.14 + sway);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#1c0f08';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (s.mustache) {
      ctx.fillStyle = '#1c0f08';
      ctx.beginPath();
      ctx.ellipse(-u * 0.08, -u * 0.34 + sway, u * 0.1, u * 0.04, -0.2, 0, Math.PI * 2);
      ctx.ellipse(u * 0.08, -u * 0.34 + sway, u * 0.1, u * 0.04, 0.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hat (flies spinning off when shot!)
    ctx.save();
    ctx.translate(target.hatFlyX * u, -u * 0.64 + sway + target.hatFlyY * u);
    if (isHit) ctx.rotate(target.stateTimer * 7);
    ctx.fillStyle = s.hatColor;
    ctx.strokeStyle = '#1c0f08';
    ctx.lineWidth = 3;

    const brimW = s.hatStyle === 'sombrero' ? u * 0.62 : s.hatStyle === 'bowler' ? u * 0.36 : u * 0.48;
    // Brim
    ctx.beginPath();
    ctx.ellipse(0, 0, brimW, u * 0.10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Crown
    const crownH = s.hatStyle === 'tall' ? u * 0.36 : s.hatStyle === 'sombrero' ? u * 0.30 : u * 0.24;
    ctx.beginPath();
    ctx.roundRect(-u * 0.24, -crownH, u * 0.48, crownH + 4, [u * 0.12, u * 0.12, 2, 2]);
    ctx.fill();
    ctx.stroke();
    // Hat band
    ctx.fillStyle = s.hatBand;
    ctx.fillRect(-u * 0.24, -u * 0.07, u * 0.48, u * 0.065);
    ctx.restore();
  }

  private drawInnocentTownsfolk(ctx: CanvasRenderingContext2D, u: number): void {
    // Friendly bartender / mayor holding up a white peace hanky
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(-u * 0.32, -u * 0.16, u * 0.64, u * 0.68, u * 0.1);
    ctx.fill();
    ctx.stroke();

    // Blue bow-tie
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(-u * 0.08, -u * 0.12, u * 0.16, u * 0.08);

    // Waving white hanky!
    const wave = Math.sin(this.time * 12) * u * 0.1;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(u * 0.28 + wave, -u * 0.45, u * 0.28, u * 0.22, 4);
    ctx.fill();
    ctx.stroke();

    // Smiling head
    ctx.fillStyle = '#f8d2b4';
    ctx.beginPath();
    ctx.arc(0, -u * 0.42, u * 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-u * 0.08, -u * 0.45, u * 0.032, 0, Math.PI * 2);
    ctx.arc(u * 0.08, -u * 0.45, u * 0.032, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, -u * 0.36, u * 0.09, 0.15, Math.PI - 0.15);
    ctx.stroke();
  }

  private drawBottle(ctx: CanvasRenderingContext2D, w: number, h: number, target: ActiveTarget): void {
    const cx = target.x * w;
    const cy = target.y * h;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(this.time * 6 + target.uid);
    ctx.fillStyle = '#22c55e';
    ctx.strokeStyle = '#052e16';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(-13, -18, 26, 38, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillRect(-6, -34, 12, 18);
    ctx.strokeRect(-6, -34, 12, 18);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(-10, -4, 20, 14);
    ctx.restore();
  }

  private drawCrosshair(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    reticle: AimReticle,
    lockedOn: boolean,
    isDual: boolean
  ): void {
    const x = reticle.x * w;
    const y = reticle.y * h;
    const kick = reticle.recoil * 16;
    const baseR = 25 + kick;
    const primaryColor =
      reticle.id === 1 ? '#38bdf8' : lockedOn ? '#fde047' : '#ef4444';

    ctx.save();
    ctx.translate(x, y);

    // Outer glow ring
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = lockedOn ? 4 : 3;
    ctx.shadowColor = primaryColor;
    ctx.shadowBlur = lockedOn ? 14 : 6;
    ctx.beginPath();
    ctx.arc(0, 0, baseR, 0, Math.PI * 2);
    ctx.stroke();

    // Deadeye Auto-Lock hold-to-fire progress arc!
    if (reticle.lockProgress > 0.02) {
      ctx.strokeStyle = '#22c55e';
      ctx.shadowColor = '#22c55e';
      ctx.shadowBlur = 12;
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.arc(
        0,
        0,
        baseR + 7,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * Math.min(1, reticle.lockProgress)
      );
      ctx.stroke();
    }

    // Inner precision crosshair ticks
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(-baseR - 10, 0);
    ctx.lineTo(-8, 0);
    ctx.moveTo(8, 0);
    ctx.lineTo(baseR + 10, 0);
    ctx.moveTo(0, -baseR - 10);
    ctx.lineTo(0, -8);
    ctx.moveTo(0, 8);
    ctx.lineTo(0, baseR + 10);
    ctx.stroke();

    // Center dot
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Dual-wield hand badge (L / R)
    if (isDual) {
      ctx.font = '900 13px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#09090b';
      ctx.fillRect(baseR - 4, -baseR - 12, 18, 18);
      ctx.fillStyle = primaryColor;
      ctx.fillText(reticle.handedness === 'Left' ? 'L' : 'R', baseR + 5, -baseR + 2);
    }

    ctx.restore();
  }
}
