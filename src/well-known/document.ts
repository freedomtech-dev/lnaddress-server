/**
 * Builders for the static files the operator publishes to GitHub Pages.
 *
 * This is the single source of truth for the LNURL-pay document (FR-6/NFR-7):
 * the admin page calls it in-process instead of the backend re-serving a
 * dynamic `.well-known` route.
 *
 * Pure functions — the callers supply the two domains, which is what keeps
 * FR-7 (callback → this backend) and FR-8 (identifier → the address domain)
 * from being accidentally collapsed back into one value.
 *
 * The callback carries the recipient's sealed NWC connection (crypto/blob.ts)
 * as a path segment. That is what lets the backend run with no database: the
 * file is the registration.
 */

export type LnurlpDocumentOptions = {
  username: string;
  /** The backend's own reachable origin — used to build `callback` (FR-7). */
  baseUrl: string;
  /** The operator's public address domain — used for the identifier (FR-8). */
  addressDomain: string;
  /** The sealed NWC connection, from crypto/blob.ts `sealConnection`. */
  blob: string;
};

export type LnurlpDocument = {
  tag: "payRequest";
  commentAllowed: number;
  callback: string;
  minSendable: number;
  maxSendable: number;
  metadata: string;
  payerData: Record<string, { mandatory: boolean }>;
};

export function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function buildLnurlpMetadata(
  username: string,
  addressDomain: string,
): string {
  return JSON.stringify([
    ["text/identifier", `${username}@${stripTrailingSlash(addressDomain)}`],
    ["text/plain", `Sats for ${username}`],
  ]);
}

export function buildLnurlpDocument(
  options: LnurlpDocumentOptions,
): LnurlpDocument {
  const { username, blob } = options;
  const baseUrl = stripTrailingSlash(options.baseUrl);

  return {
    tag: "payRequest",
    commentAllowed: 255,
    callback: lnurlpCallbackUrl(baseUrl, username, blob),
    minSendable: 1000,
    maxSendable: 10000000000,
    metadata: buildLnurlpMetadata(username, options.addressDomain),
    payerData: {
      name: { mandatory: false },
      email: { mandatory: false },
      pubkey: { mandatory: false },
    },
  };
}

export function lnurlpCallbackUrl(baseUrl: string, username: string, blob: string): string {
  return `${stripTrailingSlash(baseUrl)}/lnurlp/${username}/${blob}/callback`;
}

/**
 * Pulls `{username, blob}` back out of a published callback, if it points at
 * this backend. Used by the admin page's address check.
 */
export function parseLnurlpCallbackUrl(
  baseUrl: string,
  callback: unknown,
): { username: string; blob: string } | null {
  if (typeof callback !== "string") {
    return null;
  }
  const prefix = `${stripTrailingSlash(baseUrl)}/lnurlp/`;
  if (!callback.startsWith(prefix)) {
    return null;
  }
  const match = /^([^/]+)\/([^/]+)\/callback$/.exec(callback.slice(prefix.length));
  return match ? { username: match[1], blob: match[2] } : null;
}

/** Where the operator saves the document on their static site (FR-3.3). */
export function lnurlpFilePath(username: string): string {
  return `.well-known/lnurlp/${username}`;
}

/**
 * NIP-05 name map for the operator's static site. There is no recipient list
 * on the server, so the admin page emits entries to merge into the operator's
 * existing `.well-known/nostr.json`.
 */
export function buildNostrJson(
  entries: { username: string; nostrPubkey?: string | null }[],
): { names: Record<string, string> } {
  const names: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.nostrPubkey) {
      names[entry.username] = entry.nostrPubkey;
    }
  }
  return { names };
}
