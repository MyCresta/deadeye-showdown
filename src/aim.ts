// Work in calibrated screen coordinates. Filter measurement noise at camera
// rate and move the visible (and hittable) point at display rate.
export class AimFilter {
  x = 0.5;
  y = 0.5;
  private targetX = 0.5;
  private targetY = 0.5;
  private pendingJump = false;

  sample(x: number, y: number, dt: number, first: boolean): void {
    if (first) {
      this.x = this.targetX = x;
      this.y = this.targetY = y;
      this.pendingJump = false;
      return;
    }
    const distance = Math.hypot(x - this.targetX, y - this.targetY);
    if (distance > 0.18 && !this.pendingJump) {
      this.pendingJump = true;
      return;
    }
    this.pendingJump = false;
    const motion = Math.min(1, Math.max(0, (distance - 0.012) / 0.065));
    const alpha = (1 - Math.exp(-(6 + 38 * motion) * dt)) * Math.min(1, distance / 0.012);
    this.targetX += (x - this.targetX) * alpha;
    this.targetY += (y - this.targetY) * alpha;
  }

  advance(dt: number): void {
    const blend = 1 - Math.exp(-36 * dt);
    this.x += (this.targetX - this.x) * blend;
    this.y += (this.targetY - this.y) * blend;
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
