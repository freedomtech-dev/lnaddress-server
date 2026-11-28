// Prints a fresh SECRET: 32 random bytes, base64url. Uses only WebCrypto, so it
// runs the same under `node`, `bun` or `deno run`.
const bytes = crypto.getRandomValues(new Uint8Array(32));
let binary = "";
for (const byte of bytes) binary += String.fromCharCode(byte);
console.log(btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
