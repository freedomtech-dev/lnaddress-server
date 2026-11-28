/**
 * Recipient intake, shared by the admin page (FR-3) and `POST /users` (FR-1).
 *
 * Nothing is stored. Registration validates the input, confirms with the
 * recipient's wallet that the connection is receive-only (FR-10), seals the
 * connection, and returns the `.well-known` document to publish. The published
 * file *is* the registration.
 */

import type { Keys } from "./crypto/keys.js";
import { sealConnection } from "./crypto/blob.js";
import { logger } from "./logger.js";
import { verifyConnectionPermissions } from "./nwc/verifyConnection.js";
import type { PermissionCheck } from "./nwc/permissions.js";
import type { NwcConnection } from "./crypto/blob.js";
import {
  generateUsername,
  normalizeAddressDomain,
  normalizeNostrPubkey,
  parseNwcUri,
  redactSecrets,
  validateUsername,
} from "./validation.js";
import { buildLnurlpDocument, type LnurlpDocument } from "./well-known/document.js";

export type RegistrationInput = {
  connectionSecret: string;
  username?: string;
  nostrPubkey?: string;
  addressDomain: string;
};

export type RegistrationSuccess = {
  ok: true;
  username: string;
  addressDomain: string;
  nostrPubkey: string;
  permittedMethods: string[];
  document: LnurlpDocument;
};

export type RegistrationFailure = {
  ok: false;
  status: 400 | 502 | 500;
  /** Safe for display and logging: never contains the connection secret. */
  reason: string;
};

export type RegistrationResult = RegistrationSuccess | RegistrationFailure;

export type RegistrationDeps = {
  keys: Keys;
  /** The backend origin to bake into the callback. */
  baseUrl: string;
  /** Test seam for the live wallet check. */
  verifyPermissions?: (connection: NwcConnection) => Promise<PermissionCheck>;
};

function fail(status: RegistrationFailure["status"], reason: string): RegistrationFailure {
  return { ok: false, status, reason: redactSecrets(reason) };
}

export async function registerRecipient(
  deps: RegistrationDeps,
  input: RegistrationInput,
): Promise<RegistrationResult> {
  const connectionSecret = (input.connectionSecret ?? "").trim();

  if (!connectionSecret) {
    return fail(400, "no connection secret provided");
  }
  const connection = parseNwcUri(connectionSecret);
  if (!connection) {
    // Note: no "://" here — redactSecrets would strip the scheme out of its own
    // error message and leave the operator with "must be a [redacted] URI".
    return fail(
      400,
      "connection secret must be a nostr+walletconnect URI with a relay and a secret",
    );
  }

  const domain = normalizeAddressDomain(input.addressDomain ?? "");
  if (!domain.ok) {
    return fail(400, domain.error);
  }

  let username: string;
  if (input.username !== undefined && input.username !== null && input.username.trim() !== "") {
    const validated = validateUsername(input.username);
    if (!validated.ok) {
      return fail(400, validated.error);
    }
    username = validated.value;
  } else {
    username = generateUsername();
  }

  const pubkey = normalizeNostrPubkey(input.nostrPubkey);
  if (!pubkey.ok) {
    return fail(400, pubkey.error);
  }

  // FR-10: fail closed — nothing is issued unless the wallet confirms the
  // connection cannot spend or read balance and history.
  const verify = deps.verifyPermissions ?? verifyConnectionPermissions;
  const permissions = await verify(connection);
  if (!permissions.ok) {
    logger.info("registration rejected by permission check", {
      username,
      reason: permissions.reason,
    });
    return fail(502, permissions.reason);
  }

  try {
    const blob = await sealConnection(deps.keys, connectionSecret, username);
    logger.info("issued address file", {
      username,
      permitted_methods: permissions.methods,
    });
    return {
      ok: true,
      username,
      addressDomain: domain.value,
      nostrPubkey: pubkey.value,
      permittedMethods: permissions.methods,
      document: buildLnurlpDocument({
        username,
        baseUrl: deps.baseUrl,
        addressDomain: domain.value,
        blob,
      }),
    };
  } catch (error) {
    logger.error("registration failed", { error: redactSecrets("" + error) });
    return fail(500, "registration failed");
  }
}
