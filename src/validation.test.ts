import { expect, test } from "vitest";
import {
  generateUsername,
  isNwcUri,
  normalizeNostrPubkey,
  parseNwcUri,
  redactSecrets,
  validateUsername,
} from "./validation.js";

const WALLET_PUBKEY =
  "0ba9d3de7e3e201aad29ee6b9fca20da0e5fc638c4b0513671eaea9c16a3989f";
const SECRET = "bdaec8619bcf63a7c797043092ef72a6f62270c0f832561faf8f51f0cfdfce33";
const NWC_URL =
  `nostr+walletconnect://${WALLET_PUBKEY}?relay=wss://relay.getalby.com/v1&secret=${SECRET}`;

test("validateUsername accepts well-formed names", () => {
  for (const name of ["alice", "a1", "bob.smith", "carol_1", "d-e-f", "x9"]) {
    const result = validateUsername(name);
    expect(result.ok, `expected ${name} to be valid`).toBe(true);
  }
});

test("validateUsername lowercases and trims", () => {
  const result = validateUsername("  AliCe  ");
  expect(result).toEqual({ ok: true, value: "alice" });
});

test("validateUsername rejects path traversal and separators", () => {
  // A username becomes a path segment on the operator's static site, so
  // anything that could escape `.well-known/lnurlp/` must be refused.
  for (
    const name of [
      "../../etc/passwd",
      "..",
      ".",
      "a/b",
      "a\\b",
      "a%2fb",
      "a b",
      "a?b",
      "a#b",
      "a:b",
      "café",
      "",
      "   ",
    ]
  ) {
    const result = validateUsername(name);
    expect(result.ok, `expected ${JSON.stringify(name)} to be rejected`).toBe(false);
  }
});

test("validateUsername rejects leading/trailing punctuation and overlong names", () => {
  for (const name of ["-alice", "alice-", ".alice", "alice.", "_alice", "alice_"]) {
    expect(validateUsername(name).ok, name).toBe(false);
  }
  expect(validateUsername("a".repeat(32)).ok).toBe(true);
  expect(validateUsername("a".repeat(33)).ok).toBe(false);
});

test("validateUsername rejects reserved names", () => {
  for (const name of ["admin", "Admin", "login", "users", "lnurlp", "well-known"]) {
    expect(validateUsername(name).ok, name).toBe(false);
  }
});

test("generateUsername produces valid, non-repeating usernames", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const username = generateUsername();
    expect(validateUsername(username).ok, username).toBe(true);
    seen.add(username);
  }
  expect(seen.size).toBe(50);
});

test("parseNwcUri accepts a well-formed connection secret", () => {
  const parsed = parseNwcUri(NWC_URL);
  expect(parsed).not.toBeNull();
  expect(parsed!.walletPubkey).toEqual(WALLET_PUBKEY);
  expect(parsed!.secret).toEqual(SECRET);
  expect(parsed!.relays).toEqual(["wss://relay.getalby.com/v1"]);
});

test("parseNwcUri tolerates surrounding whitespace and multiple relays", () => {
  const parsed = parseNwcUri(
    `  nostr+walletconnect://${WALLET_PUBKEY}?relay=wss://one.example&relay=wss://two.example&secret=${SECRET}\n`,
  );
  expect(parsed!.relays).toEqual(["wss://one.example", "wss://two.example"]);
});

test("parseNwcUri rejects malformed input", () => {
  const cases: [string, string][] = [
    ["empty", ""],
    ["wrong scheme", `https://${WALLET_PUBKEY}?relay=wss://r.example&secret=${SECRET}`],
    ["no query", `nostr+walletconnect://${WALLET_PUBKEY}`],
    ["no secret", `nostr+walletconnect://${WALLET_PUBKEY}?relay=wss://r.example`],
    [
      "short secret",
      `nostr+walletconnect://${WALLET_PUBKEY}?relay=wss://r.example&secret=abc`,
    ],
    ["no relay", `nostr+walletconnect://${WALLET_PUBKEY}?secret=${SECRET}`],
    [
      "http relay",
      `nostr+walletconnect://${WALLET_PUBKEY}?relay=https://r.example&secret=${SECRET}`,
    ],
    ["bad pubkey", `nostr+walletconnect://nothex?relay=wss://r.example&secret=${SECRET}`],
  ];
  for (const [label, value] of cases) {
    expect(parseNwcUri(value), label).toBeNull();
    expect(isNwcUri(value), label).toBe(false);
  }
});

test("normalizeNostrPubkey treats an absent pubkey as valid and empty", () => {
  // FR-1: the nostr pubkey is optional.
  for (const value of [undefined, null, "", "   "]) {
    expect(normalizeNostrPubkey(value)).toEqual({ ok: true, value: "" });
  }
});

test("normalizeNostrPubkey accepts hex and npub, returning lowercase hex", () => {
  const hex = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
  const npub = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";

  expect(normalizeNostrPubkey(hex)).toEqual({ ok: true, value: hex });
  expect(normalizeNostrPubkey(hex.toUpperCase())).toEqual({ ok: true, value: hex });
  expect(normalizeNostrPubkey(`  ${npub}  `)).toEqual({ ok: true, value: hex });
});

test("normalizeNostrPubkey rejects malformed pubkeys", () => {
  for (
    const value of [
      "npub1notavalidbech32",
      "nsec180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6",
      "3bf0c63f",
      "z".repeat(64),
      "0x3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d",
    ]
  ) {
    expect(normalizeNostrPubkey(value).ok, value).toBe(false);
  }
});

test("redactSecrets removes connection secrets from error text", () => {
  const message = `failed to parse ${NWC_URL} while connecting`;
  const redacted = redactSecrets(message);
  expect(redacted).not.toContain(SECRET);
  expect(redacted).not.toContain(WALLET_PUBKEY);
  expect(redacted).not.toContain("nostr+walletconnect");
  expect(redacted).toContain("failed to parse");
});

test("redactSecrets strips a bare scheme mention too", () => {
  // Why user-facing messages avoid writing the scheme with its colon: the
  // redactor cannot tell a helpful mention from a leaked URI.
  expect(redactSecrets("must be a nostr+walletconnect:// URI")).toContain("[redacted]");
  expect(redactSecrets("must be a nostr+walletconnect URI")).toEqual(
    "must be a nostr+walletconnect URI",
  );
});

test("redactSecrets removes bare secrets and secret= params", () => {
  expect(redactSecrets(`secret=${SECRET}`)).toEqual("secret=[redacted]");
  expect(redactSecrets(`key is ${SECRET}.`)).toEqual("key is [redacted].");
  expect(redactSecrets("nothing sensitive here")).toEqual("nothing sensitive here");
});
