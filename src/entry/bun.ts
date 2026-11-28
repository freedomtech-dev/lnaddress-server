/**
 * Bun entrypoint: `bun run src/entry/bun.ts` (or the built dist/entry/bun.js).
 */

import { createApp } from "../app.js";
import { loadConfig } from "../config.js";

const config = await loadConfig(process.env);

export default {
  port: config.port,
  fetch: createApp(config).fetch,
};
