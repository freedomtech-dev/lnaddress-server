/**
 * The whole service as one Web-standard fetch handler.
 *
 * No filesystem, no database, no runtime-specific APIs: the same `createApp`
 * runs under Node, Bun, Deno or a Workers-style platform. Each runtime gets a
 * few lines in src/entry/ that read its env, call `loadConfig`, and serve
 * `app.fetch`.
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { type AdminDeps, createAdminApp } from "./admin/app.js";
import { type AuthVariables, createAuthMiddleware } from "./auth/middleware.js";
import type { Config } from "./config.js";
import { base64UrlDecode } from "./crypto/bytes.js";
import { FAVICON_BASE64 } from "./favicon.js";
import { createLnurlApp, type WalletOps } from "./lnurlp.js";
import { loggerMiddleware, setLogLevel } from "./logger.js";
import { createUsersApp } from "./users.js";

export type AppDeps = AdminDeps & { wallet?: WalletOps };

const FAVICON = base64UrlDecode(FAVICON_BASE64);

export function createApp(config: Config, deps: AppDeps = {}) {
  setLogLevel(config.logLevel);

  const hono = new Hono<{ Variables: AuthVariables }>();

  hono.use(loggerMiddleware());
  hono.use(secureHeaders());

  // The payer flow is the only cross-origin surface (FR-7). The admin routes are
  // cookie-authenticated and deliberately same-origin only.
  hono.use("/lnurlp/*", cors());

  // Deny by default: nothing below runs for an unauthenticated request unless the
  // path is on the small public list in auth/middleware.ts (FR-5, NFR-9).
  hono.use(createAuthMiddleware(() => config.keys.sessionKey));

  hono.route("/lnurlp", createLnurlApp(config, deps.wallet));
  hono.route("/users", createUsersApp(config, deps.verifyPermissions));
  hono.route("/admin", createAdminApp(config, deps));

  hono.get("/", (c) => c.redirect("/admin", 302));
  hono.get("/ping", (c) => c.body("OK"));
  hono.get(
    "/favicon.ico",
    (c) =>
      c.body(FAVICON, 200, {
        "Content-Type": "image/x-icon",
        "Cache-Control": "public, max-age=86400",
      }),
  );
  hono.get("/robots.txt", (c) => c.body("User-agent: *\nDisallow: /", 200));

  return hono;
}
