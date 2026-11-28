import { expect, test } from "vitest";
import { Hono } from "hono";
import { createAuthMiddleware, isPublicPath, LOGIN_PATH } from "./middleware.js";
import { deriveKeys, generateSecret } from "../crypto/keys.js";
import {
  buildSessionCookie,
  createSession,
  SESSION_COOKIE,
} from "./session.js";

const key = (await deriveKeys(generateSecret())).sessionKey;
const otherKey = (await deriveKeys(generateSecret())).sessionKey;

function buildApp() {
  const app = new Hono();
  app.use(createAuthMiddleware(() => key));
  app.all("*", (c) => c.text("reached handler"));
  return app;
}

async function request(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.cookie) {
    headers.set("Cookie", init.cookie);
  }
  return await buildApp().request(
    new Request(`https://lite.example${path}`, { ...init, headers }),
  );
}

test("isPublicPath allows exactly the payer flow and the login form", () => {
  const publicPaths = [
    "/lnurlp/alice/AQID/callback",
    "/lnurlp/alice/AQID/verify/abc123",
    "/ping",
    "/favicon.ico",
    "/robots.txt",
    "/admin/login",
    "/admin/admin.css",
  ];
  for (const path of publicPaths) {
    expect(isPublicPath(path), path).toBe(true);
  }

  const privatePaths = [
    "/",
    "/users",
    "/admin",
    "/admin/",
    "/admin/register",
    "/admin/logout",
    "/admin/admin.js",
    "/admin/check",
    "/admin/faq",
    "/.well-known/lnurlp/alice",
    "/.well-known/nostr.json",
    "/lnurlp/alice",
    "/lnurlp/alice/callback",
    "/lnurlp/alice/AQID/callback/extra",
    "/lnurlp/a/b/c/callback",
    "/lnurlp/alice/AQID/verify",
    "/lnurlp/alice/verify/abc123",
    "/admin/login/extra",
    "/admin/loginx",
    "/x/lnurlp/alice/AQID/callback",
  ];
  for (const path of privatePaths) {
    expect(isPublicPath(path), path).toBe(false);
  }
});

test("unauthenticated API requests are refused with 401", async () => {
  for (const path of ["/users", "/admin/register", "/admin/logout"]) {
    const response = await request(path, { method: "POST" });
    expect(response.status, path).toBe(401);
    expect(await response.json()).toEqual({
      status: "ERROR",
      reason: "authentication required",
    });
  }
});

test("unauthenticated browser navigation is redirected to the login page", async () => {
  const response = await request("/admin", {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toEqual(LOGIN_PATH);
});

test("the public payer routes need no session", async () => {
  for (const path of ["/lnurlp/alice/AQID/callback?amount=1000", "/lnurlp/alice/AQID/verify/hash"]) {
    const response = await request(path);
    expect(response.status, path).toBe(200);
    expect(await response.text()).toEqual("reached handler");
  }
});

test("a valid session cookie reaches the handler", async () => {
  const session = await createSession(key);
  const response = await request("/admin", {
    cookie: buildSessionCookie(session.token, { secure: true, maxAgeSeconds: 3600 })
      .split(";")[0],
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toEqual("reached handler");
});

test("forged, foreign and expired cookies do not authenticate", async () => {
  const now = Date.now();
  const foreign = await createSession(otherKey);
  const expired = await createSession(key, { now: now - 10_000, ttlMs: 1_000 });

  const cookies = [
    `${SESSION_COOKIE}=forged-token`,
    `${SESSION_COOKIE}=`,
    `${SESSION_COOKIE}=${foreign.token}`,
    `${SESSION_COOKIE}=${expired.token}`,
  ];

  for (const cookie of cookies) {
    const response = await request("/users", { method: "POST", cookie });
    expect(response.status, cookie).toBe(401);
  }
});

test("there is no header-based fallback to authentication", async () => {
  // Nothing but the session cookie authenticates: no basic auth, no bearer
  // token, no trusted proxy header.
  const headers: Record<string, string>[] = [
    { Authorization: "Basic " + btoa("admin:operator-password") },
    { Authorization: "Bearer operator-password" },
    { "X-Admin-Password": "operator-password" },
    { "X-Forwarded-For": "127.0.0.1" },
  ];
  for (const header of headers) {
    const response = await request("/users", { method: "POST", headers: header });
    expect(response.status, JSON.stringify(header)).toBe(401);
  }
});
