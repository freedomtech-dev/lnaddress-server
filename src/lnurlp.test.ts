/**
 * The public payer surface — the one route arbitrary payers reach without a
 * login. The wallet is stubbed, so no relay is contacted.
 */

import { expect, test } from "vitest";
import { loadConfig } from "./config.js";
import { sealConnection } from "./crypto/blob.js";
import { generateSecret } from "./crypto/keys.js";
import {
  createLnurlApp,
  MAX_COMMENT_LENGTH,
  MAX_PAYERDATA_LENGTH,
  type WalletOps,
} from "./lnurlp.js";
import type { Nip47Transaction } from "./nwc/client.js";

const WALLET = "b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4";
const CLIENT_SECRET = "71a8c14c1407c113601079c4302dab36460f0ccd0ad506f1f2dc73b5100e4f3c";
const URI = `nostr+walletconnect://${WALLET}?relay=wss://relay.example&secret=${CLIENT_SECRET}`;
const HASH = "a".repeat(64);
const ORIGIN = "https://lite.example";

const config = await loadConfig({ SECRET: generateSecret(), BASE_URL: ORIGIN });
const aliceBlob = await sealConnection(config.keys, URI, "alice");
const bobBlob = await sealConnection(config.keys, URI, "bob");

function transaction(overrides: Partial<Nip47Transaction> = {}): Nip47Transaction {
  return {
    type: "incoming",
    state: "pending",
    invoice: "lnbc10n1fake",
    description: "",
    description_hash: "",
    preimage: "",
    payment_hash: HASH,
    amount: 1000,
    fees_paid: 0,
    settled_at: 0,
    created_at: 0,
    expires_at: 0,
    ...overrides,
  };
}

function stubWallet(
  impl: Partial<WalletOps> = {},
): WalletOps & { made: unknown[]; lookups: number } {
  const stub = {
    made: [] as unknown[],
    lookups: 0,
    makeInvoice: (async (connection, request) => {
      stub.made.push({ connection, request });
      return transaction();
    }) as WalletOps["makeInvoice"],
    lookupInvoice: (async () => {
      stub.lookups++;
      return transaction();
    }) as WalletOps["lookupInvoice"],
  };
  if (impl.makeInvoice) stub.makeInvoice = impl.makeInvoice;
  if (impl.lookupInvoice) {
    const inner = impl.lookupInvoice;
    stub.lookupInvoice = async (c, h) => {
      stub.lookups++;
      return await inner(c, h);
    };
  }
  return stub;
}

async function get(app: ReturnType<typeof createLnurlApp>, path: string): Promise<{ status: number; body: any }> {
  const response = await app.request(new Request(`${ORIGIN}${path}`));
  return { status: response.status, body: await response.json() };
}

const callbackPath = (query: string, user = "alice", blob = aliceBlob) =>
  `/${user}/${blob}/callback?${query}`;

test("a valid callback opens the connection and returns an invoice", async () => {
  const wallet = stubWallet();
  const app = createLnurlApp(config, wallet);
  const result = await get(app, callbackPath("amount=21000&comment=hi"));

  expect(result.body).toEqual({
    verify: `${ORIGIN}/lnurlp/alice/${aliceBlob}/verify/${HASH}`,
    routes: [],
    pr: "lnbc10n1fake",
  });
  expect(wallet.made).toEqual([{
    connection: { walletPubkey: WALLET, secret: CLIENT_SECRET, relays: ["wss://relay.example"] },
    request: {
      amount: 21000,
      description: "hi",
      metadata: { comment: "hi", payer_data: undefined },
    },
  }]);
});

test("a blob used under another username is refused before the wallet", async () => {
  const wallet = stubWallet();
  const app = createLnurlApp(config, wallet);
  const result = await get(app, callbackPath("amount=1000", "bob", aliceBlob));
  expect(result.status).toBe(404);
  expect(result.body.status).toBe("ERROR");
  expect(wallet.made).toEqual([]);
});

test("a blob from a different SECRET says so", async () => {
  const other = await loadConfig({ SECRET: generateSecret() });
  const foreign = await sealConnection(other.keys, URI, "alice");
  const result = await get(createLnurlApp(config, stubWallet()), callbackPath("amount=1000", "alice", foreign));
  expect(result.status).toBe(404);
  expect(result.body.reason).toContain("different server key");
});

test("garbage and non-canonical usernames are refused", async () => {
  const app = createLnurlApp(config, stubWallet());
  expect((await get(app, callbackPath("amount=1000", "alice", "garbage"))).status).toBe(404);
  expect((await get(app, callbackPath("amount=1000", "Alice", aliceBlob))).status).toBe(404);
});

test("a missing or out-of-range amount is refused", async () => {
  const app = createLnurlApp(config, stubWallet());
  expect((await get(app, callbackPath(""))).body.reason).toContain("No amount");
  for (const amount of ["0", "999", "10000000001", "-5000", "abc", "NaN", "1e999"]) {
    const result = await get(app, callbackPath(`amount=${amount}`));
    expect(result.body.status, amount).toEqual("ERROR");
  }
});

test("an over-long comment is refused", async () => {
  const app = createLnurlApp(config, stubWallet());
  const comment = "x".repeat(MAX_COMMENT_LENGTH + 1);
  expect((await get(app, callbackPath(`amount=1000&comment=${comment}`))).body.reason)
    .toContain("at most");
  const atLimit = await get(
    app,
    callbackPath(`amount=1000&comment=${"x".repeat(MAX_COMMENT_LENGTH)}`),
  );
  expect(atLimit.body.pr).toBe("lnbc10n1fake");
});

