import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { scrapeWithProfile } from "../index.js";
import type { JsonArray, ParsedReview, ScrapeResult, Scraper } from "../types.js";
import { TtlCache } from "./cache.js";

const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_MAX_PAGES = 10;
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_CACHE_MAX_ENTRIES = 200;
const DEFAULT_RATE_LIMIT_MAX = 30;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export interface ApiConfig {
  /** Required secret key used to authenticate requests (`X-API-Key` or `Authorization: Bearer`). */
  apiKey: string;
  /** Maximum number of pages allowed per request (default: 10). */
  maxPages?: number;
  /** Cache TTL in milliseconds (default: 6 hours). Set to 0 to disable. */
  cacheTtlMs?: number;
  /** Maximum cached entries (default: 200). */
  cacheMaxEntries?: number;
  /** Max requests allowed per rate-limit window (default: 30). */
  rateLimitMax?: number;
  /** Rate-limit window duration in milliseconds (default: 60s). */
  rateLimitWindowMs?: number;
  /** Optional list of allowed CORS origins. Empty by default (server-to-server only). */
  allowedOrigins?: string[];
  /** Optional proxy URL passed to the scraper. */
  proxyUrl?: string;
  /** Whether to ignore TLS errors on the proxy. */
  ignoreTls?: boolean;
  /** Injectable scraper function for testing (reviews only; profile defaults to null). */
  scrape?: (options: Scraper) => Promise<ParsedReview[] | JsonArray>;
  /** Injectable scraper function returning both place profile and reviews. */
  scrapeWithProfile?: (options: Scraper) => Promise<ScrapeResult>;
}

interface ReviewRequestParams {
  url: string;
  sort_type: string;
  pages: number;
  clean: boolean;
  refresh: boolean;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Constant-time API key comparison using SHA-256 digests so key length never leaks.
 */
export function verifyApiKey(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function extractApiKey(req: IncomingMessage): string | undefined {
  const headerKey = req.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey.length > 0) {
    return headerKey;
  }
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return undefined;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    ...extraHeaders,
  });
  res.end(payload);
}

function applyCors(req: IncomingMessage, res: ServerResponse, allowedOrigins: Set<string>): boolean {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-API-Key, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    return true;
  }
  return false;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.from(chunk as Buffer | string);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    throw new HttpError(400, "Request body is required");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }

  return parsed as Record<string, unknown>;
}

function parseBoolParam(raw: unknown, defaultValue: boolean, fieldName: string): boolean {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  if (typeof raw === "boolean") return raw;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new HttpError(400, `Invalid '${fieldName}' value: expected boolean`);
}

function parsePagesParam(raw: unknown, maxPages: number): number {
  if (raw === undefined || raw === null || raw === "") return 1;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > maxPages) {
    throw new HttpError(400, `Invalid 'pages' value: must be an integer between 1 and ${maxPages}`);
  }
  return num;
}

function parseReviewParams(input: Record<string, unknown>, maxPages: number): ReviewRequestParams {
  if (typeof input.url !== "string" || input.url.trim().length === 0) {
    throw new HttpError(400, "Missing required 'url' parameter");
  }

  const sortType =
    input.sort_type === undefined || input.sort_type === null || input.sort_type === ""
      ? "relevant"
      : input.sort_type;
  if (typeof sortType !== "string") {
    throw new HttpError(400, "Invalid 'sort_type' value: expected string");
  }

  return {
    url: input.url.trim(),
    sort_type: sortType,
    pages: parsePagesParam(input.pages, maxPages),
    clean: parseBoolParam(input.clean, true, "clean"),
    refresh: parseBoolParam(input.refresh, false, "refresh"),
  };
}

/**
 * Create a private HTTP API server wrapping the Google Maps review scraper.
 * Enforces API key authentication, rate limiting, page caps, and LRU/TTL caching.
 */
