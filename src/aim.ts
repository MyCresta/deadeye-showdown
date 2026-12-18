// Screen-space precision filter. A fast response needs two samples on the same
// side of the estimate. A large horizontal movement never amplifies vertical noise.
class AimAxis {
  position = 0.5;
  private estimate = 0.5;
  private previous = 0.5;

  sample(value: number, dt: number, first: boolean, noise: number): void {
    if (first) {
      this.position = this.estimate = this.previous = value;
      return;
    }
    const error = value - this.estimate;
    const support = Math.sign(error) * (this.previous - this.estimate);
    this.previous = value;
    if (Math.abs(error) > noise * 3 && support < noise) return;

    const confirmed = Math.min(Math.abs(error), support);
    const motion = Math.max(0, Math.min(1, (confirmed / noise - 0.65) / 2));
    const rate = 4 + 48 * motion * motion;
    const step = Math.min(Math.abs(error), Math.max(noise, support * 2));
    this.estimate += Math.sign(error) * step * (1 - Math.exp(-rate * dt));
  }

  advance(dt: number): void {
    // Let the estimate move inside a small radius without shaking the sight.
    // Slide the boundary with it so fine corrections never have to jump.
    const delta = this.estimate - this.position;
    const travel = Math.max(0, Math.abs(delta) - 0.0035);
    this.position += Math.sign(delta) * travel * (1 - Math.exp(-42 * dt));
  }
}

export class AimFilter {
  private readonly horizontal = new AimAxis();
  private readonly vertical = new AimAxis();

  get x(): number { return this.horizontal.position; }
  get y(): number { return this.vertical.position; }

  sample(x: number, y: number, dt: number, first: boolean, noiseX = 0.018, noiseY = 0.021): void {
    this.horizontal.sample(x, dt, first, noiseX);
    this.vertical.sample(y, dt, first, noiseY);
  }

  advance(dt: number): void {
    this.horizontal.advance(dt);
    this.vertical.advance(dt);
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
