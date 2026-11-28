# Lightning addresses you actually control

A small, self-hostable service that gives you addresses like
`alice@yourdomain.com` — paid straight into each recipient's own Lightning
wallet, never through the server.

Forked from [getAlby/lite](https://github.com/getAlby/lite) and reshaped for a
single operator running it for a handful of people.

![The admin page: issue an address, and check a published one](docs/admin.png)

## Contents

- [What it does](#what-it-does)
- [Why it is different](#why-it-is-different)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Who this is for](#who-this-is-for)
- [How the connection is secured](#how-the-connection-is-secured)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Security](#security)
- [Development](#development)
- [Notes](#notes)

## What it does

```
payer's wallet ──► your static site ──► this backend ──► recipient's wallet
                   (address file with   (opens it and    (issues the invoice)
                    sealed connection)   asks for one)
```

You run one backend. For each recipient you publish one small JSON file on a
static site you already control. A payer's wallet fetches that file, asks this
backend for an invoice, and pays the recipient directly — the funds never touch
this server.

**Funds never pass through this service.** It holds no balance, has no spend
permission, and cannot move a satoshi. The worst it can do is fail to produce an
invoice.

**It stores nothing, either.** There is no database. Each recipient's wallet
connection is encrypted into the address file you publish, so the file *is* the
registration. The server is one process with one required setting.

## Why it is different

| Feature | Why it matters |
|---|---|
| **One setting** | `SECRET` is the only required environment variable. No database, no second service to keep online. |
| **Non-custodial** | Invoices are minted by each recipient's own wallet over NWC. |
| **Receive-only, enforced** | A connection that can spend, check a balance, or read payment history is refused at registration, by name. |
| **Runs anywhere** | Node, Bun, Deno, Docker, any VPS, or Cloudflare Workers. Nothing is tied to one host. |
| **Moving is trivial** | Start it somewhere else with the same `SECRET` at the same URL, and every published address works again. There is no data to migrate. |
| **One public route** | Only the invoice callback (and its verify URL) is reachable without a login. |

## Requirements

- **A place to run it:** a Linux box, a container platform, or Node.js 22+.
- **A domain you control, served over HTTPS.** Wallets refuse non-HTTPS
  callbacks, and the admin cookie requires a secure connection.
- **A static site or repository** where you can publish
  `.well-known/lnurlp/<username>` files.
- **A receive-only NWC connection URI** from each recipient's wallet. They
  create it in their wallet; you never need their seed or private key.
- Optional: each recipient's **Nostr pubkey** (npub or 64-character hex), only
  needed for NIP-05 verification.

## Quick start

### 1. Get it running

Pick one:

```bash
# A Debian/Ubuntu box: installs Node, builds, generates SECRET, starts systemd
git clone <your-fork-url> lite && cd lite
sudo ./install.sh
```

```bash
# Docker, anywhere (Fly, Railway, Render, a home server…)
docker build -t lite .
docker run -d -p 8080:8080 -e SECRET="$(node scripts/secret.mjs)" lite
```

```bash
# Plain Node 22+
npm ci && npm run build
SECRET="$(npm run -s secret)" npm start
```

Save the `SECRET` in a password manager. It is your admin login, and the key to
every address file this server issues.

### 2. Put TLS in front

`install.sh` prints a two-line Caddy config; container platforms usually
terminate TLS for you. Point the domain's DNS at the server before requesting a
certificate.

### 3. Issue an address

Sign in at `/admin` with `SECRET`. On the **Issue an address** form:

- paste the recipient's receive-only `nostr+walletconnect://…` URI — it is
  encrypted into the file below and never stored, logged, or shown again;
- pick a **username** (lowercase letters, digits, `.`, `_`, `-`; leave it
  blank to generate one);
- enter the **address domain** you publish on — this is remembered in your
  browser, not on the server;
- optionally add the recipient's **Nostr pubkey** for NIP-05 verification.

Ask the recipient for a **receive-only** connection: anything that can spend is
refused. Press **Verify and build the file**.

### 4. Publish the file

The page prints the JSON and where it goes:

```
.well-known/lnurlp/<username>
```

Commit that to your static site. **The address does not resolve until you do.**

Then use **Check a published address** to confirm it end to end: the file is
there, it points here, it opens with this `SECRET`, and the wallet answers as
receive-only.

Steps 3 and 4 repeat for each recipient; the rest is done once.

## Who this is for

- You want to hand out `you@yourdomain` addresses to friends, a team, a project,
  or contributors, without becoming their bank.
- You would rather not depend on a custodial provider that can freeze, close, or
  outlive its usefulness.
- You are comfortable running one small service and committing a file to a repo.

**Not for you if** you want signups at scale or a hosted product. There is no
public registration. One operator issues every address by hand, deliberately.

## How the connection is secured

The address file has to contain enough for this server to reach the
recipient's wallet, so the NWC connection is sealed into its callback URL:

```
https://pay.example.com/lnurlp/alice/<sealed connection>/callback
```

**What is protected.** An NWC connection lets whoever holds it call the wallet,
within the permissions the wallet granted that connection. Registration asks the
wallet for those permissions and refuses anything that can spend
(`pay_invoice`, keysend), read a balance, or list transactions
(`src/nwc/permissions.ts`). So the most anyone could do with a connection
issued here is:

- create invoices that **pay the recipient** (spam, not theft)
- look up invoices *this connection* created (amounts and comments of payments
  received through this address)
- read the wallet's alias and node pubkey (`get_info`)

That scope limit is the real security boundary. The encryption below is
defence in depth on top of it.

**How it is sealed.**

- **One root key.** `SECRET` is 32 random bytes. Every key is derived from it
  with HKDF-SHA256 under a distinct label, so no key does two jobs. One key
  encrypts connections, one signs admin sessions, one checks the login, and a
  4-byte non-secret fingerprint tags each sealed connection.
- **Encryption.** AES-256-GCM with a random 96-bit IV per connection.
- **Sealed format.** `version | key fingerprint | IV | ciphertext + tag`, in
  base64url, roughly 160 characters. Only the wallet pubkey, the connection
  secret and the relay URLs are inside.
- **Bound to the username.** The username is authenticated as associated data,
  so a connection sealed for `alice` will not open as `bob`. Copying one
  recipient's sealed value into another's file fails rather than misrouting
  payments. Any modified byte fails the GCM tag check.
- **Never stored or logged.** The plaintext connection exists only in memory,
  for the length of one request. It is never written to disk and never logged,
  and errors are scrubbed before they reach a log or a response.

**What you should know.**

- **Published files are permanent.** Git history and web archives keep them
  forever. Anyone who learns `SECRET` at *any* point can decrypt every
  connection ever issued under it. Rotating `SECRET` only stops this server
  from accepting the old files; it does not protect them.
- **The real kill switch is the wallet.** A recipient who revokes the
  connection in their wallet makes its sealed copy useless, whatever happens to
  `SECRET`. If `SECRET` ever leaks: set a new one, have every recipient revoke
  their connection and send a new one, then re-issue and republish each file.
- **Removing an address** means deleting the file *and* having the recipient
  revoke the connection. Someone who saved the old callback could otherwise
  keep requesting invoices, though those invoices only ever pay the recipient.
- **Signing in types `SECRET` into a browser.** The login form is the only
  place it is ever entered, and the page loads no third-party code (strict CSP).
  The session cookie carries a derived signature, never `SECRET`. Use a
  password manager and don't sign in on machines you don't trust.

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `SECRET` | **yes** | Root key and admin login. `npm run secret` generates one. |
| `BASE_URL` | no | This server's public URL, baked into every file you issue. When unset, the URL you open the admin page on is used, and the page says so. |
| `PORT` | no | Default `8080`. |
| `HOST` | no | Bind address (Node). `install.sh` sets `127.0.0.1`. |
| `LOG_LEVEL` | no | `DEBUG`, `INFO` (default), `WARN`, `ERROR` or `OFF`. |
| `SESSION_TTL_HOURS` | no | Admin session lifetime, default 12. |

The address domain (the `@example.com` part) is a field on the admin form,
remembered in your browser, not a server setting.

**Keep the URL stable.** The callback URL is baked into every published file.
Moving the server to a new hostname means re-issuing every file, so put it on a
name you control (`pay.example.com`), not a platform default you can't take with
you.

## Deployment

| Where | How |
|---|---|
| **A VPS** | `sudo ./install.sh` (Debian/Ubuntu). Recommended: one long-running process, so the rate limits and login throttle work fully. |
| **Docker** | `docker build -t lite .` then run with `-e SECRET=…`. Works on Fly.io (`fly.toml` included), Railway, Render, Koyeb, a NAS… |
| **Node / Bun / Deno** | `npm ci && npm run build`, then `npm start`, `bun dist/entry/bun.js`, or `deno run --allow-net --allow-env --allow-read dist/entry/deno.js`. |
| **Deno Deploy** (until it shuts down in April 2027) | Install `npm ci --no-audit --no-fund`, build `npm run build`, entrypoint `dist/entry/deno.js`, env `SECRET`. Every build downloads the dependencies (~140 MB), which counts against free-plan traffic, so avoid repeated retries. |
| **Cloudflare Workers** | `npx wrangler secret put SECRET && npx wrangler deploy` (`wrangler.toml` included). |

**Moving hosts:** start the new one with the same `SECRET`, point the same
hostname at it, and you're done. Nothing else carries state.

On serverless platforms the per-recipient rate limit and the login throttle are
held in memory per instance, so they are weaker there than on a long-running
server.

## Security

Every route but the payer callback and its verify URL requires a session.
Sessions are HMAC-signed `HttpOnly; Secure; SameSite=Strict` cookies, keyed
from `SECRET`, so changing `SECRET` invalidates them. Write routes require a
session-bound CSRF token and a same-origin request. Login is throttled with
exponential backoff, and the callback is rate limited per recipient.

- **Your static site is the weakest link.** Whoever can push to it can rewrite a
  callback and redirect payments. Keep 2FA on that repo.
- **One `SECRET` covers everyone.** See *How the connection is secured* above
  for what a leak means and what to do.

## Development

```bash
npm ci
cp .env.example .env              # set SECRET (npm run -s secret)
npm run dev                       # Node, with reload
npm test                          # unit tests, no network
npm run typecheck
npm run build && npm run e2e      # real NWC round trip against a local relay and fake wallet
```

`npm run e2e` (`scripts/e2e.mjs`) starts an in-memory Nostr relay and a
receive-only test wallet, boots the built server, and walks the full loop:
sign in, refuse a spending connection, issue an address, mint an invoice, see
LUD-21 verify flip to paid, restart and reuse the same file, and confirm a
server with a different `SECRET` refuses it. Pass `bun`, `deno` or `worker`
to run it on another runtime: `node scripts/e2e.mjs bun`.

The app is one Web-standard fetch handler (`src/app.ts`). Each runtime gets a
few lines in `src/entry/` that read its environment and serve it.

### Staying current with upstream

```bash
git remote add upstream https://github.com/getAlby/lite.git
git fetch upstream
```

This fork has diverged substantially: storage is gone, and the payer path reads
the connection from the URL instead of a database. Upstream fixes to NWC
handling may still apply to `src/lnurlp.ts`.

## Notes

- GitHub Pages needs a `.nojekyll` file at the repo root if it ever skips
  dotfile paths like `.well-known/`.
- Test the full payment path with real sats before relying on it: wallet
  timeouts and relay hiccups only show up end to end.
- NIP-57 zap receipts are not supported. Zaps arrive as ordinary payments, but
  nostr clients will not display them as zaps.
