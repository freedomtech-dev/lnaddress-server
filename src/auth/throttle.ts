/**
 * Per-client login throttling (FR-5 / NFR-4).
 *
 * In-memory and deliberately tiny: this is a single-operator deployment, so the
 * only job is to slow down online guessing at the login form. Entries are
 * capped so a flood of distinct source addresses cannot grow the map without
 * bound.
 */

export type ThrottleDecision =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number };

export type LoginThrottleOptions = {
  /** Failures tolerated before any delay is imposed. */
  freeAttempts?: number;
  /** Lockout applied at the first throttled failure; doubles from there. */
  baseDelayMs?: number;
  /** Upper bound on a single lockout. */
  maxDelayMs?: number;
  /** Failure counters older than this are forgotten. */
  windowMs?: number;
  /** Maximum tracked clients. */
  maxEntries?: number;
};

type Entry = {
  failures: number;
  lockedUntil: number;
  updatedAt: number;
};

export class LoginThrottle {
  private readonly entries = new Map<string, Entry>();
  private readonly freeAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;

  constructor(options: LoginThrottleOptions = {}) {
    this.freeAttempts = options.freeAttempts ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 5_000;
    this.maxDelayMs = options.maxDelayMs ?? 15 * 60_000;
    this.windowMs = options.windowMs ?? 60 * 60_000;
    this.maxEntries = options.maxEntries ?? 1_000;
  }

  check(clientId: string, now: number = Date.now()): ThrottleDecision {
    const entry = this.entries.get(clientId);
    if (!entry) {
      return { allowed: true };
    }
    if (now - entry.updatedAt > this.windowMs) {
      this.entries.delete(clientId);
      return { allowed: true };
    }
    if (entry.lockedUntil > now) {
      return { allowed: false, retryAfterMs: entry.lockedUntil - now };
    }
    return { allowed: true };
  }

  recordFailure(clientId: string, now: number = Date.now()): ThrottleDecision {
    const existing = this.entries.get(clientId);
    const stale = existing && now - existing.updatedAt > this.windowMs;
    const failures = (stale || !existing ? 0 : existing.failures) + 1;

    const overage = failures - this.freeAttempts;
    const lockMs = overage > 0
      ? Math.min(this.baseDelayMs * 2 ** (overage - 1), this.maxDelayMs)
      : 0;

    this.entries.set(clientId, {
      failures,
      lockedUntil: now + lockMs,
      updatedAt: now,
    });
    this.evictIfNeeded();

    return lockMs > 0 ? { allowed: false, retryAfterMs: lockMs } : { allowed: true };
  }

  recordSuccess(clientId: string): void {
    this.entries.delete(clientId);
  }

  /** Test/observability helper. */
  size(): number {
    return this.entries.size;
  }

  private evictIfNeeded(): void {
    if (this.entries.size <= this.maxEntries) {
      return;
    }
    // Map preserves insertion order; re-inserting on each failure keeps the
    // least recently touched entries at the front.
    const excess = this.entries.size - this.maxEntries;
    let removed = 0;
    for (const key of this.entries.keys()) {
      this.entries.delete(key);
      if (++removed >= excess) {
        break;
      }
    }
  }
}

/**
 * Best-effort client identity for throttling. Proxy headers are attacker
 * controlled, so a spoofed value only ever splits an attacker's own bucket —
 * it can never unlock someone else's.
 */
export function clientIdFromHeaders(
  headers: Headers,
  fallback = "unknown",
): string {
  const candidates = [
    headers.get("Fly-Client-IP"),
    headers.get("CF-Connecting-IP"),
    headers.get("X-Forwarded-For")?.split(",")[0],
    headers.get("X-Real-IP"),
  ];
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value) {
      return value;
    }
  }
  return fallback;
}
