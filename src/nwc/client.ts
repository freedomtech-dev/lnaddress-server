/**
 * The one place an NWC client is constructed, from a decrypted connection.
 * The connection never round-trips through a URI string, so it never exists
 * in a form that could end up in a log line by accident.
 */

import { NWCClient } from "@getalby/sdk/nwc";
import type { NwcConnection } from "../crypto/blob.js";

export type { Nip47Transaction } from "@getalby/sdk/nwc";

export function openClient(connection: NwcConnection): NWCClient {
  return new NWCClient({
    walletPubkey: connection.walletPubkey,
    secret: connection.secret,
    relayUrls: connection.relays,
  });
}

/** Closing a dead relay connection must never fail a request. */
export function closeQuietly(client: NWCClient | undefined): void {
  try {
    client?.close();
  } catch {
    // best effort
  }
}
