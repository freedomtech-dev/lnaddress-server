import { expect, test } from "vitest";
import { clientIdFromHeaders, LoginThrottle } from "./throttle.js";

const OPTIONS = {
  freeAttempts: 3,
  baseDelayMs: 5_000,
  maxDelayMs: 60_000,
  windowMs: 600_000,
};

test("the first attempts are allowed, then lockouts start", () => {
  const throttle = new LoginThrottle(OPTIONS);
  const now = 1_000_000;

  expect(throttle.check("1.2.3.4", now)).toEqual({ allowed: true });

  // Three failures are free.
  for (let i = 0; i < 3; i++) {
    expect(throttle.recordFailure("1.2.3.4", now).allowed, `failure ${i + 1}`).toBe(true);
    expect(throttle.check("1.2.3.4", now).allowed).toBe(true);
  }

  // The fourth locks the client out.
  const fourth = throttle.recordFailure("1.2.3.4", now);
  expect(fourth).toEqual({ allowed: false, retryAfterMs: 5_000 });
  expect(throttle.check("1.2.3.4", now)).toEqual({
    allowed: false,
    retryAfterMs: 5_000,
  });
});

test("lockouts back off exponentially and are capped", () => {
  const throttle = new LoginThrottle(OPTIONS);
  const now = 0;
  const delays: number[] = [];
  for (let i = 0; i < 8; i++) {
    const result = throttle.recordFailure("attacker", now);
    delays.push(result.allowed ? 0 : result.retryAfterMs);
  }
  expect(delays).toEqual([0, 0, 0, 5_000, 10_000, 20_000, 40_000, 60_000]);
});

test("the lockout lifts once it elapses", () => {
  const throttle = new LoginThrottle(OPTIONS);
  const now = 500_000;
  for (let i = 0; i < 4; i++) throttle.recordFailure("client", now);

  expect(throttle.check("client", now + 4_999).allowed).toBe(false);
  expect(throttle.check("client", now + 5_000).allowed).toBe(true);
});

test("a successful login clears the client's failures", () => {
  const throttle = new LoginThrottle(OPTIONS);
  const now = 0;
  for (let i = 0; i < 5; i++) throttle.recordFailure("client", now);
  expect(throttle.check("client", now).allowed).toBe(false);

  throttle.recordSuccess("client");
  expect(throttle.check("client", now).allowed).toBe(true);
  // Counting restarts from zero.
  expect(throttle.recordFailure("client", now).allowed).toBe(true);
});

test("clients are throttled independently", () => {
  const throttle = new LoginThrottle(OPTIONS);
  for (let i = 0; i < 5; i++) throttle.recordFailure("attacker", 0);
  expect(throttle.check("attacker", 0).allowed).toBe(false);
  expect(throttle.check("operator", 0).allowed).toBe(true);
});

test("failure counters expire after the window", () => {
  const throttle = new LoginThrottle(OPTIONS);
  for (let i = 0; i < 5; i++) throttle.recordFailure("client", 0);

  const later = OPTIONS.windowMs + 1;
  expect(throttle.check("client", later).allowed).toBe(true);
  // And the counter restarts rather than resuming mid-backoff.
  expect(throttle.recordFailure("client", later).allowed).toBe(true);
});

test("the entry map stays bounded under a flood of distinct clients", () => {
  const throttle = new LoginThrottle({ ...OPTIONS, maxEntries: 50 });
  for (let i = 0; i < 500; i++) {
    throttle.recordFailure(`client-${i}`, 0);
  }
  expect(throttle.size()).toBeLessThanOrEqual(50);
});

test("clientIdFromHeaders prefers platform headers and falls back", () => {
  expect(
    clientIdFromHeaders(new Headers({ "Fly-Client-IP": "1.1.1.1", "X-Real-IP": "2.2.2.2" })),
  ).toEqual("1.1.1.1");
  expect(
    clientIdFromHeaders(new Headers({ "X-Forwarded-For": "3.3.3.3, 4.4.4.4" })),
  ).toEqual("3.3.3.3");
  expect(clientIdFromHeaders(new Headers())).toEqual("unknown");
});
