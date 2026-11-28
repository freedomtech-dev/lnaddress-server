/**
 * Sealed NWC connections ("blobs").
 *
 * There is no database: a recipient's NWC connection is encrypted and carried
 * inside the callback URL of the `.well-known/lnurlp/<username>` file the
 * operator publishes. Every callback brings its own connection with it, and
 * the server decrypts it per request.
 *
 * Wire format, base64url so it is a single URL path segment:
 *
 *     version (1) | keyId (4) | IV (12) | AES-256-GCM ciphertext + tag (16)
 *
 * Plaintext is a compact binary packing rather than the URI itself, which keeps
 * a typical blob around 160 characters:
 *
 *     walletPubkey (32) | clientSecret (32) | relay URLs, "\n"-joined (UTF-8)
 *
 * The username is authenticated as associated data, so a blob only opens under
 * the username in its own URL. Copying one recipient's blob into another
 * recipient's file fails, rather than routing that payer to the wrong wallet.
 *
 * What protects the recipient is described in the README's security section;
 * in short, the encryption is defence in depth on top of the connection's own
 * receive-only scope (see nwc/permissions.ts).
 */

import type { ParsedNwcUri } from "../validation.js";
import { parseNwcUri } from "../validation.js";
import {
  base64UrlDecode,
  base64UrlEncode,
  bytesToHex,
  hexToBytes,
  timingSafeEqual,
} from "./bytes.js";
import type { Keys } from "./keys.js";

export const BLOB_VERSION = 0x02;
const KEY_ID_LENGTH = 4;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = 1 + KEY_ID_LENGTH + IV_LENGTH;
/** Generous upper bound; refuses to even try decoding something absurd. */
export const MAX_BLOB_LENGTH = 2_000;

/** The parts of an NWC connection the server needs to reach the wallet. */
export type NwcConnection = ParsedNwcUri;

export type OpenResult =
  | { ok: true; connection: NwcConnection }
  | { ok: false; reason: "malformed" | "wrong-key" | "invalid" };

function aad(username: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`lite/v2|${username}`);
}

function pack(connection: NwcConnection): Uint8Array<ArrayBuffer> {
  const relays = new TextEncoder().encode(connection.relays.join("\n"));
  const out = new Uint8Array(64 + relays.length);
  out.set(hexToBytes(connection.walletPubkey), 0);
  out.set(hexToBytes(connection.secret), 32);
  out.set(relays, 64);
  return out;
}

function unpack(bytes: Uint8Array): NwcConnection | null {
  if (bytes.length <= 64) {
    return null;
  }
  const relays = new TextDecoder()
    .decode(bytes.subarray(64))
    .split("\n")
    .filter((relay) => relay.startsWith("wss://") || relay.startsWith("ws://"));
  if (relays.length === 0) {
    return null;
  }
  return {
    walletPubkey: bytesToHex(bytes.subarray(0, 32)),
    secret: bytesToHex(bytes.subarray(32, 64)),
    relays,
  };
}

/** Encrypts an NWC URI for one username. Throws if the URI is malformed. */
export async function sealConnection(
  keys: Keys,
  nwcUri: string,
  username: string,
): Promise<string> {
  const connection = parseNwcUri(nwcUri);
  if (!connection) {
    throw new Error("not a valid nostr+walletconnect URI");
  }

  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(username) },
      keys.blobKey,
      pack(connection),
    ),
  );

  const out = new Uint8Array(HEADER_LENGTH + ciphertext.length);
  out[0] = BLOB_VERSION;
  out.set(keys.keyId, 1);
  out.set(iv, 1 + KEY_ID_LENGTH);
  out.set(ciphertext, HEADER_LENGTH);
  return base64UrlEncode(out);
}

/**
 * Decrypts a blob for the given username. Never throws; never says more than
 * which of three things went wrong, and never echoes the input.
 */
export async function openConnection(
  keys: Keys,
  blob: string,
  username: string,
): Promise<OpenResult> {
  if (!blob || blob.length > MAX_BLOB_LENGTH) {
    return { ok: false, reason: "malformed" };
  }

  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(blob);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (bytes.length < HEADER_LENGTH + TAG_LENGTH + 1 || bytes[0] !== BLOB_VERSION) {
    return { ok: false, reason: "malformed" };
  }
  if (!timingSafeEqual(bytes.subarray(1, 1 + KEY_ID_LENGTH), keys.keyId)) {
    return { ok: false, reason: "wrong-key" };
  }

  let plaintext: Uint8Array;
  try {
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.slice(1 + KEY_ID_LENGTH, HEADER_LENGTH),
          additionalData: aad(username),
        },
        keys.blobKey,
        bytes.slice(HEADER_LENGTH),
      ),
    );
  } catch {
    // Tampered, truncated, or bound to a different username.
    return { ok: false, reason: "invalid" };
  }

  const connection = unpack(plaintext);
  return connection ? { ok: true, connection } : { ok: false, reason: "invalid" };
}
