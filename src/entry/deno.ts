/**
 * Deno entrypoint, run against the built output with the npm dependencies
 * installed:
 *
 *     npm ci && npm run build
 *     deno run --allow-net --allow-env --allow-read dist/entry/deno.js
 */

import { createApp } from "../app.js";
import { loadConfig } from "../config.js";

declare const Deno: {
  env: { toObject(): Record<string, string> };
  serve(options: { port: number; hostname?: string }, handler: (request: Request) => Response | Promise<Response>): unknown;
};

const config = await loadConfig(Deno.env.toObject());
Deno.serve({ port: config.port }, createApp(config).fetch);
