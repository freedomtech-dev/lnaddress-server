/**
 * Integration checks over the composed app: the real auth middleware in front
 * of the real admin routes, with the wallet check and the published-file fetch
 * stubbed so no relay or website is contacted.
 */

import { expect, test } from "vitest";
import { createApp } from "../app.js";
import { SESSION_COOKIE } from "../auth/session.js";
import { loadConfig } from "../config.js";
import { openConnection, sealConnection } from "../crypto/blob.js";
import { generateSecret } from "../crypto/keys.js";
import type { PermissionCheck } from "../nwc/permissions.js";

const SECRET = generateSecret();
const ORIGIN = "https://lite.example";
const WALLET = "b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4";
const CLIENT_SECRET = "71a8c14c1407c113601079c4302dab36460f0ccd0ad506f1f2dc73b5100e4f3c";
const URI = `nostr+walletconnect://${WALLET}?relay=wss://relay.example&secret=${CLIENT_SECRET}`;
const PUBKEY = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

const config = await loadConfig({ SECRET });

let permission: PermissionCheck = { ok: true, methods: ["make_invoice", "lookup_invoice"] };
let permissionCalls = 0;
const published = new Map<string, unknown>();

function buildApp() {
  return createApp(config, {
    verifyPermissions: async () => {
      permissionCalls++;
      return permission;
    },
    fetchFn: (async (input: string | URL | Request) => {
      const url = String(input);
      const body = published.get(url);
      return body === undefined
        ? new Response("not found", { status: 404 })
        : Response.json(body);
    }) as typeof fetch,
  });
}

async function send(
  path: string,
  init: RequestInit = {},
  app = buildApp(),
): Promise<Response> {
  return await app.request(new Request(`${ORIGIN}${path}`, init));
}

function formBody(fields: Record<string, string>, cookie?: string): RequestInit {
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: ORIGIN,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: new URLSearchParams(fields).toString(),
  };
}

async function login(): Promise<string> {
  const response = await send("/admin/login", formBody({ secret: SECRET }));
  expect(response.status).toBe(302);
  return (response.headers.get("Set-Cookie") ?? "").split(";")[0];
}

function extractCsrf(html: string): string {
  const match = /name="csrf_token" value="([^"]+)"/.exec(html);
  if (!match) throw new Error("no csrf token on page");
  return match[1];
}

async function csrfFor(cookie: string): Promise<string> {
  const page = await send("/admin", { headers: { Cookie: cookie } });
  return extractCsrf(await page.text());
}

/** Pulls the published JSON out of the output page's code block. */
function extractDocument(html: string) {
  const match = /<pre id="lnurlp-json"><code>([\s\S]*?)<\/code><\/pre>/.exec(html);
  if (!match) throw new Error("no document on page");
  return JSON.parse(match[1].replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
}

test("the login page asks for SECRET", async () => {
  const response = await send("/admin/login");
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('name="secret"');
  expect(html).toContain('autocomplete="current-password"');
});

test("a wrong or empty SECRET is rejected and sets no cookie", async () => {
  for (const secret of ["", "wrong", generateSecret()]) {
    const response = await send("/admin/login", formBody({ secret }));
    expect(response.status, secret).toBe(401);
    expect(response.headers.get("Set-Cookie")).toBeNull();
  }
});

test("the right SECRET issues a hardened session cookie that never carries it", async () => {
  const response = await send("/admin/login", formBody({ secret: SECRET }));
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toEqual("/admin");
  const cookie = response.headers.get("Set-Cookie") ?? "";
  expect(cookie).toContain(`${SESSION_COOKIE}=`);
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).not.toContain(SECRET);
});

test("cross-origin login attempts are refused", async () => {
  const response = await send("/admin/login", {
    ...formBody({ secret: SECRET }),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://evil.example",
    },
  });
  expect(response.status).toBe(403);
  expect(response.headers.get("Set-Cookie")).toBeNull();
});

test("repeated failures lock the client out, even for the right SECRET", async () => {
  const app = buildApp();
  const attempt = (secret: string) =>
    send("/admin/login", {
      ...formBody({ secret }),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: ORIGIN,
        "X-Forwarded-For": "203.0.113.9",
      },
    }, app);

  for (let i = 0; i < 4; i++) {
    expect((await attempt("wrong")).status).toBe(401);
  }
  const throttled = await attempt("wrong");
  expect(throttled.status).toBe(429);
  expect(throttled.headers.get("Retry-After")).not.toBeNull();
  expect((await attempt(SECRET)).status).toBe(429);
});

