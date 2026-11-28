/**
 * Node.js entrypoint: `npm start` (after `npm run build`), Docker, install.sh.
 */

import { serve } from "@hono/node-server";
import { createApp } from "../app.js";
import { ConfigError, loadConfig } from "../config.js";
import { logger } from "../logger.js";

try {
  const config = await loadConfig(process.env);
  const app = createApp(config);
  serve({ fetch: app.fetch, port: config.port, hostname: process.env.HOST }, (info) => {
    logger.info("Server started", { port: info.port, runtime: "node" });
  });
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
