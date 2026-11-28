import { expect, test } from "vitest";
import { isSameOrigin } from "./origin.js";

function request(
  url: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(url, { method: "POST", headers });
}

test("Sec-Fetch-Site decides when the browser sent it", () => {
  const url = "https://lite.example.com/admin/login";
  expect(isSameOrigin(request(url, { "Sec-Fetch-Site": "same-origin" }))).toBe(true);
  // A typed URL or bookmark; no initiating site at all.
  expect(isSameOrigin(request(url, { "Sec-Fetch-Site": "none" }))).toBe(true);
  expect(isSameOrigin(request(url, { "Sec-Fetch-Site": "cross-site" }))).toBe(false);
  expect(isSameOrigin(request(url, { "Sec-Fetch-Site": "same-site" }))).toBe(false);
});

test("Sec-Fetch-Site wins over a mismatched Origin", () => {
  // The regression: behind TLS termination the app's own request.url need not
  // match the origin the browser connected to, so a reconstructed comparison
  // rejected legitimate sign-ins. The browser's own assertion is authoritative.
  const request_ = request("http://internal.local/admin/login", {
    "Sec-Fetch-Site": "same-origin",
    Origin: "https://lite.example.com",
    Host: "lite.example.com",
  });
  expect(isSameOrigin(request_)).toBe(true);
});

test("without Sec-Fetch-Site, Origin's host is matched against Host", () => {
  const request_ = request("http://internal.local/admin/login", {
    Origin: "https://lite.example.com",
    Host: "lite.example.com",
  });
  expect(isSameOrigin(request_)).toBe(true);
});

test("the operator can sign in on any hostname the platform serves", () => {
  for (
    const host of [
      "lite.example.com",
      "lite--main.example.com",
      "deployment.example.com",
      "localhost:8080",
    ]
  ) {
    const scheme = host.startsWith("localhost") ? "http" : "https";
    expect(
      isSameOrigin(
        request(`${scheme}://${host}/admin/login`, { Origin: `${scheme}://${host}`, Host: host }),
      ),
      host,
    ).toBe(true);
  }
});

test("genuinely cross-origin posts are still refused", () => {
  const url = "https://lite.example.com/admin/login";
  const host = "lite.example.com";
  for (
    const attacker of [
      "https://evil.example",
      "https://lite.example.com.evil.example", // suffix trick
      "https://example.com", // parent domain
      "https://lite--main.example.com", // sibling deployment
      "null", // opaque / sandboxed context
      "not a url",
    ]
  ) {
    expect(isSameOrigin(request(url, { Origin: attacker, Host: host })), attacker)
      .toBe(false);
  }
});

test("a cross-site post is refused even if it forges a matching Origin", () => {
  // Sec-Fetch-Site is set by the browser, not by page script, so it cannot be
  // overridden from a hostile page.
  expect(
    isSameOrigin(
      request("https://lite.example.com/admin/login", {
        "Sec-Fetch-Site": "cross-site",
        Origin: "https://lite.example.com",
        Host: "lite.example.com",
      }),
    ),
  ).toBe(false);
});

test("a port mismatch is cross-origin", () => {
  expect(
    isSameOrigin(
      request("http://localhost:8080/admin/login", {
        Origin: "http://localhost:3000",
        Host: "localhost:8080",
      }),
    ),
  ).toBe(false);
});

test("a missing Origin falls through to the CSRF token", () => {
  expect(isSameOrigin(request("https://lite.example.com/users"))).toBe(true);
});