test("a session from another SECRET does not authenticate", async () => {
  const otherConfig = await loadConfig({ SECRET: generateSecret() });
  const otherApp = createApp(otherConfig);
  const response = await otherApp.request(
    new Request(`${ORIGIN}/admin`, { headers: { Cookie: await login() } }),
  );
  expect(response.status).toBe(401);
});

test("the admin page needs a session and sends a strict CSP", async () => {
  const anonymous = await send("/admin", { headers: { Accept: "text/html" } });
  expect(anonymous.status).toBe(302);
  expect(anonymous.headers.get("Location")).toEqual("/admin/login");

  const response = await send("/admin", { headers: { Cookie: await login() } });
  expect(response.status).toBe(200);
  const csp = response.headers.get("Content-Security-Policy") ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain("unsafe-inline");

  const html = await response.text();
  expect(html).toContain("Issue an address");
  expect(html).toContain("Check a published address");
  expect(html).not.toContain("<script>");
  // No BASE_URL set: the page warns that the request origin will be baked in.
  expect(html).toContain(`Callbacks will point at ${ORIGIN}`);
});

test("registration is refused without a valid CSRF token or cross-origin", async () => {
  const cookie = await login();
  const missing = await send(
    "/admin/register",
    formBody({ connectionSecret: URI, username: "carol", addressDomain: "example.com" }, cookie),
  );
  expect(missing.status).toBe(403);

  const crossOrigin = await send("/admin/register", {
    ...formBody({ csrf_token: await csrfFor(cookie), connectionSecret: URI }),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://evil.example",
      Cookie: cookie,
    },
  });
  expect(crossOrigin.status).toBe(403);
});

test("bad input is rejected before the wallet is contacted, and the secret is not echoed", async () => {
  const cookie = await login();
  const csrf = await csrfFor(cookie);
  const before = permissionCalls;

  const cases: Record<string, string>[] = [
    { connectionSecret: "not a uri", username: "carol", addressDomain: "example.com" },
    { connectionSecret: URI, username: "Bad Name!", addressDomain: "example.com" },
    { connectionSecret: URI, username: "carol", addressDomain: "" },
    { connectionSecret: URI, username: "carol", addressDomain: "not a domain" },
  ];
  for (const fields of cases) {
    const response = await send(
      "/admin/register",
      formBody({ csrf_token: csrf, ...fields }, cookie),
    );
    expect(response.status, JSON.stringify(fields)).toBe(400);
    expect(await response.text()).not.toContain(CLIENT_SECRET);
  }
  expect(permissionCalls).toBe(before);
});

