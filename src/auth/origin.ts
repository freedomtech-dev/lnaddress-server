/**
 * CSRF origin check for the admin write routes.
 *
 * Deliberately does NOT reconstruct our own origin from BASE_URL or from
 * `request.url`. Both proved unreliable behind a platform proxy: BASE_URL is a
 * separate config value that locked the operator out of every hostname but one,
 * and `request.url`'s scheme/host is whatever the runtime hands the app after
 * TLS termination, which need not match what the browser connected to.
 *
 * Instead, in order of preference:
 *
 *  1. `Sec-Fetch-Site`, which the *browser* sets and page script cannot forge.
 *     "same-origin" and "none" (a typed URL or bookmark) are legitimate;
 *     "cross-site" and "same-site" are not.
 *  2. `Origin`'s host compared against the `Host` header — the host the browser
 *     addressed, as received. Scheme is ignored: the deployment is HTTPS-only,
 *     and a proxy may present the request to the app as http.
 *  3. No `Origin` at all (curl, some non-browser clients) falls through to the
 *     session-bound CSRF token, which is the real control on those routes.
 */

/** Hosts this request could legitimately have been addressed to. */
function targetHosts(request: Request): Set<string> {
  const hosts = new Set<string>();

  const hostHeader = request.headers.get("Host");
  if (hostHeader) {
    hosts.add(hostHeader.toLowerCase());
  }

  try {
    hosts.add(new URL(request.url).host.toLowerCase());
  } catch {
    // request.url is always absolute in practice; ignore if not.
  }

  return hosts;
}

export function isSameOrigin(request: Request): boolean {
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite) {
    return fetchSite === "same-origin" || fetchSite === "none";
  }

  const origin = request.headers.get("Origin");
  if (!origin) {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    // Includes the literal "null" origin of an opaque/sandboxed context.
    return false;
  }
  if (!originHost) {
    return false;
  }

  return targetHosts(request).has(originHost);
}
