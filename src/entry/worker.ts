/**
 * Fetch-handler entrypoint for Workers-style platforms (Cloudflare Workers and
 * similar), where the environment arrives with each request rather than at
 * startup. The app is built once per isolate.
 *
 * Needs the platform's outbound WebSocket support for the NWC relay connection,
 * plus Node compatibility for the SDK's dependencies (Cloudflare:
 * `compatibility_flags = ["nodejs_compat"]`). Set SECRET as a secret binding.
 */

import { createApp } from "../app.js";
import { ConfigError, type Env, loadConfig } from "../config.js";

let app: Promise<ReturnType<typeof createApp>> | undefined;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      app ??= loadConfig(env).then((config) => createApp(config));
      return (await app).fetch(request);
    } catch (error) {
      // Never cache a failed start-up: a later request (after the secret is
      // added or a new version rolls out) must get a fresh attempt instead of
      // replaying this rejection for the life of the isolate.
      app = undefined;
      if (error instanceof ConfigError) {
        // Names only, never values: shows whether the binding reached this
        // worker at all (wrong name, wrong worker, or not yet deployed).
        const seen = Object.keys(env ?? {}).sort().join(", ") || "(none)";
        return new Response(
          `Configuration error: ${error.message}\nBindings visible to this worker: ${seen}\n`,
          { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      throw error;
    }
  },
};
