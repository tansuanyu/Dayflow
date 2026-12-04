type Window = { count: number; resetAt: number };

/** Fixed-window limiter for failed bearer authentication, per client and globally. */
export class AuthRateLimiter {
  private readonly failures = new Map<string, Window>();
  private global: Window = { count: 0, resetAt: 0 };
  private readonly maximumEntries = 10_000;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  retryAfter(key: string): number | null {
    const current = this.now();
    const globalWindow = this.activeWindow(this.global, current);
    if (globalWindow && globalWindow.count >= this.limit) {
      return Math.max(1, Math.ceil((globalWindow.resetAt - current) / 1000));
    }
    const window = this.failures.get(key);
    if (window && window.resetAt <= current) {
      this.failures.delete(key);
      return null;
    }
    if (window && window.count >= this.limit) {
      return Math.max(1, Math.ceil((window.resetAt - current) / 1000));
    }
    return null;
  }

  recordFailure(key: string): void {
    const current = this.now();
    this.global = this.nextWindow(this.global, current);
    this.global.count += 1;
    const window = this.failures.get(key);
    const next = window && window.resetAt > current ? window : { count: 0, resetAt: current + this.windowMs };
    next.count += 1;
    this.failures.set(key, next);
    if (this.failures.size > this.maximumEntries) {
      const oldest = [...this.failures.entries()].sort((left, right) => left[1].resetAt - right[1].resetAt)[0];
      if (oldest) this.failures.delete(oldest[0]);
    }
  }

  reset(key: string): void {
    this.failures.delete(key);
  }

  private activeWindow(window: Window, current: number): Window | null {
    return window.resetAt > current ? window : null;
  }

  private nextWindow(window: Window, current: number): Window {
    return window.resetAt > current ? window : { count: 0, resetAt: current + this.windowMs };
  }
}
