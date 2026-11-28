import { Hono } from "hono";
import { isSameOrigin } from "./auth/origin.js";
import { type Config, publicOrigin } from "./config.js";
import { logger } from "./logger.js";
import { type RegistrationDeps, registerRecipient } from "./registration.js";
import { lnurlpFilePath } from "./well-known/document.js";

/**
 * `POST /users` (FR-1). Authenticated like every other non-callback route
 * (FR-5); shares its intake logic with the admin page via registerRecipient.
 *
 * Returns the document to publish — nothing is stored server-side.
 */
export function createUsersApp(
  config: Config,
  verifyPermissions?: RegistrationDeps["verifyPermissions"],
) {
  const hono = new Hono();

  hono.post("/", async (c) => {
    logger.debug("create user", {});

    // Defence in depth behind the SameSite=Strict session cookie: a browser
    // form cannot reach this endpoint cross-site, and neither can a request
    // that lies about its content type.
    if (!isSameOrigin(c.req.raw)) {
      return c.json({ status: "ERROR", reason: "cross-origin request rejected" }, 403);
    }
    if (!c.req.header("Content-Type")?.toLowerCase().includes("application/json")) {
      return c.json(
        { status: "ERROR", reason: "Content-Type must be application/json" },
        415,
      );
    }

    let body: {
      connectionSecret?: string;
      username?: string;
      nostrPubkey?: string;
      addressDomain?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ status: "ERROR", reason: "invalid JSON body" }, 400);
    }

    const result = await registerRecipient(
      { keys: config.keys, baseUrl: publicOrigin(config, c.req.raw), verifyPermissions },
      {
        connectionSecret: body?.connectionSecret ?? "",
        username: body?.username,
        nostrPubkey: body?.nostrPubkey,
        addressDomain: body?.addressDomain ?? "",
      },
    );

    if (!result.ok) {
      return c.json({ status: "ERROR", reason: result.reason }, result.status);
    }

    return c.json({
      lightningAddress: `${result.username}@${result.addressDomain}`,
      username: result.username,
      path: lnurlpFilePath(result.username),
      document: result.document,
      ...(result.nostrPubkey ? { nip05: { [result.username]: result.nostrPubkey } } : {}),
    });
  });

  return hono;
}
