/**
 * Runtime-neutral configuration.
 *
 * Nothing in the app reads the environment directly. Each entrypoint (Node,
 * Bun, Deno, Workers) hands its own env object to `loadConfig`, which is the
 * only place configuration is interpreted.
 *
 * Exactly one variable is required: `SECRET`.
 */

import { deriveKeys, type Keys } from "./crypto/keys.js";
import { type LogLevel, parseLogLevel } from "./logger.js";

export type Env = Record<string, string | undefined>;

export type Config = {
  keys: Keys;
  /**
   * This backend's public origin, baked into every published callback URL.
   * Optional: when unset, it is taken from the request (honouring
   * X-Forwarded-Proto / X-Forwarded-Host).
   */
  baseUrl?: string;
  port: number;
  sessionTtlMs: number;
  logLevel: LogLevel;
};

export class ConfigError extends Error {}

function normalizeBaseUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ConfigError(`BASE_URL is not a valid URL: ${trimmed}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError("BASE_URL must be an http(s) URL");
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

function positiveInt(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ConfigError(`${name} must be a positive integer`);
  }
  return parsed;
}

export async function loadConfig(env: Env): Promise<Config> {
  let keys: Keys;
  try {
    keys = await deriveKeys(env.SECRET);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }

  return {
    keys,
    baseUrl: normalizeBaseUrl(env.BASE_URL),
    port: positiveInt("PORT", env.PORT, 8080),
    sessionTtlMs: positiveInt("SESSION_TTL_HOURS", env.SESSION_TTL_HOURS, 12) *
      60 * 60 * 1000,
    logLevel: parseLogLevel(env.LOG_LEVEL),
  };
}

/**
 * The origin to put in published files and verify URLs: BASE_URL if set,
 * otherwise what the client addressed. Proxy headers are trusted here only
 * for building URLs shown to the operator or the payer — never for auth.
 */
export function publicOrigin(config: Config, request: Request): string {
  if (config.baseUrl) {
    return config.baseUrl;
  }
  const url = new URL(request.url);
  const proto = request.headers.get("X-Forwarded-Proto")?.split(",")[0]?.trim() ||
    url.protocol.replace(/:$/, "");
  const host = request.headers.get("X-Forwarded-Host")?.split(",")[0]?.trim() ||
    request.headers.get("Host") || url.host;
  return `${proto}://${host}`;
}

/** Cookies are Secure everywhere except plain-http local development. */
export function cookieSecure(request: Request): boolean {
  const host = new URL(request.url).hostname;
  return host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]";
}
