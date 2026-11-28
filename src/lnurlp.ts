/**
 * The public payer surface: the LNURL-pay callback and its LUD-21 verify URL.
 *
 * Stateless. Each request carries the recipient's sealed NWC connection in its
 * path; it is opened, used for one wallet round trip, and discarded. Nothing is
 * written anywhere, so there is nothing to lose, back up or keep online besides
 * this process.
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { type Config, publicOrigin } from "./config.js";
import { type NwcConnection, openConnection } from "./crypto/blob.js";
import { logger } from "./logger.js";
import { closeQuietly, type Nip47Transaction, openClient } from "./nwc/client.js";
import { TokenBucket } from "./rateLimit.js";
import { redactSecrets, validateUsername } from "./validation.js";

/** Advertised as commentAllowed in the published document; enforced here. */
export const MAX_COMMENT_LENGTH = 255;
export const MAX_PAYERDATA_LENGTH = 1_000;
/** Mirrors minSendable/maxSendable in the published document, in millisats. */
export const MIN_SENDABLE_MSAT = 1_000;
export const MAX_SENDABLE_MSAT = 10_000_000_000;

/** How long a verify answer is reused before the wallet is asked again. */
const VERIFY_PENDING_TTL_MS = 2_000;
/** A settled invoice stays settled; answer repeat polls from memory. */
const VERIFY_SETTLED_TTL_MS = 10 * 60_000;
const VERIFY_CACHE_MAX = 5_000;

/** LUD-06 errors are a 200 with a status body; wallets rely on that shape. */
function lnurlError(reason: string) {
  return { status: "ERROR" as const, reason };
}

type VerifyAnswer = { settled: boolean; preimage: string | null; pr: string };

/** Test seam: the wallet round trips, replaceable without a relay. */
export type WalletOps = {
  makeInvoice(
    connection: NwcConnection,
    request: { amount: number; description: string; metadata: Record<string, unknown> },
  ): Promise<Nip47Transaction>;
  lookupInvoice(connection: NwcConnection, paymentHash: string): Promise<Nip47Transaction>;
};

export const nwcWalletOps: WalletOps = {
  async makeInvoice(connection, request) {
    const client = openClient(connection);
    try {
      return await client.makeInvoice(request);
    } finally {
      closeQuietly(client);
    }
  },
  async lookupInvoice(connection, paymentHash) {
    const client = openClient(connection);
    try {
      return await client.lookupInvoice({ payment_hash: paymentHash });
    } finally {
      closeQuietly(client);
    }
  },
};

