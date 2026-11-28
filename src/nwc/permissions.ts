/**
 * NWC scope policy (FR-10).
 *
 * A recipient's connection must not be able to move funds or read their
 * financial history. Everything permitted here is receive-side or informational.
 *
 * The original list was `make_invoice` / `lookup_invoice` only, taken literally
 * from FR-10. In practice that rejected the standard receive-only presets real
 * wallets issue — Alby's "invoice-only" connection also grants the hold-invoice
 * methods and `get_budget` — so no ordinary recipient could be registered. A
 * rule that rejects everyone gets switched off, which is worse than a rule
 * drawn at the real boundary: **can this connection spend, or see the wallet's
 * balance and history?**
 *
 * Pure module — no SDK import — so the policy can be unit tested without a
 * relay. The networked half lives in verifyConnection.ts.
 */

export const ALLOWED_METHODS = [
  /** Used to perform this very check. */
  "get_info",
  /** The core of the service: mint an invoice for a payer. */
  "make_invoice",
  /** Read back an invoice this app created, to report settlement. */
  "lookup_invoice",
  /** Hold invoices are receive-side: they lock the payer's funds until the
   * recipient settles, and cancelling refunds the payer. No outbound payment. */
  "make_hold_invoice",
  "settle_hold_invoice",
  "cancel_hold_invoice",
  /** Reads the connection's own spending budget. Discloses a limit, not a
   * balance, and cannot move anything. */
  "get_budget",
] as const;

/**
 * Never permitted, and the reason the check exists. Listed explicitly so the
 * boundary is legible: these either spend the recipient's funds or expose their
 * balance and payment history.
 */
export const DENIED_EXAMPLES = [
  "pay_invoice",
  "pay_keysend",
  "multi_pay_invoice",
  "multi_pay_keysend",
  "get_balance",
  "list_transactions",
  "sign_message",
] as const;

const ALLOWED = new Set<string>(ALLOWED_METHODS);

export type PermissionCheck =
  | { ok: true; methods: string[] }
  | { ok: false; reason: string; disallowed?: string[] };

export function checkPermittedMethods(methods: unknown): PermissionCheck {
  if (!Array.isArray(methods) || methods.length === 0) {
    return {
      ok: false,
      reason:
        "the wallet did not report which methods this connection is permitted to use",
    };
  }

  const normalized = methods
    .filter((method): method is string => typeof method === "string")
    .map((method) => method.trim().toLowerCase())
    .filter((method) => method.length > 0);

  if (normalized.length === 0) {
    return {
      ok: false,
      reason:
        "the wallet did not report which methods this connection is permitted to use",
    };
  }

  const disallowed = [...new Set(normalized.filter((method) => !ALLOWED.has(method)))]
    .sort();

  if (disallowed.length > 0) {
    return {
      ok: false,
      reason:
        `connection grants scopes that can spend or read the wallet's history: ${
          disallowed.join(", ")
        }. Issue a receive-only connection instead.`,
      disallowed,
    };
  }

  if (!normalized.includes("make_invoice")) {
    return {
      ok: false,
      reason: "connection does not grant make_invoice, so it cannot receive payments",
    };
  }

  return { ok: true, methods: [...new Set(normalized)].sort() };
}
