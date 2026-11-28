import { expect, test } from "vitest";
import { MAX_BLOB_LENGTH, openConnection, sealConnection } from "./blob.js";
import { base64UrlDecode, base64UrlEncode } from "./bytes.js";
import { deriveKeys, generateSecret, SecretError } from "./keys.js";

const WALLET = "b889ff5b1513b641e2a139f661a661364979c5beee91842f8f0ef42ab558e9d4";
const CLIENT_SECRET = "71a8c14c1407c113601079c4302dab36460f0ccd0ad506f1f2dc73b5100e4f3c";
const RELAY = "wss://relay.getalby.com/v1";
const URI = `nostr+walletconnect://${WALLET}?relay=${RELAY}&secret=${CLIENT_SECRET}`;

const secret = generateSecret();
const keys = await deriveKeys(secret);

test("seal and open round-trip the connection", async () => {
  const blob = await sealConnection(keys, URI, "alice");
  const opened = await openConnection(keys, blob, "alice");
  expect(opened).toEqual({
    ok: true,
    connection: { walletPubkey: WALLET, secret: CLIENT_SECRET, relays: [RELAY] },
  });
});

test("multiple relays survive the round trip", async () => {
  const uri = `${URI}&relay=wss://relay.example.com`;
  const opened = await openConnection(keys, await sealConnection(keys, uri, "alice"), "alice");
  expect(opened.ok && opened.connection.relays).toEqual([RELAY, "wss://relay.example.com"]);
});

test("a blob is a short, URL-safe path segment", async () => {
  const blob = await sealConnection(keys, URI, "alice");
  expect(blob).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(blob.length).toBeLessThan(200);
});

test("the same connection seals differently each time (random IV)", async () => {
  const a = await sealConnection(keys, URI, "alice");
  const b = await sealConnection(keys, URI, "alice");
  expect(a).not.toEqual(b);
});

test("a blob only opens under its own username", async () => {
  const blob = await sealConnection(keys, URI, "alice");
  expect(await openConnection(keys, blob, "bob")).toEqual({ ok: false, reason: "invalid" });
});

test("any flipped byte is detected", async () => {
  const bytes = base64UrlDecode(await sealConnection(keys, URI, "alice"));
  // Skip the version and key id (checked separately); flip every later byte.
  for (let i = 5; i < bytes.length; i++) {
    const tampered = bytes.slice();
    tampered[i] ^= 0x01;
    const opened = await openConnection(keys, base64UrlEncode(tampered), "alice");
    expect(opened.ok, `byte ${i}`).toBe(false);
  }
});

test("a different SECRET is reported as a key mismatch", async () => {
  const other = await deriveKeys(generateSecret());
  const blob = await sealConnection(keys, URI, "alice");
  expect(await openConnection(other, blob, "alice")).toEqual({
    ok: false,
    reason: "wrong-key",
  });
});

test("the same SECRET always derives the same keys", async () => {
  const again = await deriveKeys(secret);
  const blob = await sealConnection(keys, URI, "alice");
  expect((await openConnection(again, blob, "alice")).ok).toBe(true);
  expect(again.keyId).toEqual(keys.keyId);
});

test("garbage never throws", async () => {
  for (const input of ["", "!!!", "AAAA", "A".repeat(MAX_BLOB_LENGTH + 1), "Ag"]) {
    const opened = await openConnection(keys, input, "alice");
    expect(opened.ok).toBe(false);
  }
});

test("sealing refuses something that is not an NWC URI", async () => {
  await expect(sealConnection(keys, "https://example.com", "alice")).rejects.toThrow();
});

test("derived keys are separated by purpose", async () => {
  // The session key must not open blobs, and vice versa: sign with the
  // session key and confirm the blob key is a different AES key entirely.
  expect(keys.sessionKey.algorithm.name).toBe("HMAC");
  expect(keys.blobKey.algorithm.name).toBe("AES-GCM");
  expect(keys.blobKey.extractable).toBe(false);
  expect(keys.sessionKey.extractable).toBe(false);
});

test("login accepts SECRET, in either base64 alphabet, and nothing else", async () => {
  expect(await keys.checkLoginSecret(secret)).toBe(true);
  expect(await keys.checkLoginSecret(` ${secret}\n`)).toBe(true);
  const standard = secret.replace(/-/g, "+").replace(/_/g, "/") + "=";
  expect(await keys.checkLoginSecret(standard)).toBe(true);

  expect(await keys.checkLoginSecret("")).toBe(false);
  expect(await keys.checkLoginSecret(generateSecret())).toBe(false);
  expect(await keys.checkLoginSecret(secret.slice(0, -1))).toBe(false);
  expect(await keys.checkLoginSecret("not base64 at all!")).toBe(false);
});

test("a missing, malformed or short SECRET is refused with a fix", async () => {
  await expect(deriveKeys(undefined)).rejects.toThrow(SecretError);
  await expect(deriveKeys("")).rejects.toThrow(/npm run secret/);
  await expect(deriveKeys("not base64!")).rejects.toThrow(SecretError);
  await expect(deriveKeys(base64UrlEncode(new Uint8Array(16)))).rejects.toThrow(
    /at least 32 bytes/,
  );
});

test("errors from opening never contain the connection secret", async () => {
  const other = await deriveKeys(generateSecret());
  const blob = await sealConnection(keys, URI, "alice");
  const results = [
    await openConnection(other, blob, "alice"),
    await openConnection(keys, blob, "bob"),
  ];
  for (const result of results) {
    expect(JSON.stringify(result)).not.toContain(CLIENT_SECRET);
  }
});
