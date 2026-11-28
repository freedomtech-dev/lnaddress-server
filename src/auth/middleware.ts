/**
 * Deny-by-default authentication (FR-5, NFR-9).
 *
 * Every request is rejected unless it either carries a valid operator session
 * or targets one of the small, explicitly enumerated public paths. There is no
 * unauthenticated fallback: if the session cannot be verified, the request does
 * not reach a route handler.
 */

import { getCookie } from "hono/cookie";
import type { MiddlewareHandler } from "hono/types";
import { getPath } from "hono/utils/url";
import { SESSION_COOKIE, verifySession, type VerifiedSession } from "./session.js";

export const LOGIN_PATH = "/admin/login";

/**
 * The complete public surface.
 *
 * - the payer callback (FR-7) and its LUD-21 verify URL, which the callback's
 *   own response hands to the payer's wallet — both must work with no login;
 * - the login form itself, which is the authentication mechanism, plus the
 *   stylesheet it loads (a static asset carrying no data);
 * - health check and two static niceties that expose no data.
 */
const PUBLIC_PATTERNS: RegExp[] = [
  /^\/lnurlp\/[^/]+\/[^/]+\/callback$/,
  /^\/lnurlp\/[^/]+\/[^/]+\/verify\/[^/]+$/,
  /^\/ping$/,
  /^\/favicon\.ico$/,
  /^\/robots\.txt$/,
  /^\/admin\/login$/,
  /^\/admin\/admin\.css$/,
];

export function isPublicPath(path: string): boolean {
  return PUBLIC_PATTERNS.some((pattern) => pattern.test(path));
}

export type AuthVariables = {
  session: VerifiedSession;
};

export function createAuthMiddleware(
  getSessionKey: () => CryptoKey,
): MiddlewareHandler {
  return async function authMiddleware(c, next) {
    const path = getPath(c.req.raw);

    const session = await verifySession(
      getSessionKey(),
      getCookie(c, SESSION_COOKIE),
    );

    if (session) {
      c.set("session", session);
      return await next();
    }

    if (isPublicPath(path)) {
      return await next();
    }

    // Browsers get sent to the login form; API clients get a plain 401.
    if (c.req.method === "GET" && c.req.header("Accept")?.includes("text/html")) {
      return c.redirect(LOGIN_PATH, 302);
    }
    return c.json({ status: "ERROR", reason: "authentication required" }, 401);
  };
}