test("a connection that can spend is refused", async () => {
  const cookie = await login();
  permission = { ok: false, reason: "connection grants disallowed methods: pay_invoice" };
  try {
    const response = await send(
      "/admin/register",
      formBody(
        { csrf_token: await csrfFor(cookie), connectionSecret: URI, username: "carol", addressDomain: "example.com" },
        cookie,
      ),
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("pay_invoice");
  } finally {
    permission = { ok: true, methods: ["make_invoice", "lookup_invoice"] };
  }
});

test("registration returns a publishable file with a sealed connection", async () => {
  const cookie = await login();
  const response = await send(
    "/admin/register",
    formBody(
      {
        csrf_token: await csrfFor(cookie),
        connectionSecret: URI,
        username: "carol",
        addressDomain: "https://Example.com/",
        nostrPubkey: PUBKEY,
      },
      cookie,
    ),
  );
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("carol@example.com");
  expect(html).toContain(".well-known/lnurlp/carol");
  expect(html).not.toContain(CLIENT_SECRET);
  expect(html).not.toContain(SECRET);
  expect(html).toContain(`&quot;carol&quot;: &quot;${PUBKEY}&quot;`);

  const doc = extractDocument(html);
  expect(doc.tag).toBe("payRequest");
  expect(doc.allowsNostr).toBeUndefined();
  expect(JSON.parse(doc.metadata)).toContainEqual(["text/identifier", "carol@example.com"]);

  const match = new RegExp(`^${ORIGIN}/lnurlp/carol/([A-Za-z0-9_-]+)/callback$`).exec(doc.callback);
  expect(match).not.toBeNull();
  const opened = await openConnection(config.keys, match![1], "carol");
  expect(opened.ok && opened.connection.secret).toBe(CLIENT_SECRET);
});

test("BASE_URL pins the callback origin regardless of the request", async () => {
  const pinned = await loadConfig({ SECRET, BASE_URL: "https://pay.example.org/" });
  const app = createApp(pinned, {
    verifyPermissions: async () => ({ ok: true, methods: ["make_invoice"] }),
  });
  const cookie = await login();
  const page = await send("/admin", { headers: { Cookie: cookie } }, app);
  const html = await page.text();
  expect(html).toContain("from <code>BASE_URL</code>");

  const response = await send(
    "/admin/register",
    formBody(
      { csrf_token: extractCsrf(html), connectionSecret: URI, username: "dave", addressDomain: "example.com" },
      cookie,
    ),
    app,
  );
  const doc = extractDocument(await response.text());
  expect(doc.callback.startsWith("https://pay.example.org/lnurlp/dave/")).toBe(true);
});

test("the address check walks every step", async () => {
  const cookie = await login();
  const register = await send(
    "/admin/register",
    formBody(
      { csrf_token: await csrfFor(cookie), connectionSecret: URI, username: "erin", addressDomain: "example.com" },
      cookie,
    ),
  );
  const doc = extractDocument(await register.text());
  const url = "https://example.com/.well-known/lnurlp/erin";

  const check = async () => {
    const response = await send("/admin/check?address=erin%40example.com", {
      headers: { Cookie: cookie },
    });
    return await response.text();
  };

  // Not published yet.
  published.delete(url);
  expect(await check()).toContain("returned HTTP 404");

  // Published and healthy.
  published.set(url, doc);
  expect(await check()).toContain("Everything checks out");

  // Points somewhere else.
  published.set(url, { ...doc, callback: doc.callback.replace(ORIGIN, "https://old.example") });
  expect(await check()).toContain("does not start with");

  // Sealed under another SECRET.
  const foreign = await sealConnection(
    (await loadConfig({ SECRET: generateSecret() })).keys,
    URI,
    "erin",
  );
  published.set(url, {
    ...doc,
    callback: doc.callback.replace(/\/erin\/[^/]+\//, `/erin/${foreign}/`),
  });
  expect(await check()).toContain("sealed under a different SECRET");

  // Wallet revoked the connection.
  published.set(url, doc);
  permission = { ok: false, reason: "could not verify the connection's permissions" };
  try {
    expect(await check()).toContain("revoked");
  } finally {
    permission = { ok: true, methods: ["make_invoice", "lookup_invoice"] };
    published.delete(url);
  }
});

test("the address check rejects malformed input and needs a session", async () => {
  const bad = await send("/admin/check?address=nope", { headers: { Cookie: await login() } });
  expect(bad.status).toBe(400);
  const anonymous = await send("/admin/check?address=a%40example.com");
  expect(anonymous.status).toBe(401);
});

test("POST /users returns the document as JSON", async () => {
  const cookie = await login();
  const response = await send("/users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
    body: JSON.stringify({ connectionSecret: URI, username: "frank", addressDomain: "example.com" }),
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.lightningAddress).toBe("frank@example.com");
  expect(body.path).toBe(".well-known/lnurlp/frank");
  expect(body.document.callback).toContain(`${ORIGIN}/lnurlp/frank/`);
  expect(JSON.stringify(body)).not.toContain(CLIENT_SECRET);

  const anonymous = await send("/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(anonymous.status).toBe(401);
});

test("logout clears the session cookie", async () => {
  const cookie = await login();
  const response = await send(
    "/admin/logout",
    formBody({ csrf_token: await csrfFor(cookie) }, cookie),
  );
  expect(response.status).toBe(302);
  expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
});

test("the FAQ is reachable when signed in, and not before", async () => {
  expect((await send("/admin/faq")).status).toBe(401);
  const response = await send("/admin/faq", { headers: { Cookie: await login() } });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("same SECRET");
});

test("ping, robots and favicon are public", async () => {
  expect(await (await send("/ping")).text()).toBe("OK");
  expect((await send("/robots.txt")).status).toBe(200);
  const icon = await send("/favicon.ico");
  expect(icon.status).toBe(200);
  expect(icon.headers.get("Content-Type")).toBe("image/x-icon");
  expect((await icon.arrayBuffer()).byteLength).toBeGreaterThan(1000);
});
