import { expect, test } from "vitest";
import { deriveKeys, generateSecret } from "../crypto/keys.js";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createCsrfToken,
  createSession,
  verifyCsrfToken,
  verifySession,
} from "./session.js";

const keyA = (await deriveKeys(generateSecret())).sessionKey;
const keyB = (await deriveKeys(generateSecret())).sessionKey;

test("a freshly issued session verifies", async () => {
  const now = 1_700_000_000_000;
  const session = await createSession(keyA, { now, ttlMs: 60_000 });
  const verified = await verifySession(keyA, session.token, now + 1_000);
  expect(verified?.jti).toEqual(session.jti);
  expect(verified?.exp).toEqual(now + 60_000);
});

test("sessions expire", async () => {
  const now = 1_700_000_000_000;
  const session = await createSession(keyA, { now, ttlMs: 60_000 });
  expect(await verifySession(keyA, session.token, now + 59_999)).not.toBeNull();
  expect(await verifySession(keyA, session.token, now + 60_000)).toBeNull();
  expect(await verifySession(keyA, session.token, now + 60_001)).toBeNull();
});

test("a session signed with another key is rejected", async () => {
  // Rotating SECRET must invalidate outstanding sessions.
  const session = await createSession(keyA);
  expect(await verifySession(keyB, session.token)).toBeNull();
});

test("tampered tokens are rejected", async () => {
  const now = 1_700_000_000_000;
  const session = await createSession(keyA, { now, ttlMs: 60_000 });
  const [payload, signature] = session.token.split(".");

  // Forged payload claiming a far-future expiry, keeping the old signature.
  const forgedPayload = btoa(
    JSON.stringify({ jti: "forged", iat: now, exp: now + 10_000_000 }),
  ).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  const cases = [
    "",
    "not-a-token",
    payload,
    `${payload}.`,
    `.${signature}`,
    `${payload}.${signature}x`,
    `${forgedPayload}.${signature}`,
    `${payload}.${signature}.${signature}`,
    session.token.toUpperCase(),
  ];

  for (const token of cases) {
    expect(await verifySession(keyA, token, now + 1_000), JSON.stringify(token))
      .toBeNull();
  }
  expect(await verifySession(keyA, undefined, now)).toBeNull();
  expect(await verifySession(keyA, null, now)).toBeNull();
});

test("an unsigned 'alg:none' style token is rejected", async () => {
  const payload = btoa(JSON.stringify({ jti: "x", iat: 0, exp: 9_999_999_999_999 }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect(await verifySession(keyA, `${payload}.`)).toBeNull();
  expect(await verifySession(keyA, `${payload}.${payload}`)).toBeNull();
});

test("session ids are unique", async () => {
  const ids = new Set<string>();
  for (let i = 0; i < 25; i++) {
    ids.add((await createSession(keyA)).jti);
  }
  expect(ids.size).toBe(25);
});

test("CSRF tokens are bound to one session and one key", async () => {
  const token = await createCsrfToken(keyA, "session-1");
  expect(await verifyCsrfToken(keyA, "session-1", token)).toBe(true);
  expect(await verifyCsrfToken(keyA, "session-2", token)).toBe(false);
  expect(await verifyCsrfToken(keyB, "session-1", token)).toBe(false);
  expect(await verifyCsrfToken(keyA, "session-1", token + "x")).toBe(false);
  expect(await verifyCsrfToken(keyA, "session-1", "")).toBe(false);
  expect(await verifyCsrfToken(keyA, "session-1", undefined)).toBe(false);
});

test("session cookies carry the hardening attributes", () => {
  const cookie = buildSessionCookie("token-value", {
    secure: true,
    maxAgeSeconds: 3600,
  });
  expect(cookie).toContain("admin_session=token-value");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("Path=/");
  expect(cookie).toContain("Max-Age=3600");

  // Local http development must not set Secure, or the cookie is dropped.
  expect(buildSessionCookie("t", { secure: false, maxAgeSeconds: 10 }))
    .not.toContain("Secure");

  expect(buildClearSessionCookie({ secure: true })).toContain("Max-Age=0");
});
