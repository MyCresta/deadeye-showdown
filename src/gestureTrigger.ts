interface AimSample {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  thumbRatio: number;
  time: number;
}

// One instance per reticle. All distances are relative to the camera image.
export class GestureTrigger {
  private anchor: AimSample | null = null;
  private movementStart = 0;
  private raisedFrames = 0;
  private thumbFrames = 0;
  private cooldownUntil = 0;
  progress = 0;

  reset(): void {
    this.anchor = null;
    this.movementStart = 0;
    this.raisedFrames = 0;
    this.thumbFrames = 0;
    this.progress = 0;
  }

  update(sample: AimSample, scale: number, fingerMode: boolean) {
    if (sample.time < this.cooldownUntil) return null;
    const a = this.anchor;
    if (!a) {
      this.anchor = sample;
      return null;
    }

    const dx = Math.abs(sample.rawX - a.rawX);
    const up = a.rawY - sample.rawY;
    const tolerance = Math.max(0.014, scale * 0.12);
    const steady = Math.hypot(dx, up) <= tolerance;
    if (this.progress < 1) {
      if (!steady) {
        this.reset();
        this.anchor = sample;
      } else {
        this.progress = Math.min(1, (sample.time - a.time) / 230);
        // Remember the settled crosshair, not the motion used to fire.
        a.x = sample.x;
        a.y = sample.y;
        a.thumbRatio = sample.thumbRatio;
      }
      return null;
    }

    let kind: 'thumb' | 'flick' | null = null;
    if (!this.movementStart && steady) {
      // The thumb must be cocked first, then down on two separate frames.
      if (fingerMode && a.thumbRatio >= 0.78 && sample.thumbRatio < 0.52) {
        if (++this.thumbFrames >= 2) kind = 'thumb';
      } else {
        this.thumbFrames = 0;
        if (sample.thumbRatio >= 0.78) a.thumbRatio = sample.thumbRatio;
        a.x = sample.x;
        a.y = sample.y;
      }
    } else {
      // Aiming at a higher target is not a flick. Require an upward stroke
      // followed by a return to the original aim within a short window.
      if (!this.movementStart) this.movementStart = sample.time;
      const elapsed = sample.time - this.movementStart;
      const height = Math.max(0.045, scale * 0.36);
      if (elapsed > 320 || dx > height * 0.55 || up < -tolerance) {
        this.reset();
      } else if (this.raisedFrames >= 2 && up < height * 0.4) {
        kind = 'flick';
      } else if (steady) {
        this.reset();
      } else if (elapsed <= 165 && up >= height) {
        this.raisedFrames++;
      } else if (elapsed > 165 && this.raisedFrames < 2) {
        this.reset();
      }
    }

    if (!kind) return null;
    this.reset();
    this.cooldownUntil = sample.time + 300;
    return { kind, fireX: a.x, fireY: a.y };
  }
}
