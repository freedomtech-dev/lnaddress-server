/**
 * Input validation and log/error redaction helpers.
 *
 * Everything in this module is a pure function with no environment or network
 * dependency so it can be unit tested in isolation (see validation.test.ts).
 */

import { nip19 } from "nostr-tools";

/**
 * Usernames end up as a path segment on the operator's static site
 * (`.well-known/lnurlp/<username>`), so the character set is deliberately
 * narrow: lowercase alphanumerics separated by `.`, `_` or `-`, never leading
 * or trailing. This makes path traversal and case-collision impossible.
 */
const USERNAME_REGEX = /^[a-z0-9](?:[a-z0-9._-]{0,30}[a-z0-9])?$/;

export const USERNAME_MAX_LENGTH = 32;

/** Names that would collide with a route or a file the operator's site needs. */
const RESERVED_USERNAMES = new Set([
  "admin",
  "login",
  "logout",
  "users",
  "lnurlp",
  "ping",
  "robots",
  "favicon",
  "index",
  "well-known",
]);

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export function normalizeUsername(input: string): string {
  return input.trim().toLowerCase();
}

export function validateUsername(input: string): ValidationResult<string> {
  const username = normalizeUsername(input);

  if (!username) {
    return { ok: false, error: "username must not be empty" };
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `username must be at most ${USERNAME_MAX_LENGTH} characters`,
    };
  }
  if (!USERNAME_REGEX.test(username)) {
    return {
      ok: false,
      error:
        "username may only contain a-z, 0-9, '.', '_' and '-', and must start and end with a letter or digit",
    };
  }
  if (RESERVED_USERNAMES.has(username)) {
    return { ok: false, error: "username is reserved" };
  }
  return { ok: true, value: username };
}

/** Generates a username when the operator does not supply one (FR-2). */
export function generateUsername(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let suffix = "";
  for (const byte of bytes) {
    suffix += alphabet[byte % alphabet.length];
  }
  return `sats${suffix}`;
}

const HEX_64 = /^[0-9a-f]{64}$/i;

export function isValid32ByteHex(input: string): boolean {
  return HEX_64.test(input);
}

/**
 * Accepts an npub or 64-character hex pubkey and returns hex. An empty input is
 * valid and yields "" — the pubkey is optional (FR-1).
 */
export function normalizeNostrPubkey(
  input: string | undefined | null,
): ValidationResult<string> {
  const raw = (input ?? "").trim();
  if (!raw) {
    return { ok: true, value: "" };
  }

  let hex = raw;
  if (raw.toLowerCase().startsWith("npub")) {
    try {
      const decoded = nip19.decode(raw);
      if (decoded.type !== "npub" || typeof decoded.data !== "string") {
        return { ok: false, error: "invalid nostr pubkey provided" };
      }
      hex = decoded.data;
    } catch {
      return { ok: false, error: "invalid nostr pubkey provided" };
    }
  }

  if (!isValid32ByteHex(hex)) {
    return { ok: false, error: "invalid nostr pubkey provided" };
  }
  return { ok: true, value: hex.toLowerCase() };
}

export type ParsedNwcUri = {
  walletPubkey: string;
  relays: string[];
  secret: string;
};

/**
 * Structural validation of a `nostr+walletconnect://` URI (FR-4).
 *
 * Intentionally independent of the Alby SDK so the admin page can reject
 * malformed input before anything touches the network or the database.
 */
export function parseNwcUri(input: string): ParsedNwcUri | null {
  const value = input.trim();
  const prefixes = ["nostr+walletconnect://", "nostr+walletconnect:"];
  const prefix = prefixes.find((p) => value.toLowerCase().startsWith(p));
  if (!prefix) {
    return null;
  }

  const rest = value.slice(prefix.length).replace(/^\/\//, "");
  const [walletPubkey, queryString] = splitOnce(rest, "?");
  if (!isValid32ByteHex(walletPubkey)) {
    return null;
  }
  if (!queryString) {
    return null;
  }

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(queryString);
  } catch {
    return null;
  }

  const secret = params.get("secret");
  if (!secret || !isValid32ByteHex(secret)) {
    return null;
  }

  const relays = params.getAll("relay").filter((relay) =>
    relay.startsWith("wss://") || relay.startsWith("ws://")
  );
  if (relays.length === 0) {
    return null;
  }

  return { walletPubkey: walletPubkey.toLowerCase(), relays, secret };
}

export function isNwcUri(input: string): boolean {
  return parseNwcUri(input) !== null;
}

function splitOnce(value: string, separator: string): [string, string] {
  const index = value.indexOf(separator);
  if (index === -1) {
    return [value, ""];
  }
  return [value.slice(0, index), value.slice(index + separator.length)];
}

const REDACTED = "[redacted]";

/**
 * Strips connection secrets (and anything shaped like one) out of a string
 * before it reaches a log line, an HTTP response or the admin page (FR-4,
 * NFR-6). Deliberately aggressive: a redacted pubkey is a cosmetic loss, a
 * leaked secret is not.
 */
export function redactSecrets(input: string): string {
  return input
    .replace(/nostr\+walletconnect:(\/\/)?\S*/gi, REDACTED)
    .replace(/(secret=)[^\s&"']+/gi, `$1${REDACTED}`)
    .replace(/\b[0-9a-f]{64}\b/gi, REDACTED);
}

/**
 * The domain addresses are issued at (`alice@<domain>`). Accepts a bare host or
 * a pasted URL; returns the lowercase host. Must be a public-looking DNS name,
 * since the admin page's address check fetches `https://<domain>/.well-known/…`.
 */
export function normalizeAddressDomain(input: string): ValidationResult<string> {
  const value = input.trim().toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!value) {
    return { ok: false, error: "address domain must not be empty" };
  }
  if (
    value.length > 253 ||
    !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/
      .test(value)
  ) {
    return { ok: false, error: "address domain must be a domain name like example.com" };
  }
  return { ok: true, value };
}
