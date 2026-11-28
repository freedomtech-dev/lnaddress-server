/**
 * Admin routes (FR-3, FR-5).
 *
 * Everything here except `/admin/login` and the two static assets sits behind
 * the global auth middleware. Write routes additionally require a
 * session-bound CSRF token and a same-origin request.
 *
 * There is no recipient list: the server stores nothing. The admin page issues
 * address files and checks published ones.
 */

import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import type { AuthVariables } from "../auth/middleware.js";
import { isSameOrigin } from "../auth/origin.js";
import {
  buildClearSessionCookie,
  createCsrfToken,
  createSession,
  CSRF_FIELD,
  SESSION_COOKIE,
  verifyCsrfToken,
} from "../auth/session.js";
import { clientIdFromHeaders, LoginThrottle } from "../auth/throttle.js";
import { type Config, cookieSecure, publicOrigin } from "../config.js";
import { openConnection } from "../crypto/blob.js";
import { logger } from "../logger.js";
import { verifyConnectionPermissions } from "../nwc/verifyConnection.js";
import { type RegistrationDeps, registerRecipient } from "../registration.js";
import {
  normalizeAddressDomain,
  redactSecrets,
  validateUsername,
} from "../validation.js";
import {
  buildNostrJson,
  lnurlpFilePath,
  parseLnurlpCallbackUrl,
} from "../well-known/document.js";
import { ADMIN_CSS, ADMIN_JS } from "./assets.js";
import {
  adminPage,
  type CheckStep,
  checkPage,
  faqPage,
  loginPage,
  outputPage,
} from "./pages.js";

/** No inline script or style, no framing, no cross-origin form posts. */
const CSP = {
  defaultSrc: ["'none'"],
  styleSrc: ["'self'"],
  scriptSrc: ["'self'"],
  formAction: ["'self'"],
  connectSrc: ["'self'"],
  imgSrc: ["'self'"],
  baseUri: ["'none'"],
  frameAncestors: ["'none'"],
};

