import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApiServer, type ApiConfig } from "./api/app.js";

export interface ServerConfig extends ApiConfig {
  host: string;
  port: number;
}

function parseOptionalInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid environment variable ${name}: ${value}`);
  }
  return parsed;
}

/**
 * Parse and validate API server configuration from environment variables.
 * Fails closed when `API_KEY` is missing so the server cannot accidentally run open.
 */
export function loadConfigFromEnv(env: Record<string, string | undefined> = process.env): ServerConfig {
  const apiKey = env.API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Missing required environment variable: API_KEY");
  }

  const host = env.HOST?.trim() || "127.0.0.1";
  const port = parseOptionalInt(env.PORT, "PORT") ?? 3000;
  const maxPages = parseOptionalInt(env.MAX_PAGES, "MAX_PAGES");
  const cacheTtlMs = parseOptionalInt(env.CACHE_TTL_MS, "CACHE_TTL_MS");
  const cacheMaxEntries = parseOptionalInt(env.CACHE_MAX_ENTRIES, "CACHE_MAX_ENTRIES");
  const rateLimitMax = parseOptionalInt(env.RATE_LIMIT_MAX, "RATE_LIMIT_MAX");
  const rateLimitWindowMs = parseOptionalInt(env.RATE_LIMIT_WINDOW_MS, "RATE_LIMIT_WINDOW_MS");
  const allowedOrigins = env.ALLOWED_ORIGINS
    ? env.ALLOWED_ORIGINS.split(",").map(s => s.trim()).filter(Boolean)
    : undefined;
  const proxyUrl = env.PROXY_URL?.trim() || undefined;
  const ignoreTls = env.PROXY_IGNORE_TLS === "true";

  return {
    apiKey,
    host,
    port,
    ...(maxPages !== undefined ? { maxPages } : {}),
    ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
    ...(cacheMaxEntries !== undefined ? { cacheMaxEntries } : {}),
    ...(rateLimitMax !== undefined ? { rateLimitMax } : {}),
    ...(rateLimitWindowMs !== undefined ? { rateLimitWindowMs } : {}),
    ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
    ...(proxyUrl !== undefined ? { proxyUrl, ignoreTls } : {}),
  };
}

/**
 * Start the private review scraper API server using environment configuration.
 */
export function startServer(env: Record<string, string | undefined> = process.env): Promise<Server> {
  const config = loadConfigFromEnv(env);
  const server = createApiServer(config);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      const boundPort = (server.address() as AddressInfo).port;
      console.log(`Private review scraper API listening on http://${config.host}:${boundPort}`);
      resolve(server);
    });
  });
}
