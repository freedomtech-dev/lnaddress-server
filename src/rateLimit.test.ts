import { expect, test } from "vitest";
import { TokenBucket } from "./rateLimit.js";

const OPTIONS = { capacity: 5, refillPerMinute: 60 }; // 1 token/second

test("a full bucket allows a burst, then refuses", () => {
  const bucket = new TokenBucket(OPTIONS);
  const now = 1_000_000;
  for (let i = 0; i < 5; i++) {
    expect(bucket.take("alice", now).allowed, `request ${i + 1}`).toBe(true);
  }
  const sixth = bucket.take("alice", now);
  expect(sixth.allowed).toBe(false);
  if (!sixth.allowed) {
    expect(sixth.retryAfterMs).toBeGreaterThan(0);
    expect(sixth.retryAfterMs).toBeLessThanOrEqual(1000);
  }
});

test("tokens refill over time", () => {
  const bucket = new TokenBucket(OPTIONS);
  const now = 0;
  for (let i = 0; i < 5; i++) bucket.take("alice", now);
  expect(bucket.take("alice", now).allowed).toBe(false);

  // One second later, one token is back.
  expect(bucket.take("alice", now + 1_000).allowed).toBe(true);
  expect(bucket.take("alice", now + 1_000).allowed).toBe(false);
});

test("refill is capped at the burst size", () => {
  const bucket = new TokenBucket(OPTIONS);
  bucket.take("alice", 0);
  // An hour of idling must not bank an hour's worth of tokens.
  const later = 3_600_000;
  for (let i = 0; i < 5; i++) {
    expect(bucket.take("alice", later).allowed, `request ${i + 1}`).toBe(true);
  }
  expect(bucket.take("alice", later).allowed).toBe(false);
});

test("recipients are limited independently", () => {
  const bucket = new TokenBucket(OPTIONS);
  for (let i = 0; i < 5; i++) bucket.take("alice", 0);
  expect(bucket.take("alice", 0).allowed).toBe(false);
  expect(bucket.take("bob", 0).allowed).toBe(true);
});

test("a blocked caller cannot starve the refill clock", () => {
  // Hammering while blocked must not push the retry time further out.
  const bucket = new TokenBucket(OPTIONS);
  for (let i = 0; i < 5; i++) bucket.take("alice", 0);
  for (let t = 0; t < 900; t += 100) bucket.take("alice", t);
  expect(bucket.take("alice", 1_000).allowed).toBe(true);
});

test("the key map stays bounded", () => {
  const bucket = new TokenBucket({ ...OPTIONS, maxKeys: 50 });
  for (let i = 0; i < 500; i++) bucket.take(`user-${i}`, 0);
  expect(bucket.size()).toBeLessThanOrEqual(50);
});