export type AdminDeps = {
  verifyPermissions?: RegistrationDeps["verifyPermissions"];
  /** Test seam for the published-file check. */
  fetchFn?: typeof fetch;
};

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function createAdminApp(config: Config, deps: AdminDeps = {}) {
  const hono = new Hono<{ Variables: AuthVariables }>();
  const throttle = new LoginThrottle();
  const sessionKey = config.keys.sessionKey;
  const verifyPermissions = deps.verifyPermissions ?? verifyConnectionPermissions;
  const fetchFn = deps.fetchFn ?? fetch;

  hono.use(secureHeaders({ contentSecurityPolicy: CSP, xFrameOptions: "DENY" }));

  hono.get("/admin.css", (c) => c.body(ADMIN_CSS, 200, { "Content-Type": "text/css" }));
  hono.get(
    "/admin.js",
    (c) => c.body(ADMIN_JS, 200, { "Content-Type": "text/javascript" }),
  );

  hono.get("/login", (c) => {
    if (c.get("session")) {
      return c.redirect("/admin", 302);
    }
    return c.html(loginPage());
  });

  hono.post("/login", async (c) => {
    if (!isSameOrigin(c.req.raw)) {
      return c.html(loginPage("Request rejected: cross-origin submission."), 403);
    }

    const clientId = clientIdFromHeaders(c.req.raw.headers);
    const decision = throttle.check(clientId);
    if (!decision.allowed) {
      const seconds = Math.ceil(decision.retryAfterMs / 1000);
      logger.info("login throttled", { retry_after_s: seconds });
      return c.html(
        loginPage(`Too many attempts. Try again in ${seconds} seconds.`),
        429,
        { "Retry-After": String(seconds) },
      );
    }

    const body = await c.req.parseBody();
    const secret = typeof body.secret === "string" ? body.secret : "";
    const valid = await config.keys.checkLoginSecret(secret);

    if (!valid) {
      const failure = throttle.recordFailure(clientId);
      logger.info("login failed", {});
      const message = failure.allowed
        ? "That is not this server's SECRET."
        : `That is not this server's SECRET. Locked out for ${
          Math.ceil(failure.retryAfterMs / 1000)
        } seconds.`;
      return c.html(loginPage(message), 401);
    }

    throttle.recordSuccess(clientId);
    const session = await createSession(sessionKey, { ttlMs: config.sessionTtlMs });
    setCookie(c, SESSION_COOKIE, session.token, {
      path: "/",
      httpOnly: true,
      secure: cookieSecure(c.req.raw),
      sameSite: "Strict",
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    logger.info("login succeeded", {});
    return c.redirect("/admin", 302);
  });

  hono.post("/logout", async (c) => {
    const session = c.get("session");
    const body = await c.req.parseBody();
    const token = typeof body[CSRF_FIELD] === "string" ? body[CSRF_FIELD] : "";
    if (session && !(await verifyCsrfToken(sessionKey, session.jti, token))) {
      return c.text("invalid csrf token", 403);
    }
    c.header("Set-Cookie", buildClearSessionCookie({ secure: cookieSecure(c.req.raw) }));
    return c.redirect("/admin/login", 302);
  });

  const serverInfo = (request: Request) => ({
    origin: publicOrigin(config, request),
    fromEnv: Boolean(config.baseUrl),
  });

  hono.get("/", async (c) => {
    const session = c.get("session");
    return c.html(
      adminPage({
        csrfToken: await createCsrfToken(sessionKey, session.jti),
        server: serverInfo(c.req.raw),
      }),
    );
  });

  hono.post("/register", async (c) => {
    const session = c.get("session");
    const csrfToken = await createCsrfToken(sessionKey, session.jti);

    if (!isSameOrigin(c.req.raw)) {
      return c.text("cross-origin submission rejected", 403);
    }

    const body = await c.req.parseBody();
    const field = (name: string) =>
      typeof body[name] === "string" ? (body[name] as string) : "";

    if (!(await verifyCsrfToken(sessionKey, session.jti, field(CSRF_FIELD)))) {
      return c.text("invalid csrf token", 403);
    }

    const result = await registerRecipient(
      { keys: config.keys, baseUrl: publicOrigin(config, c.req.raw), verifyPermissions },
      {
        connectionSecret: field("connectionSecret"),
        username: field("username"),
        nostrPubkey: field("nostrPubkey"),
        addressDomain: field("addressDomain"),
      },
    );

    if (!result.ok) {
      return c.html(
        adminPage({
          csrfToken,
          server: serverInfo(c.req.raw),
          error: result.reason,
          // FR-4: everything but the secret comes back.
          values: {
            username: field("username"),
            nostrPubkey: field("nostrPubkey"),
            addressDomain: field("addressDomain"),
          },
        }),
        result.status,
      );
    }

    return c.html(
      outputPage({
        username: result.username,
        addressDomain: result.addressDomain,
        lnurlpJson: prettyJson(result.document),
        nostrJson: result.nostrPubkey
          ? prettyJson(
            buildNostrJson([{ username: result.username, nostrPubkey: result.nostrPubkey }]),
          )
          : undefined,
        permittedMethods: result.permittedMethods,
      }),
    );
  });

  /**
   * Checks a published address end to end: is the file there, does it point
   * at this server, does its sealed connection open under this SECRET, and does
   * the wallet answer as receive-only. Fetched server-side so the static
   * host's CORS policy does not matter.
   */
  hono.get("/check", async (c) => {
    const address = (c.req.query("address") ?? "").trim().toLowerCase();
    if (!address) {
      return c.redirect("/admin", 302);
    }

    const [rawUser, rawDomain, ...rest] = address.split("@");
    const user = validateUsername(rawUser ?? "");
    const domain = normalizeAddressDomain(rawDomain ?? "");
    if (rest.length > 0 || !user.ok || !domain.ok || user.value !== rawUser) {
      return c.html(
        checkPage({
          address,
          steps: [{ state: "fail", label: "Address", detail: "expected user@example.com" }],
        }),
        400,
      );
    }

    const steps = await checkAddress(
      user.value,
      domain.value,
      publicOrigin(config, c.req.raw),
    );
    return c.html(checkPage({ address, steps }));
  });

  async function checkAddress(
    username: string,
    domain: string,
    origin: string,
  ): Promise<CheckStep[]> {
    const steps: CheckStep[] = [];
    const url = `https://${domain}/${lnurlpFilePath(username)}`;

    let document: { callback?: unknown } | null = null;
    try {
      const response = await fetchFn(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(8000),
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        steps.push({
          state: "fail",
          label: "Published",
          detail: `${url} returned HTTP ${response.status}`,
        });
        return steps;
      }
      document = await response.json();
      steps.push({ state: "ok", label: "Published", detail: url });
    } catch (error) {
      steps.push({
        state: "fail",
        label: "Published",
        detail: `could not fetch ${url} (${redactSecrets("" + error)})`,
      });
      return steps;
    }

    const parsed = parseLnurlpCallbackUrl(origin, document?.callback);
    if (!parsed || parsed.username !== username) {
      steps.push({
        state: "fail",
        label: "Points at this server",
        detail: `the file's callback does not start with ${origin}/lnurlp/${username}/. ` +
          "If this server's URL changed, re-issue the file.",
      });
      return steps;
    }
    steps.push({ state: "ok", label: "Points at this server", detail: origin });

    const opened = await openConnection(config.keys, parsed.blob, username);
    if (!opened.ok) {
      steps.push({
        state: "fail",
        label: "Opens with this SECRET",
        detail: opened.reason === "wrong-key"
          ? "sealed under a different SECRET; re-issue the file"
          : "the sealed connection is damaged; re-issue the file",
      });
      return steps;
    }
    steps.push({ state: "ok", label: "Opens with this SECRET", detail: "decrypted" });

    const permissions = await verifyPermissions(opened.connection);
    if (!permissions.ok) {
      steps.push({
        state: "fail",
        label: "Wallet answers, receive-only",
        detail: permissions.reason +
          " If the recipient revoked this connection, ask for a new one and re-issue.",
      });
      return steps;
    }
    steps.push({
      state: "ok",
      label: "Wallet answers, receive-only",
      detail: `permitted: ${permissions.methods.join(", ")}`,
    });
    return steps;
  }

  hono.get("/faq", (c) => c.html(faqPage({ origin: publicOrigin(config, c.req.raw) })));

  return hono;
}