export function createApiServer(config: ApiConfig): Server {
  if (!config.apiKey || config.apiKey.trim().length === 0) {
    throw new Error("API_KEY must be a non-empty string");
  }

  const maxPages = config.maxPages ?? DEFAULT_MAX_PAGES;
  const cache = new TtlCache<ScrapeResult>(
    config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
    config.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
  );
  const rateLimitMax = config.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX;
  const rateLimitWindowMs = config.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const allowedOrigins = new Set(config.allowedOrigins ?? []);
  const scrapeFn: (options: Scraper) => Promise<ScrapeResult> =
    config.scrapeWithProfile ??
    (config.scrape
      ? async options => ({ profile: null, reviews: await config.scrape!(options) })
      : scrapeWithProfile);

  let windowStart = Date.now();
  let windowCount = 0;

  function checkRateLimit(): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    if (now - windowStart >= rateLimitWindowMs) {
      windowStart = now;
      windowCount = 0;
    }
    windowCount += 1;
    if (windowCount > rateLimitMax) {
      const retryAfterSec = Math.max(1, Math.ceil((windowStart + rateLimitWindowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applyCors(req, res, allowedOrigins);

    const method = req.method!;
    const parsedUrl = new URL(req.url!, "http://localhost");
    const pathname = parsedUrl.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname === "/health") {
      if (method !== "GET") {
        sendJson(res, 405, { success: false, error: "Method not allowed" });
        return;
      }
      sendJson(res, 200, { status: "ok" });
      return;
    }

    if (pathname !== "/api/v1/reviews" && pathname !== "/api/v1/cache") {
      sendJson(res, 404, { success: false, error: "Not found" });
      return;
    }

    if (!verifyApiKey(extractApiKey(req), config.apiKey)) {
      sendJson(res, 401, { success: false, error: "Unauthorized" });
      return;
    }

    const rate = checkRateLimit();
    if (!rate.allowed) {
      sendJson(
        res,
        429,
        { success: false, error: "Too many requests" },
        { "Retry-After": String(rate.retryAfterSec) },
      );
      return;
    }

    if (pathname === "/api/v1/cache") {
      if (method !== "DELETE") {
        sendJson(res, 405, { success: false, error: "Method not allowed" });
        return;
      }
      cache.clear();
      sendJson(res, 200, { success: true, message: "Cache cleared" });
      return;
    }

    // /api/v1/reviews
    let input: Record<string, unknown>;
    if (method === "POST") {
      input = await readJsonBody(req);
    } else if (method === "GET") {
      input = Object.fromEntries(parsedUrl.searchParams.entries());
    } else {
      sendJson(res, 405, { success: false, error: "Method not allowed" });
      return;
    }

    const params = parseReviewParams(input, maxPages);
    const cacheKey = JSON.stringify([params.url, params.sort_type, params.pages, params.clean]);

    if (!params.refresh) {
      const cached = cache.get(cacheKey);
      if (cached !== undefined) {
        sendJson(
          res,
          200,
          {
            success: true,
            cached: true,
            count: cached.reviews.length,
            profile: cached.profile,
            data: cached.reviews,
          },
          { "X-Cache": "HIT" },
        );
        return;
      }
    }

    try {
      const result = await scrapeFn({
        url: params.url,
        sort_type: params.sort_type,
        pages: params.pages,
        clean: params.clean,
        ...(config.proxyUrl
          ? { proxy: { proxyUrl: config.proxyUrl, ignoreTls: config.ignoreTls ?? false } }
          : {}),
      });
      cache.set(cacheKey, result);
      sendJson(
        res,
        200,
        {
          success: true,
          cached: false,
          count: result.reviews.length,
          profile: result.profile,
          data: result.reviews,
        },
        { "X-Cache": "MISS" },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isValidationError = /Scraper Error: Invalid /.test(message);
      sendJson(res, isValidationError ? 400 : 502, { success: false, error: message });
    }
  }

  return createServer((req, res) => {
    handleRequest(req, res).catch((err: unknown) => {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { success: false, error: err.message });
        return;
      }
      sendJson(res, 500, { success: false, error: "Internal server error" });
    });
  });
}
