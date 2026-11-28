// End-to-end check over real NWC, with no external services.
//
// Starts a minimal in-memory Nostr relay and a fake receive-only wallet (the
// Alby SDK's own NWCWalletService), boots the built server on the runtime you
// name, then drives it the way an operator and a payer would:
//
//   log in with SECRET → issue an address → payer callback → LUD-21 verify,
//   and confirms that a connection able to spend is refused.
//
//   npm run build
//   node scripts/e2e.mjs node     # or: bun | deno | worker (wrangler dev)
//
// Exits non-zero on the first failure.

import { spawn } from "node:child_process";
import { NWCWalletService, NWCWalletServiceKeyPair } from "@getalby/sdk/nwc";
import { generateSecretKey, getPublicKey, matchFilters } from "nostr-tools";
import { WebSocketServer } from "ws";

const runtime = process.argv[2] ?? "node";
const RELAY_PORT = 7777;
const APP_PORT = 8787;
const RELAY = `ws://127.0.0.1:${RELAY_PORT}`;
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;

const hex = (bytes) => Buffer.from(bytes).toString("hex");
const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
  throw new Error(message);
};
const ok = (message) => console.log(`✓ ${message}`);

// ── A minimal NIP-01 relay ──────────────────────────────────────────────────
function startRelay() {
  const events = [];
  const subs = new Set();
  const wss = new WebSocketServer({ port: RELAY_PORT, host: "127.0.0.1" });
  wss.on("connection", (socket) => {
    socket.on("message", (raw) => {
      const [type, ...rest] = JSON.parse(raw.toString());
      if (type === "EVENT") {
        const event = rest[0];
        events.push(event);
        socket.send(JSON.stringify(["OK", event.id, true, ""]));
        for (const sub of subs) {
          if (sub.socket.readyState === 1 && matchFilters(sub.filters, event)) {
            sub.socket.send(JSON.stringify(["EVENT", sub.id, event]));
          }
        }
      } else if (type === "REQ") {
        const [id, ...filters] = rest;
        for (const event of events) {
          if (matchFilters(filters, event)) socket.send(JSON.stringify(["EVENT", id, event]));
        }
        socket.send(JSON.stringify(["EOSE", id]));
        subs.add({ id, filters, socket });
      } else if (type === "CLOSE") {
        for (const sub of subs) if (sub.socket === socket && sub.id === rest[0]) subs.delete(sub);
      }
    });
    socket.on("close", () => {
      for (const sub of subs) if (sub.socket === socket) subs.delete(sub);
    });
  });
  return wss;
}

// ── A fake wallet, one NWC connection per call ──────────────────────────────
async function startWallet(service, methods) {
  const walletSecret = hex(generateSecretKey());
  const clientSecret = hex(generateSecretKey());
  const clientPubkey = getPublicKey(Buffer.from(clientSecret, "hex"));
  const walletPubkey = getPublicKey(Buffer.from(walletSecret, "hex"));
  const invoices = new Map();

  await service.publishWalletServiceInfoEvent(walletSecret, methods, []);
  await service.subscribe(new NWCWalletServiceKeyPair(walletSecret, clientPubkey), {
    getInfo: async () => ({
      result: { alias: "e2e", color: "#000000", pubkey: walletPubkey, network: "regtest", block_height: 1, block_hash: "00", methods, notifications: [] },
      error: undefined,
    }),
    makeInvoice: async (request) => {
      const payment_hash = hex(crypto.getRandomValues(new Uint8Array(32)));
      const tx = {
        type: "incoming", state: "pending", invoice: `lnbcrt${request.amount}n1e2e${payment_hash.slice(0, 8)}`,
        description: request.description ?? "", description_hash: "", preimage: "", payment_hash,
        amount: request.amount, fees_paid: 0, settled_at: 0, created_at: 1, expires_at: 2,
      };
      invoices.set(payment_hash, tx);
      return { result: tx, error: undefined };
    },
    lookupInvoice: async ({ payment_hash }) => {
      const tx = invoices.get(payment_hash);
      return tx
        ? { result: tx, error: undefined }
        : { result: undefined, error: { code: "NOT_FOUND", message: "no such invoice" } };
    },
  });

  return {
    uri: `nostr+walletconnect://${walletPubkey}?relay=${encodeURIComponent(RELAY)}&secret=${clientSecret}`,
    clientSecret,
    settle(paymentHash) {
      const tx = invoices.get(paymentHash);
      Object.assign(tx, { state: "settled", settled_at: 3, preimage: "ab".repeat(32) });
    },
  };
}

// ── The server under test ───────────────────────────────────────────────────
function startServer(secret) {
  const commands = {
    node: ["node", ["dist/entry/node.js"]],
    bun: ["bun", ["dist/entry/bun.js"]],
    deno: [process.env.DENO ?? "deno", ["run", "--allow-net", "--allow-env", "--allow-read", "dist/entry/deno.js"]],
    worker: ["npx", ["--yes", "wrangler@4", "dev", "--port", String(APP_PORT), "--ip", "127.0.0.1", "--var", `SECRET:${secret}`, "--var", "LOG_LEVEL:WARN"]],
  };
  const [command, args] = commands[runtime] ?? fail(`unknown runtime ${runtime}`);
  const child = spawn(command, args, {
    env: { ...process.env, SECRET: secret, PORT: String(APP_PORT), LOG_LEVEL: "WARN" },
    stdio: ["ignore", "inherit", "inherit"],
    // Its own process group, so stopping it also stops grandchildren
    // (wrangler spawns workerd).
    detached: true,
  });
  return {
    kill() {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch { /* already gone */ }
    },
  };
}

