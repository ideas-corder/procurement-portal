import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Counts failed attempts per key in a sliding window (audit A5: no brute-force
 * protection on sign-in or set-password).
 *
 * In memory, per API process: enough for one API instance (which is what runs
 * today), and a restart clears it. Only FAILURES are recorded, so the e2e
 * scripts and normal users, who sign in successfully many times, never meet it.
 */
export class AttemptLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds until `key` may try again; 0 when it may try now. */
  retryAfterMs(key: string): number {
    const recent = this.recent(key);
    if (recent.length < this.max) return 0;
    return Math.max(1, recent[recent.length - this.max] + this.windowMs - this.now());
  }

  fail(key: string): void {
    const recent = this.recent(key);
    recent.push(this.now());
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.sweep();
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  private recent(key: string): number[] {
    const since = this.now() - this.windowMs;
    return (this.hits.get(key) ?? []).filter(t => t > since);
  }

  /** Drop keys with nothing left in the window, so the map cannot grow without bound. */
  private sweep(): void {
    for (const key of [...this.hits.keys()]) {
      const recent = this.recent(key);
      if (recent.length === 0) this.hits.delete(key); else this.hits.set(key, recent);
    }
  }
}

/** 429 with a sentence a person can act on. */
export function tooManyAttempts(waitMs: number, what = 'sign-in'): HttpException {
  const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
  return new HttpException(
    `Too many failed ${what} attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
