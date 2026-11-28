/**
 * Live intake check for FR-10.
 *
 * Asks the recipient's wallet, over their own relay, which methods this
 * connection is permitted to call, and applies the read-only policy from
 * permissions.ts.
 *
 * Fails closed: if the wallet cannot be reached, or answers too slowly, or does
 * not report its methods, registration is refused. No secret ever appears in a
 * returned message (FR-4) — errors from the SDK are redacted.
 */

import type { NWCClient } from "@getalby/sdk/nwc";
import type { NwcConnection } from "../crypto/blob.js";
import { logger } from "../logger.js";
import { redactSecrets } from "../validation.js";
import { closeQuietly, openClient } from "./client.js";
import { checkPermittedMethods, type PermissionCheck } from "./permissions.js";

export const DEFAULT_VERIFY_TIMEOUT_MS = 15_000;

export async function verifyConnectionPermissions(
  connection: NwcConnection,
  options: { timeoutMs?: number } = {},
): Promise<PermissionCheck> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;

  let client: NWCClient | undefined;
  try {
    client = openClient(connection);
  } catch (error) {
    logger.debug("nwc client construction failed", {
      error: redactSecrets("" + error),
    });
    return { ok: false, reason: "could not open the connection" };
  }

  try {
    const info = await withTimeout(client.getInfo(), timeoutMs);
    return checkPermittedMethods((info as { methods?: unknown })?.methods);
  } catch (error) {
    const reason = redactSecrets("" + error);
    logger.info("nwc permission check failed", { error: reason });

    // Some wallets (LNbits, for one) refuse get_info unless the connection
    // explicitly grants it, so the check cannot enumerate the scopes at all.
    // That reads as a permissions error, not a connectivity one — say so,
    // because the fix is on the wallet's side and not obvious.
    if (/not allowed|unauthorized|permission|forbidden/i.test(reason)) {
      return {
        ok: false,
        reason:
          "the wallet refused the get_info request, so this connection's permissions cannot be checked. " +
          "Grant get_info on the connection (alongside make_invoice and lookup_invoice) and try again. " +
          `Wallet said: ${reason}`,
      };
    }

    return {
      ok: false,
      reason:
        `could not verify the connection's permissions within ${
          Math.round(timeoutMs / 1000)
        }s (${reason})`,
    };
  } finally {
    closeQuietly(client);
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }) as Promise<T>;
}
