/**
 * Token bucket for the public invoice callback.
 *
 * The callback is the one route arbitrary payers reach without a login, and it
 * ends in a request to the recipient's wallet. Without a limit, anyone who
 * has an address's file can drive that without bound.
 *
 * Keyed per username: it is the recipient's wallet being protected,
 * and a payer's IP is not a useful identity behind mobile carriers and
 * wallet-provider proxies.
 *
 * Caveat worth knowing: on a serverless platform this is per-isolate, so it is
 * a brake rather than a hard guarantee. A long-running server (install.sh,
 * Docker) does not have this problem.
 */

export type RateDecision =
  | { allowed: true }
  | { allowed: false; retryAfterMs: number };

export type TokenBucketOptions = {
  /** Burst size: requests allowed back to back from idle. */
  capacity?: number;
  /** Sustained rate. */
  refillPerMinute?: number;
  /** Cap on tracked keys, so unknown usernames cannot grow the map. */
  maxKeys?: number;
};

type Bucket = { tokens: number; updatedAt: number };

export class TokenBucket {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly maxKeys: number;

  constructor(options: TokenBucketOptions = {}) {
    this.capacity = options.capacity ?? 20;
    this.refillPerMs = (options.refillPerMinute ?? 10) / 60_000;
    this.maxKeys = options.maxKeys ?? 5_000;
  }

  take(key: string, now: number = Date.now()): RateDecision {
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, updatedAt: now };

    const refilled = Math.min(
      this.capacity,
      bucket.tokens + (now - bucket.updatedAt) * this.refillPerMs,
    );

    if (refilled < 1) {
      // Keep updatedAt moving so the refill clock keeps running.
      this.buckets.set(key, { tokens: refilled, updatedAt: now });
      return {
        allowed: false,
        retryAfterMs: Math.ceil((1 - refilled) / this.refillPerMs),
      };
    }

    this.buckets.set(key, { tokens: refilled - 1, updatedAt: now });
    this.evictIfNeeded();
    return { allowed: true };
  }

  /** Test/observability helper. */
  size(): number {
    return this.buckets.size;
  }

  private evictIfNeeded(): void {
    if (this.buckets.size <= this.maxKeys) {
      return;
    }
    let excess = this.buckets.size - this.maxKeys;
    for (const key of this.buckets.keys()) {
      this.buckets.delete(key);
      if (--excess <= 0) {
        break;
      }
    }
  }
}
