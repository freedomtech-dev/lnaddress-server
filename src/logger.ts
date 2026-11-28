/**
 * Minimal structured logger: one JSON object per line on stdout/stderr, which
 * every host (systemd, Docker, Fly, Workers) collects without configuration.
 *
 * `LOG_LEVEL=OFF` writes nothing at all. Secrets are never passed to the
 * logger; callers run errors through `redactSecrets` first.
 */

import type { MiddlewareHandler } from "hono/types";
import { getPath } from "hono/utils/url";

const LEVELS = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40, OFF: 100 } as const;
export type LogLevel = keyof typeof LEVELS;

export function parseLogLevel(value: string | undefined): LogLevel {
  const upper = (value ?? "").trim().toUpperCase();
  if (upper === "WARNING") return "WARN";
  if (upper === "CRITICAL") return "ERROR";
  return upper in LEVELS ? (upper as LogLevel) : "INFO";
}

let threshold: number = LEVELS.INFO;

export function setLogLevel(level: LogLevel): void {
  threshold = LEVELS[level];
}

function write(level: Exclude<LogLevel, "OFF">, msg: string, args?: object) {
  if (LEVELS[level] < threshold) {
    return;
  }
  const line = JSON.stringify({
    level,
    datetime: new Date().toISOString(),
    msg,
    ...(args ?? {}),
  });
  if (level === "ERROR" || level === "WARN") {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (msg: string, args?: object) => write("DEBUG", msg, args),
  info: (msg: string, args?: object) => write("INFO", msg, args),
  warn: (msg: string, args?: object) => write("WARN", msg, args),
  error: (msg: string, args?: object) => write("ERROR", msg, args),
};

const ignorePaths = ["/ping", "/favicon.ico"];

/**
 * Sealed connections are public, but long; keep log lines readable by
 * shortening any oversized path segment.
 */
export function shortenPath(path: string): string {
  return path
    .split("/")
    .map((segment) => segment.length > 48 ? `${segment.slice(0, 8)}…` : segment)
    .join("/");
}

export const loggerMiddleware = (): MiddlewareHandler => {
  return async function (c, next) {
    const start = Date.now();
    await next();

    const path = getPath(c.req.raw);
    if (!ignorePaths.includes(path)) {
      logger.info(`${c.req.method} ${shortenPath(path)}`, {
        status: c.res.status,
        duration_ms: Date.now() - start,
      });
    }
  };
};