export function createLnurlApp(config: Config, wallet: WalletOps = nwcWalletOps) {
  const hono = new Hono();
  const invoiceLimiter = new TokenBucket({ capacity: 20, refillPerMinute: 10 });
  const verifyCache = new Map<string, { at: number; answer: VerifyAnswer }>();

  /** Validates the username and opens the blob, or produces the error reply. */
  async function open(c: Context) {
    const rawUsername = c.req.param("username") ?? "";
    const validated = validateUsername(rawUsername);
    if (!validated.ok || validated.value !== rawUsername) {
      return { error: c.json(lnurlError("Unknown address"), 404) } as const;
    }
    const username = validated.value;
    const opened = await openConnection(config.keys, c.req.param("blob") ?? "", username);
    if (!opened.ok) {
      logger.info("could not open sealed connection", { username, reason: opened.reason });
      const reason = opened.reason === "wrong-key"
        ? "This address was issued by a different server key. Ask the operator to republish it."
        : "Unknown address";
      return { error: c.json(lnurlError(reason), 404) } as const;
    }
    return { username, connection: opened.connection } as const;
  }

  hono.get("/:username/:blob/callback", async (c) => {
    const opened = await open(c);
    if ("error" in opened) {
      return opened.error;
    }
    const { username, connection } = opened;

    try {
      const amountParam = c.req.query("amount");
      const comment = c.req.query("comment") || "";
      const payerDataRaw = c.req.query("payerdata") || "";

      if (!amountParam) {
        return c.json(lnurlError("No amount provided"));
      }
      const amount = Number(amountParam);
      if (
        !Number.isFinite(amount) || amount < MIN_SENDABLE_MSAT ||
        amount > MAX_SENDABLE_MSAT
      ) {
        return c.json(lnurlError("Amount out of range"));
      }
      if (comment.length > MAX_COMMENT_LENGTH) {
        return c.json(
          lnurlError(`Comment must be at most ${MAX_COMMENT_LENGTH} characters`),
        );
      }
      if (payerDataRaw.length > MAX_PAYERDATA_LENGTH) {
        return c.json(lnurlError("Payer data too large"));
      }

      let payerData: unknown = undefined;
      if (payerDataRaw) {
        try {
          payerData = JSON.parse(payerDataRaw);
        } catch {
          return c.json(lnurlError("Invalid payer data"));
        }
      }

      // Bound how fast an unauthenticated caller can drive the recipient's
      // wallet. Checked after validation so that malformed requests do not
      // consume a recipient's budget.
      const decision = invoiceLimiter.take(username);
      if (!decision.allowed) {
        const seconds = Math.ceil(decision.retryAfterMs / 1000);
        logger.info("callback rate limited", { username, retry_after_s: seconds });
        return c.json(lnurlError("Too many requests, please retry shortly"), 429, {
          "Retry-After": String(seconds),
        });
      }

      const msat = Math.floor(amount / 1000) * 1000;
      let transaction: Nip47Transaction;
      try {
        transaction = await wallet.makeInvoice(connection, {
          amount: msat,
          description: comment,
          metadata: {
            comment: comment || undefined,
            payer_data: payerData || undefined,
          },
        });
      } catch (error) {
        // Some wallets (Bark, for one) refuse an invoice that carries the
        // payer's comment. Getting paid matters more than the memo, so retry
        // once without it. Nothing to strip means nothing to retry.
        if (!comment && !payerData) throw error;
        logger.info("wallet refused invoice with comment; retrying without", {
          username,
          error: redactSecrets("" + error),
        });
        transaction = await wallet.makeInvoice(connection, {
          amount: msat,
          description: "",
          metadata: {},
        });
      }

      return c.json({
        verify: `${publicOrigin(config, c.req.raw)}/lnurlp/${username}/${
          c.req.param("blob")
        }/verify/${transaction.payment_hash}`,
        routes: [],
        pr: transaction.invoice,
      });
    } catch (error) {
      // Never echo the raw error: it has carried relay URLs.
      logger.error("callback failed", { username, error: redactSecrets("" + error) });
      return c.json(lnurlError("Could not create an invoice, please try again"));
    }
  });

  /**
   * LUD-21. With no database, the wallet is the record: ask it directly.
   * Answers are briefly cached because wallets poll every couple of seconds
   * while a checkout is open, and each lookup is a relay round trip.
   */
  hono.get("/:username/:blob/verify/:payment_hash", async (c) => {
    const paymentHash = (c.req.param("payment_hash") ?? "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
      return c.json(lnurlError("Not found"), 404);
    }

    const opened = await open(c);
    if ("error" in opened) {
      return opened.error;
    }
    const cacheKey = `${opened.username}|${paymentHash}`;

    const cached = verifyCache.get(cacheKey);
    const ttl = cached?.answer.settled ? VERIFY_SETTLED_TTL_MS : VERIFY_PENDING_TTL_MS;
    if (cached && Date.now() - cached.at < ttl) {
      return c.json(cached.answer);
    }

    try {
      const transaction = await wallet.lookupInvoice(opened.connection, paymentHash);
      const settled = transaction.state === "settled" || !!transaction.settled_at;
      const answer: VerifyAnswer = {
        settled,
        preimage: settled ? transaction.preimage || null : null,
        pr: transaction.invoice,
      };
      remember(cacheKey, answer);
      return c.json(answer);
    } catch (error) {
      logger.info("verify lookup failed", {
        username: opened.username,
        error: redactSecrets("" + error),
      });
      // A transient relay failure must not read as "unpaid forever": serve the
      // last known answer if there is one, else a LUD-06 error the wallet can
      // retry.
      if (cached) {
        return c.json(cached.answer);
      }
      return c.json(lnurlError("Could not reach the recipient's wallet, please retry"));
    }
  });

  function remember(key: string, answer: VerifyAnswer) {
    if (verifyCache.size >= VERIFY_CACHE_MAX) {
      const cutoff = Date.now() - VERIFY_SETTLED_TTL_MS;
      for (const [k, v] of verifyCache) {
        if (v.at < cutoff) verifyCache.delete(k);
      }
      if (verifyCache.size >= VERIFY_CACHE_MAX) {
        const oldest = verifyCache.keys().next().value;
        if (oldest !== undefined) verifyCache.delete(oldest);
      }
    }
    verifyCache.delete(key);
    verifyCache.set(key, { at: Date.now(), answer });
  }

  return hono;
}