test("oversized or malformed payer data is refused", async () => {
  const app = createLnurlApp(config, stubWallet());
  const big = await get(
    app,
    callbackPath(`amount=1000&payerdata=${"x".repeat(MAX_PAYERDATA_LENGTH + 1)}`),
  );
  expect(big.body.reason).toContain("too large");
  const malformed = await get(app, callbackPath("amount=1000&payerdata=%7Bnot-json"));
  expect(malformed.body.reason).toContain("Invalid payer data");
});

test("wallet errors are never echoed to the payer", async () => {
  const app = createLnurlApp(
    config,
    stubWallet({
      makeInvoice: () => Promise.reject(new Error(`relay unreachable: wss://relay.example ${CLIENT_SECRET}`)),
    }),
  );
  const result = await get(app, callbackPath("amount=1000"));
  expect(result.body).toEqual({
    status: "ERROR",
    reason: "Could not create an invoice, please try again",
  });
});

test("a wallet that refuses comments still gets paid, without the memo", async () => {
  const calls: { description: string; metadata: Record<string, unknown> }[] = [];
  const app = createLnurlApp(
    config,
    stubWallet({
      makeInvoice: async (_connection, request) => {
        calls.push({ description: request.description, metadata: request.metadata });
        if (request.description) throw new Error("description not supported");
        return transaction();
      },
    }),
  );
  const result = await get(app, callbackPath("amount=1000&comment=hi"));
  expect(result.body.pr).toBe("lnbc10n1fake");
  expect(calls).toEqual([
    { description: "hi", metadata: { comment: "hi", payer_data: undefined } },
    { description: "", metadata: {} },
  ]);
});

test("a dead wallet is retried only when there was a comment to strip", async () => {
  let attempts = 0;
  const app = createLnurlApp(
    config,
    stubWallet({
      makeInvoice: () => {
        attempts++;
        return Promise.reject(new Error("wallet offline"));
      },
    }),
  );

  const withComment = await get(app, callbackPath("amount=1000&comment=hi"));
  expect(withComment.body.reason).toBe("Could not create an invoice, please try again");
  expect(attempts).toBe(2);

  attempts = 0;
  await get(app, callbackPath("amount=1000"));
  expect(attempts).toBe(1);
});

test("the callback is rate limited per recipient", async () => {
  const wallet = stubWallet();
  const app = createLnurlApp(config, wallet);
  let limited = 0;
  for (let i = 0; i < 30; i++) {
    if ((await get(app, callbackPath("amount=1000"))).status === 429) limited++;
  }
  expect(limited).toBeGreaterThan(0);
  expect(wallet.made.length).toBeLessThan(30);

  // Another recipient has their own budget.
  expect((await get(app, callbackPath("amount=1000", "bob", bobBlob))).status).toBe(200);
});

test("validation failures do not consume the rate limit budget", async () => {
  const app = createLnurlApp(config, stubWallet());
  for (let i = 0; i < 50; i++) {
    await get(app, callbackPath("amount=0", "bob", bobBlob));
  }
  expect((await get(app, callbackPath("amount=1000", "bob", bobBlob))).status).toBe(200);
});

test("verify asks the wallet and reports settlement", async () => {
  let settled = false;
  const wallet = stubWallet({
    lookupInvoice: async () =>
      settled
        ? transaction({ state: "settled", settled_at: 1, preimage: "b".repeat(64) })
        : transaction(),
  });
  const app = createLnurlApp(config, wallet);
  const path = `/alice/${aliceBlob}/verify/${HASH}`;

  expect((await get(app, path)).body).toEqual({
    settled: false,
    preimage: null,
    pr: "lnbc10n1fake",
  });

  settled = true;
  await new Promise((resolve) => setTimeout(resolve, 2_100)); // past the pending cache
  expect((await get(app, path)).body).toEqual({
    settled: true,
    preimage: "b".repeat(64),
    pr: "lnbc10n1fake",
  });

  // Settled answers are final, so repeat polls are served from memory.
  const before = wallet.lookups;
  await get(app, path);
  await get(app, path);
  expect(wallet.lookups).toBe(before);
});

test("rapid verify polls hit the wallet at most once per window", async () => {
  const wallet = stubWallet();
  const app = createLnurlApp(config, wallet);
  for (let i = 0; i < 5; i++) {
    await get(app, `/alice/${aliceBlob}/verify/${HASH}`);
  }
  expect(wallet.lookups).toBe(1);
});

test("verify does not leak wallet errors, and rejects bad hashes early", async () => {
  const wallet = stubWallet({
    lookupInvoice: () => Promise.reject(new Error("relay down wss://relay.example")),
  });
  const app = createLnurlApp(config, wallet);
  const failed = await get(app, `/alice/${aliceBlob}/verify/${"c".repeat(64)}`);
  expect(failed.body.status).toBe("ERROR");
  expect(JSON.stringify(failed.body)).not.toContain("relay.example");

  const bad = await get(app, `/alice/${aliceBlob}/verify/deadbeef`);
  expect(bad.status).toBe(404);
  expect(wallet.lookups).toBe(1);
});
