/**
 * Every key this service uses is derived from one root value, `SECRET`.
 *
 * HKDF-SHA256 with a distinct `info` label per purpose means no key is ever
 * used for two jobs: the key that encrypts NWC connections cannot sign a
 * session, and neither reveals `SECRET` or each other.
 *
 * WebCrypto only — no runtime-specific APIs.
 */

import { base64UrlDecode, base64UrlEncode, timingSafeEqual } from "./bytes.js";

/** Minimum entropy accepted for `SECRET`. `npm run secret` produces exactly this. */
export const SECRET_MIN_BYTES = 32;

const HKDF_SALT = new TextEncoder().encode("lite/v2/hkdf-salt");

const LABELS = {
  blob: "lite/v2/blob",
  session: "lite/v2/session",
  login: "lite/v2/login",
  keyId: "lite/v2/keyid",
} as const;

export type Keys = {
  /** AES-256-GCM, seals and opens NWC connection blobs. */
  blobKey: CryptoKey;
  /** HMAC-SHA256, signs admin session cookies and CSRF tokens. */
  sessionKey: CryptoKey;
  /**
   * Non-secret 4-byte fingerprint of `SECRET`, written into every blob so a
   * server running under a different `SECRET` can say so, instead of failing
   * with a generic decryption error.
   */
  keyId: Uint8Array<ArrayBuffer>;
  /** Constant-time check of an operator-entered value against `SECRET`. */
  checkLoginSecret(candidate: string): Promise<boolean>;
};

export class SecretError extends Error {}

/** Generates a fresh `SECRET`: 32 random bytes, base64url. */
export function generateSecret(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(SECRET_MIN_BYTES)));
}

function parseSecret(secret: string | undefined): Uint8Array<ArrayBuffer> {
  const value = secret?.trim();
  if (!value) {
    throw new SecretError(
      "SECRET is not set. Generate one with `npm run secret` and set it in the environment.",
    );
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64UrlDecode(value);
  } catch {
    throw new SecretError(
      "SECRET is not valid base64. Generate one with `npm run secret`.",
    );
  }
  if (bytes.length < SECRET_MIN_BYTES) {
    throw new SecretError(
      `SECRET must decode to at least ${SECRET_MIN_BYTES} bytes. Generate one with \`npm run secret\`.`,
    );
  }
  return bytes;
}

export async function deriveKeys(secret: string | undefined): Promise<Keys> {
  const raw = parseSecret(secret);
  const root = await crypto.subtle.importKey("raw", raw, "HKDF", false, [
    "deriveBits",
  ]);

  const derive = async (label: string, bits = 256) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: HKDF_SALT,
          info: new TextEncoder().encode(label),
        },
        root,
        bits,
      ),
    );

  const blobKey = await crypto.subtle.importKey(
    "raw",
    await derive(LABELS.blob),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );

  const sessionKey = await crypto.subtle.importKey(
    "raw",
    await derive(LABELS.session),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const loginKey = await crypto.subtle.importKey(
    "raw",
    await derive(LABELS.login),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const keyId = await derive(LABELS.keyId, 32);

  // MAC both sides under a derived key, then compare the MACs: the comparison
  // runs over fixed-length values, so it leaks neither the secret's length nor
  // how many leading characters matched.
  const mac = async (value: Uint8Array<ArrayBuffer>) =>
    new Uint8Array(await crypto.subtle.sign("HMAC", loginKey, value));
  const expected = await mac(raw);

  return {
    blobKey,
    sessionKey,
    keyId,
    async checkLoginSecret(candidate: string): Promise<boolean> {
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = base64UrlDecode(candidate.trim());
      } catch {
        return false;
      }
      return timingSafeEqual(await mac(bytes), expected);
    },
  };
}
