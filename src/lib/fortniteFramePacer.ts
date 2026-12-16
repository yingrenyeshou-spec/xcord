/** Caps WebGL draws without throttling input, simulation, or networking. */
export class FortniteFramePacer {
  private limit = -1;
  private nextAt = 0;

  shouldDraw(now: number, limit: number): boolean {
    if (limit <= 0) {
      this.limit = 0;
      return true;
    }
    const interval = 1000 / limit;
    if (limit !== this.limit) {
      this.limit = limit;
      this.nextAt = now + interval;
      return true;
    }
    // Account for floating-point rounding at exact display refresh boundaries.
    if (now + 1e-6 < this.nextAt) return false;
    // Maintain the target cadence even if the display refresh doesn't divide it.
    // Skip missed deadlines instead of issuing a burst after a tab resumes.
    this.nextAt += (1 + Math.floor(Math.max(0, now + 1e-6 - this.nextAt) / interval)) * interval;
    return true;
  }
}
