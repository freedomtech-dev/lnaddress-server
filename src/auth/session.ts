/**
 * Operator sessions (FR-5).
 *
 * A session is a stateless HMAC-SHA256 token: `base64url(payload).base64url(sig)`.
 * The signing key is derived from SECRET (crypto/keys.ts), so rotating SECRET
 * invalidates every outstanding session for free.
 *
 * Pure module: no environment access, no network, no shared mutable state.
 */

import { base64UrlDecode, base64UrlEncode, timingSafeEqual } from "../crypto/bytes.js";

export const SESSION_COOKIE = "admin_session";
export const CSRF_FIELD = "csrf_token";
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

type SessionPayload = {
  /** Session id, also used to bind CSRF tokens to this session. */
  jti: string;
  /** Issued at, epoch ms. */
  iat: number;
  /** Expiry, epoch ms. */
  exp: number;
};

export type VerifiedSession = { jti: string; exp: number };

const encoder = new TextEncoder();

async function sign(key: CryptoKey, message: string): Promise<Uint8Array> {
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(signature);
}

export async function createSession(
  key: CryptoKey,
  options: { now?: number; ttlMs?: number } = {},
): Promise<{ token: string; expiresAt: number; jti: string }> {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS;
  const jti = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const payload: SessionPayload = { jti, iat: now, exp: now + ttlMs };

  const encodedPayload = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = base64UrlEncode(await sign(key, encodedPayload));

  return {
    token: `${encodedPayload}.${signature}`,
    expiresAt: payload.exp,
    jti,
  };
}

export async function verifySession(
  key: CryptoKey,
  token: string | undefined | null,
  now: number = Date.now(),
): Promise<VerifiedSession | null> {
  if (!token) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encodedPayload, signature] = parts;

  let expected: Uint8Array;
  try {
    expected = await sign(key, encodedPayload);
  } catch {
    return null;
  }

  let provided: Uint8Array;
  try {
    provided = base64UrlDecode(signature);
  } catch {
    return null;
  }

  if (!timingSafeEqual(expected, provided)) {
    return null;
  }

  let payload: SessionPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(encodedPayload)));
  } catch {
    return null;
  }

  if (
    typeof payload?.jti !== "string" || typeof payload?.exp !== "number" ||
    payload.exp <= now
  ) {
    return null;
  }

  return { jti: payload.jti, exp: payload.exp };
}

/**
 * CSRF token bound to the session id. Combined with SameSite=Strict cookies and
 * an origin check this makes cross-site POSTs to the admin routes unusable.
 */
export async function createCsrfToken(key: CryptoKey, jti: string): Promise<string> {
  return base64UrlEncode(await sign(key, `csrf|${jti}`));
}

export async function verifyCsrfToken(
  key: CryptoKey,
  jti: string,
  token: string | undefined | null,
): Promise<boolean> {
  if (!token) {
    return false;
  }
  const expected = await createCsrfToken(key, jti);
  return timingSafeEqual(encoder.encode(expected), encoder.encode(token));
}

export function buildSessionCookie(
  token: string,
  options: { secure: boolean; maxAgeSeconds: number },
): string {
  const attributes = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${options.maxAgeSeconds}`,
  ];
  if (options.secure) {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}

export function buildClearSessionCookie(options: { secure: boolean }): string {
  return buildSessionCookie("", { secure: options.secure, maxAgeSeconds: 0 });
}
