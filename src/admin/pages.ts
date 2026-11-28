/**
 * The operator's admin pages (FR-3). Authentication-gated by the global
 * middleware; the login page is the only one reachable without a session.
 */

import { CSRF_FIELD } from "../auth/session.js";
import { lnurlpFilePath } from "../well-known/document.js";
import { codeBlock, escapeHtml, layout, notice } from "./html.js";

export type CheckStep = { state: "ok" | "fail"; label: string; detail: string };

function corner(): string {
  return `<a class="corner corner-left" href="/admin/faq">FAQ</a>`;
}

export function loginPage(error?: string): string {
  return layout(
    "Sign in",
    `<h1>Lightning address admin</h1>
<p class="sub">Sign in with this server's <code>SECRET</code>.</p>
${error ? notice("error", error) : ""}
<form method="post" action="/admin/login">
  <label for="secret">SECRET</label>
  <p class="hint">The value set in this server's environment. Keep it in a password manager; it is the only thing that can open the addresses this server issues.</p>
  <input id="secret" name="secret" type="password" autocomplete="current-password" spellcheck="false" required autofocus>
  <button type="submit">Sign in</button>
</form>`,
  );
}

function serverNotice(server: { origin: string; fromEnv: boolean }): string {
  return server.fromEnv
    ? `<p class="sub">Callbacks point at <code>${escapeHtml(server.origin)}</code> (from <code>BASE_URL</code>).</p>`
    : notice(
      "warn",
      `Callbacks will point at ${server.origin}, the URL you are using right now. It is baked into every file you publish, so issue files from the URL you intend to keep, or set BASE_URL to pin it.`,
    );
}

export function adminPage(options: {
  csrfToken: string;
  server: { origin: string; fromEnv: boolean };
  error?: string;
  values?: { username?: string; nostrPubkey?: string; addressDomain?: string };
}): string {
  const { csrfToken, server, error, values } = options;

  return layout(
    "Issue an address",
    `<div class="topbar">
  <div>
    <h1>Issue an address</h1>
    ${serverNotice(server)}
  </div>
  <form method="post" action="/admin/logout">
    <input type="hidden" name="${CSRF_FIELD}" value="${escapeHtml(csrfToken)}">
    <button type="submit">Sign out</button>
  </form>
</div>
${error ? notice("error", error) : ""}
<form method="post" action="/admin/register" autocomplete="off">
  <input type="hidden" name="${CSRF_FIELD}" value="${escapeHtml(csrfToken)}">

  <label for="connectionSecret">NWC connection secret</label>
  <p class="hint">The recipient's <code>nostr+walletconnect://</code> URI, receive-only. It is encrypted into the file below and never stored on this server, never logged, and never shown again.</p>
  <textarea id="connectionSecret" name="connectionSecret" spellcheck="false" autocomplete="off" required placeholder="nostr+walletconnect://..."></textarea>

  <label for="username">Username</label>
  <p class="hint">Lowercase letters, digits, <code>.</code> <code>_</code> <code>-</code>. Leave blank to generate one.</p>
  <input id="username" name="username" type="text" spellcheck="false" autocomplete="off" value="${
      escapeHtml(values?.username ?? "")
    }">

  <label for="addressDomain">Address domain</label>
  <p class="hint">Where you publish the file: addresses read <code>username@this-domain</code>. Remembered in this browser.</p>
  <input id="addressDomain" name="addressDomain" type="text" spellcheck="false" autocomplete="off" required placeholder="example.com" value="${
      escapeHtml(values?.addressDomain ?? "")
    }">

  <label for="nostrPubkey">Nostr pubkey <span class="hint">(optional)</span></label>
  <p class="hint">npub or 64-character hex. Needed only for NIP-05 verification.</p>
  <input id="nostrPubkey" name="nostrPubkey" type="text" spellcheck="false" autocomplete="off" value="${
      escapeHtml(values?.nostrPubkey ?? "")
    }">

  <button type="submit">Verify and build the file</button>
</form>

<h2>Check a published address</h2>
<form method="get" action="/admin/check" autocomplete="off">
  <label for="address">Lightning address</label>
  <p class="hint">Fetches the file from your site, checks it points here, opens it with this server's SECRET, and asks the wallet whether the connection still works and is still receive-only.</p>
  <input id="address" name="address" type="text" spellcheck="false" required placeholder="alice@example.com">
  <button type="submit">Check</button>
</form>
${corner()}`,
  );
}