async function waitFor(url, attempts = runtime === "worker" ? 300 : 50) {
  for (let i = 0; i < attempts; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  fail(`server did not come up at ${url}`);
}

async function waitForDown(url, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    try {
      await fetch(url);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  fail(`server at ${url} did not stop`);
}

const form = (fields, cookie) => ({
  method: "POST",
  redirect: "manual",
  headers: {
    "Content-Type": "application/x-www-form-urlencoded",
    Origin: ORIGIN,
    ...(cookie ? { Cookie: cookie } : {}),
  },
  body: new URLSearchParams(fields).toString(),
});

const relay = startRelay();
const service = new NWCWalletService({ relayUrls: [RELAY] });
const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const server = startServer(secret);

try {
  await waitFor(`${ORIGIN}/ping`);
  ok(`${runtime}: server up with only SECRET set`);

  const login = await fetch(`${ORIGIN}/admin/login`, form({ secret }));
  if (login.status !== 302) fail(`login returned ${login.status}`);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  ok("signed in with SECRET");

  const page = await (await fetch(`${ORIGIN}/admin`, { headers: { Cookie: cookie } })).text();
  const csrf = /name="csrf_token" value="([^"]+)"/.exec(page)[1];

  const register = (uri, username) =>
    fetch(`${ORIGIN}/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
      body: JSON.stringify({ connectionSecret: uri, username, addressDomain: "example.com" }),
    });

  // A connection that can spend must be refused by the live permission check.
  const spender = await startWallet(service, ["get_info", "make_invoice", "pay_invoice"]);
  const refused = await register(spender.uri, "mallory");
  const refusedBody = await refused.json();
  if (refused.status !== 502 || !/pay_invoice/.test(refusedBody.reason)) {
    fail(`spending connection was not refused: ${refused.status} ${JSON.stringify(refusedBody)}`);
  }
  ok("a connection that can spend is refused at registration");

  // A receive-only connection is accepted and sealed into the callback.
  const wallet = await startWallet(service, ["get_info", "make_invoice", "lookup_invoice"]);
  const issued = await register(wallet.uri, "alice");
  if (issued.status !== 200) fail(`registration returned ${issued.status}: ${await issued.text()}`);
  const { document } = await issued.json();
  if (JSON.stringify(document).includes(wallet.clientSecret)) fail("document contains the plaintext secret");
  ok(`issued alice@example.com, callback ${document.callback.length} chars, secret not visible`);

  // The admin form path works too (CSRF-protected HTML route).
  const viaForm = await fetch(
    `${ORIGIN}/admin/register`,
    form({ csrf_token: csrf, connectionSecret: wallet.uri, username: "alice2", addressDomain: "example.com" }, cookie),
  );
  if (viaForm.status !== 200) fail(`admin form registration returned ${viaForm.status}`);
  ok("admin form registration works");

  // Payer: callback → invoice.
  const cb = await (await fetch(`${document.callback}?amount=21000&comment=e2e`)).json();
  if (!cb.pr || !cb.verify) fail(`callback did not return an invoice: ${JSON.stringify(cb)}`);
  ok(`callback returned invoice ${cb.pr}`);

  // LUD-21: unpaid, then paid.
  const before = await (await fetch(cb.verify)).json();
  if (before.settled !== false) fail(`verify before payment: ${JSON.stringify(before)}`);
  ok("verify reports unpaid before payment");

  wallet.settle(cb.verify.split("/").pop());
  await new Promise((r) => setTimeout(r, 2_200)); // past the short pending cache
  const after = await (await fetch(cb.verify)).json();
  if (after.settled !== true || after.preimage !== "ab".repeat(32)) {
    fail(`verify after payment: ${JSON.stringify(after)}`);
  }
  ok("verify reports settled with the preimage after payment");

  // Restart the server: nothing was stored, and the same file still works.
  server.kill();
  await waitForDown(`${ORIGIN}/ping`);
  const restarted = startServer(secret);
  try {
    await waitFor(`${ORIGIN}/ping`);
    const again = await (await fetch(`${document.callback}?amount=1000`)).json();
    if (!again.pr) fail(`after restart: ${JSON.stringify(again)}`);
    ok("after a restart the same published file still mints invoices");
  } finally {
    restarted.kill();
    await waitForDown(`${ORIGIN}/ping`);
  }

  // A different SECRET cannot open the file.
  const other = startServer(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"));
  try {
    await waitFor(`${ORIGIN}/ping`);
    const foreign = await (await fetch(`${document.callback}?amount=1000`)).json();
    if (foreign.status !== "ERROR" || !/different server key/.test(foreign.reason)) {
      fail(`foreign SECRET opened the file: ${JSON.stringify(foreign)}`);
    }
    ok("a server with a different SECRET refuses the file");
  } finally {
    other.kill();
  }

  console.log(`\nAll end-to-end checks passed on ${runtime}.`);
} catch (error) {
  if (!process.exitCode) {
    console.error(error);
    process.exitCode = 1;
  }
} finally {
  server.kill();
  service.close();
  relay.close();
  setTimeout(() => process.exit(), 200);
}
