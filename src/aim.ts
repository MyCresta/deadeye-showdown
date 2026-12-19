// The fingertip sets the destination. Knuckles give an independent indication
// of travel, so a moving hand needn't wait for another camera frame.
class AimAxis {
  position = 0.5;
  private moving = 0;
  private estimate = 0.5;
  private previous = 0.5;
  private knuckle = 0.5;
  private destination = 0.5;
  private remaining = 0;

  sample(value: number, dt: number, first: boolean, noise: number, knuckle?: number): void {
    if (first) {
      this.position = this.destination = this.estimate = this.previous = value;
      this.knuckle = knuckle ?? value;
      this.remaining = 0;
      this.moving = 0;
      return;
    }

    const delta = value - this.estimate;
    const distance = Math.abs(delta);
    const direction = Math.sign(delta);
    const repeated = direction * (this.previous - this.estimate);
    const shared = knuckle === undefined ? 0 : direction * (knuckle - this.knuckle);
    this.previous = value;

    // Reject a lone bad landmark. Finger-only moves and Arm Aim can still
    // confirm a change with two samples on the same side of the sight.
    const support = Math.max(shared, repeated, 0);
    if (distance > 3 * noise && support < distance * 0.35) return;

    // Accelerate the part of the movement confirmed by the knuckles or
    // repeated tip readings. Ease back to the resting gain after a sweep.
    const agreed = Math.max(0, Math.min(distance, shared));
    const sustained = Math.max(0, Math.min(distance, repeated));
    // Uncorroborated fingertip or wrist readings need twice the travel.
    const evidence = Math.max(agreed, sustained * 0.5) / noise;
    const motion = Math.max(0, Math.min(1, 3 * evidence - 2));
    this.moving = Math.max(motion, this.moving * Math.exp(-6 * dt));
    const slow = 1 - Math.exp(-3.2 * dt);
    const fast = 1 - Math.exp(-120 * dt);
    const gain = slow + (fast - slow) * this.moving;
    const confirmed = Math.max(agreed, sustained * motion);
    this.estimate += direction * (confirmed * gain + (distance - confirmed) * slow);
    if (knuckle !== undefined) this.knuckle += (knuckle - this.knuckle) * gain;

    // Hold inside a small rest radius. Interpolate over one camera interval
    // to fill display frames without a second low-pass filter trailing behind.
    const radius = 0.0037 * (1 - this.moving);
    const travel = this.estimate - this.position;
    this.destination = this.position + Math.sign(travel) * Math.max(0, Math.abs(travel) - radius);
    this.remaining = Math.min(dt, 0.05);
  }

  advance(dt: number): void {
    if (this.remaining <= 0) return;
    this.position += (this.destination - this.position) * Math.min(1, dt / this.remaining);
    this.remaining -= dt;
  }
}

export class AimFilter {
  private readonly horizontal = new AimAxis();
  private readonly vertical = new AimAxis();

  get x(): number { return this.horizontal.position; }
  get y(): number { return this.vertical.position; }

  sample(
    x: number,
    y: number,
    dt: number,
    first: boolean,
    noiseX = 0.018,
    noiseY = 0.021,
    knuckles?: { x: number; y: number }
  ): void {
    this.horizontal.sample(x, dt, first, noiseX, knuckles?.x);
    this.vertical.sample(y, dt, first, noiseY, knuckles?.y);
  }

  advance(dt: number): void {
    this.horizontal.advance(dt);
    this.vertical.advance(dt);
  }
}

// Collect a short cluster of real camera readings. A missed frame or a
// stray landmark pauses the ring. Sustained movement starts a new cluster.
export class CalibrationHold {
  point: { rawX: number; rawY: number } | null = null;
  private samples = 0;
  private lastGoodMs = 0;
  private heldMs = 0;
  private paused = false;

  get progress(): number { return Math.min(1, this.heldMs / 650); }

  reset(): void {
    this.point = null;
    this.samples = 0;
    this.heldMs = 0;
    this.paused = false;
  }

  update(sample: { rawX: number; rawY: number; sampleMs: number } | undefined, nowMs: number): void {
    if (this.point && nowMs - this.lastGoodMs > 240) this.reset();
    if (!sample) {
      this.paused = true;
      return;
    }

    const { rawX, rawY, sampleMs } = sample;
    if (!this.point) {
      this.point = { rawX, rawY };
      this.samples = 1;
    } else {
      if (sampleMs === this.lastGoodMs) return;
      if (Math.hypot(rawX - this.point.rawX, rawY - this.point.rawY) > 0.045) {
        this.paused = true;
        return;
      }
      if (!this.paused) this.heldMs += Math.min(100, sampleMs - this.lastGoodMs);
      this.samples++;
      this.point.rawX += (rawX - this.point.rawX) / this.samples;
      this.point.rawY += (rawY - this.point.rawY) / this.samples;
    }
    this.paused = false;
    this.lastGoodMs = sampleMs;
  }
}

// A visible low hand arms the trigger. Require consecutive raised samples,
// then stay latched until the player lowers that same hand again.
export class RaiseTrigger {
  ready = false;
  private since = 0;
  private lastSeen = 0;

  reset(): void {
    this.ready = false;
    this.since = 0;
    this.lastSeen = 0;
  }

  update(height: number, now: number): boolean {
    if (now - this.lastSeen > 180) this.reset();
    this.lastSeen = now;
    const inZone = this.ready ? height > 0 : height < -0.3;
    if (!inZone) {
      this.since = 0;
      return false;
    }
    if (!this.since) this.since = now;
    if (now - this.since < (this.ready ? 55 : 100)) return false;
    this.since = 0;
    this.ready = !this.ready;
    return !this.ready;
  }
}