export function outputPage(options: {
  username: string;
  addressDomain: string;
  lnurlpJson: string;
  nostrJson?: string;
  permittedMethods: string[];
}): string {
  const { username, addressDomain, lnurlpJson, nostrJson, permittedMethods } = options;
  const address = `${username}@${addressDomain}`;

  return layout(
    `${username}: publish`,
    `<div class="topbar">
  <div>
    <h1>${escapeHtml(address)}</h1>
    <p class="sub">One manual step left.</p>
  </div>
  <div><a href="/admin">&larr; Back</a></div>
</div>
${
      notice(
        "warn",
        `This address will not resolve until you save the file below to ${addressDomain} at ${
          lnurlpFilePath(username)
        } and publish it. This server keeps no copy: if you lose the file, issue a new one.`,
      )
    }
${
      notice(
        "ok",
        `Connection verified as receive-only. Permitted methods: ${permittedMethods.join(", ")}.`,
      )
    }
${codeBlock("lnurlp-path", "Save this file at", lnurlpFilePath(username))}
${codeBlock("lnurlp-json", "File contents", lnurlpJson)}
<p class="hint">The long segment in <code>callback</code> is the recipient's connection, encrypted with this server's SECRET. It is safe to publish: without SECRET it is unreadable, and even with it, the connection can only create invoices that pay the recipient.</p>
${
      nostrJson
        ? `<h2>NIP-05</h2>
<p class="sub">Merge this entry into the <code>names</code> object of <code>.well-known/nostr.json</code> on your site.</p>
${codeBlock("nostr-json-body", "Entry for .well-known/nostr.json", nostrJson)}`
        : ""
    }
${corner()}`,
  );
}

export function checkPage(options: { address: string; steps: CheckStep[] }): string {
  const { address, steps } = options;
  const allOk = steps.length === 4 && steps.every((step) => step.state === "ok");
  const rows = steps.map((step) =>
    `<tr class="${step.state}"><td>${step.state === "ok" ? "✓" : "✗"}</td><td>${
      escapeHtml(step.label)
    }</td><td>${escapeHtml(step.detail)}</td></tr>`
  ).join("\n");

  return layout(
    `Check ${address}`,
    `<div class="topbar">
  <div><h1>${escapeHtml(address)}</h1><p class="sub">Address check</p></div>
  <div><a href="/admin">&larr; Back</a></div>
</div>
${allOk ? notice("ok", "Everything checks out. This address can receive payments.") : ""}
<table class="checks">
<tbody>
${rows}
</tbody>
</table>
${corner()}`,
  );
}

export function faqPage(options: { origin: string }): string {
  const { origin } = options;
  return layout(
    "FAQ",
    `<div class="topbar">
  <div><h1>FAQ</h1><p class="sub">How this service works, and what to do when something breaks.</p></div>
  <div><a href="/admin">&larr; Back</a></div>
</div>

<h2>What does this service do?</h2>
<p>It turns a recipient's Lightning wallet into a payable address like <code>alice@example.com</code>. A payer's wallet fetches a static file from your site, which points at this server. This server asks the recipient's own wallet for an invoice over Nostr and hands it back. The payer pays that invoice directly.</p>
<p><strong>Funds never touch this service.</strong> It holds no balance and cannot spend anything. The worst it can do is fail to produce an invoice.</p>

<h2>Where is the list of recipients?</h2>
<p>There isn't one. This server stores nothing. Each recipient's connection is encrypted into the callback URL of the file you publish, so <strong>your site is the list</strong>. Use <em>Check a published address</em> to test any of them.</p>

<h2>Why doesn't a new address work?</h2>
<p>Almost always because the file has not been published yet. Issuing an address only builds the file; it does not put anything on your site. Save the JSON to <code>.well-known/lnurlp/&lt;username&gt;</code> and publish it.</p>

<h2>How do I remove an address?</h2>
<p>Delete its file from your site, <strong>and</strong> ask the recipient to revoke the connection in their wallet. Deleting the file alone stops new payers finding it, but anyone who saved the old callback URL could still request invoices. Those invoices only ever pay the recipient, but revoking the connection is what actually ends it.</p>

<h2>Why was a connection secret rejected?</h2>
<p>It granted more than receiving. Connections that can spend, check a balance, or read payment history are refused, and the error names the offending scopes. Ask the recipient for a receive-only connection.</p>

<h2>What does SECRET protect, and what if it leaks?</h2>
<p>SECRET encrypts every connection in every file you publish, and it is the admin login. Because the files are public and permanent (git history, archives), anyone who ever learns SECRET can decrypt every connection issued under it, even after you change it. With a decrypted connection they could create invoices that pay the recipient and look up invoices that connection created. They cannot spend or see balances, because those connections were refused at registration.</p>
<p>If SECRET leaks: set a new one, have every recipient revoke their old connection and send a new one, then re-issue and republish each file.</p>

<h2>What happens if this server disappears?</h2>
<p>Addresses keep resolving from your site, but the callback fails, so payments stop. Run this service anywhere else with the <strong>same SECRET</strong>, at the <strong>same URL</strong> (<code>${
      escapeHtml(origin)
    }</code>), and every published file works again unchanged. There is no data to move.</p>

<h2>What can an attacker do?</h2>
<p>The public surface is the invoice callback and its verify URL, rate limited per recipient. The bigger risk is your static site: anyone who can edit it can rewrite a callback and redirect payments. Keep 2FA on that repo.</p>

<h2>Where do I check things?</h2>
<ul>
  <li>Server health: <code>${escapeHtml(origin)}/ping</code></li>
  <li>A published address: <a href="/admin">Check a published address</a></li>
  <li>Payment settlement: the <code>verify</code> URL in the callback response</li>
</ul>
${corner()}`,
  );
}
