import { expect, test } from "vitest";
import {
  buildLnurlpDocument,
  buildLnurlpMetadata,
  buildNostrJson,
  lnurlpCallbackUrl,
  lnurlpFilePath,
  parseLnurlpCallbackUrl,
} from "./document.js";

const BASE_URL = "https://pay.operator.example";
const ADDRESS_DOMAIN = "example.com";
const PUBKEY =
  "0ba9d3de7e3e201aad29ee6b9fca20da0e5fc638c4b0513671eaea9c16a3989f";
const BLOB = "AgAAAAAsealed";

test("callback points at the backend, identifier at the public domain", () => {
  // FR-7 and FR-8 use two different domains; collapsing them is the mistake
  // this test exists to catch.
  const doc = buildLnurlpDocument({
    username: "alice",
    baseUrl: BASE_URL,
    addressDomain: ADDRESS_DOMAIN,
    blob: BLOB,
  });

  expect(doc.callback).toEqual(`${BASE_URL}/lnurlp/alice/${BLOB}/callback`);
  expect(doc.callback).not.toContain(ADDRESS_DOMAIN);

  const metadata = JSON.parse(doc.metadata) as string[][];
  const identifier = metadata.find((entry) => entry[0] === "text/identifier");
  expect(identifier?.[1]).toEqual("alice@example.com");
  expect(doc.metadata).not.toContain("operator.example");
});

test("the document keeps the LUD-06 shape", () => {
  const doc = buildLnurlpDocument({
    username: "alice",
    baseUrl: BASE_URL,
    addressDomain: ADDRESS_DOMAIN,
    blob: BLOB,
  });

  expect(doc.tag).toEqual("payRequest");
  expect(doc.minSendable).toBe(1000);
  expect(doc.maxSendable).toBe(10000000000);
  expect(doc.commentAllowed).toBe(255);
  expect(typeof doc.metadata).toBe("string");
  expect(doc.payerData).toEqual({
    name: { mandatory: false },
    email: { mandatory: false },
    pubkey: { mandatory: false },
  });
  // Serialisable as-is: this is the file the operator publishes.
  expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
});

test("zaps are not advertised", () => {
  const doc = buildLnurlpDocument({
    username: "alice",
    baseUrl: BASE_URL,
    addressDomain: ADDRESS_DOMAIN,
    blob: BLOB,
  }) as unknown as Record<string, unknown>;
  expect(doc.allowsNostr).toBeUndefined();
  expect(doc.nostrPubkey).toBeUndefined();
});

test("the callback round-trips through parseLnurlpCallbackUrl", () => {
  const callback = lnurlpCallbackUrl(BASE_URL, "alice", BLOB);
  expect(parseLnurlpCallbackUrl(BASE_URL, callback)).toEqual({
    username: "alice",
    blob: BLOB,
  });
  expect(parseLnurlpCallbackUrl(`${BASE_URL}/`, callback)).toEqual({
    username: "alice",
    blob: BLOB,
  });
  // Pointing elsewhere, or not shaped like a callback, is not ours.
  expect(parseLnurlpCallbackUrl("https://other.example", callback)).toBeNull();
  expect(parseLnurlpCallbackUrl(BASE_URL, `${BASE_URL}/lnurlp/alice/callback`)).toBeNull();
  expect(parseLnurlpCallbackUrl(BASE_URL, 42)).toBeNull();
});

test("trailing slashes never produce a doubled path", () => {
  const doc = buildLnurlpDocument({
    username: "alice",
    baseUrl: `${BASE_URL}/`,
    addressDomain: `${ADDRESS_DOMAIN}/`,
    blob: BLOB,
  });
  expect(doc.callback).toEqual(`${BASE_URL}/lnurlp/alice/${BLOB}/callback`);
  expect(doc.metadata).toContain("alice@example.com");
});

test("metadata is a JSON string containing both required entries", () => {
  const metadata = JSON.parse(buildLnurlpMetadata("bob", ADDRESS_DOMAIN));
  expect(metadata).toEqual([
    ["text/identifier", "bob@example.com"],
    ["text/plain", "Sats for bob"],
  ]);
});

test("lnurlpFilePath names the file the operator publishes", () => {
  expect(lnurlpFilePath("alice")).toEqual(".well-known/lnurlp/alice");
});

test("buildNostrJson maps only recipients that have a pubkey", () => {
  const result = buildNostrJson([
    { username: "alice", nostrPubkey: PUBKEY },
    { username: "bob", nostrPubkey: null },
    { username: "carol", nostrPubkey: "" },
  ]);
  expect(result).toEqual({ names: { alice: PUBKEY } });
  expect(buildNostrJson([])).toEqual({ names: {} });
});
