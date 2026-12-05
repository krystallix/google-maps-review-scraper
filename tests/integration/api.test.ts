import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiServer, verifyApiKey } from "../../src/api/app.js";
import { loadConfigFromEnv, startServer } from "../../src/server.js";

const SECRET = "test-secret-api-key-12345";
const servers: Server[] = [];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  vi.useRealTimers();
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>(resolve => s.close(() => resolve()));
  }
});

describe("verifyApiKey", () => {
  it("matches identical keys and rejects missing or mismatched keys", () => {
    expect(verifyApiKey(SECRET, SECRET)).toBe(true);
    expect(verifyApiKey("wrong", SECRET)).toBe(false);
    expect(verifyApiKey(undefined, SECRET)).toBe(false);
    expect(verifyApiKey("", SECRET)).toBe(false);
  });
});

describe("createApiServer", () => {
  it("refuses to create a server without an API key", () => {
    expect(() => createApiServer({ apiKey: "" })).toThrow(/API_KEY/);
    expect(() => createApiServer({ apiKey: "   " })).toThrow(/API_KEY/);
  });

  it("serves GET /health without auth and rejects non-GET on /health", async () => {
    const base = await listen(createApiServer({ apiKey: SECRET }));

    const okRes = await fetch(`${base}/health`);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ status: "ok" });
    expect(okRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    const postRes = await fetch(`${base}/health`, { method: "POST" });
    expect(postRes.status).toBe(405);
  });

  it("returns 404 for unknown paths and 204 for OPTIONS", async () => {
    const base = await listen(
      createApiServer({ apiKey: SECRET, allowedOrigins: ["https://my-app.vercel.app"] }),
    );

    const optRes = await fetch(`${base}/api/v1/reviews`, {
      method: "OPTIONS",
      headers: { Origin: "https://my-app.vercel.app" },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("https://my-app.vercel.app");

    const notFound = await fetch(`${base}/does-not-exist`);
    expect(notFound.status).toBe(404);
  });

  it("rejects missing or invalid API key on protected routes", async () => {
    const base = await listen(createApiServer({ apiKey: SECRET }));

    const noKey = await fetch(`${base}/api/v1/reviews?url=https://share.google/x`);
    expect(noKey.status).toBe(401);

    const badKey = await fetch(`${base}/api/v1/reviews?url=https://share.google/x`, {
      headers: { "X-API-Key": "wrong" },
    });
    expect(badKey.status).toBe(401);

    const emptyBearer = await fetch(`${base}/api/v1/reviews?url=https://share.google/x`, {
      headers: { Authorization: "Bearer   " },
    });
    expect(emptyBearer.status).toBe(401);
  });

  it("supports X-API-Key and Authorization Bearer, caches results, refreshes, and clears cache", async () => {
    const scrape = vi.fn().mockResolvedValue([{ review_id: "r1" }]);
    const base = await listen(
      createApiServer({ apiKey: SECRET, scrape, proxyUrl: "http://proxy:8080", ignoreTls: true }),
    );

    // 1. POST (MISS) with X-API-Key
    const first = await fetch(`${base}/api/v1/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": SECRET },
      body: JSON.stringify({ url: "https://share.google/abc", sort_type: "newest", pages: 2, clean: true }),
    });
    expect(first.status).toBe(200);
    expect(first.headers.get("x-cache")).toBe("MISS");
    expect(await first.json()).toEqual({
      success: true,
      cached: false,
      count: 1,
      profile: null,
      data: [{ review_id: "r1" }],
    });
    expect(scrape).toHaveBeenCalledWith({
      url: "https://share.google/abc",
      sort_type: "newest",
      pages: 2,
      clean: true,
      proxy: { proxyUrl: "http://proxy:8080", ignoreTls: true },
    });

    // 2. GET same params (HIT) with Authorization: Bearer
    const second = await fetch(
      `${base}/api/v1/reviews?url=${encodeURIComponent("https://share.google/abc")}&sort_type=newest&pages=2&clean=true`,
      { headers: { Authorization: `Bearer ${SECRET}` } },
    );
    expect(second.status).toBe(200);
    expect(second.headers.get("x-cache")).toBe("HIT");
    expect(await second.json()).toMatchObject({ success: true, cached: true, count: 1 });
    expect(scrape).toHaveBeenCalledTimes(1);

    // 3. Bypass cache with refresh=true
    const refreshed = await fetch(
      `${base}/api/v1/reviews?url=${encodeURIComponent("https://share.google/abc")}&sort_type=newest&pages=2&clean=true&refresh=true`,
      { headers: { "X-API-Key": SECRET } },
    );
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.get("x-cache")).toBe("MISS");
    expect(scrape).toHaveBeenCalledTimes(2);

    // 4. DELETE /api/v1/cache clears cache
    const clearBadMethod = await fetch(`${base}/api/v1/cache`, {
      method: "GET",
      headers: { "X-API-Key": SECRET },
    });
    expect(clearBadMethod.status).toBe(405);

    const cleared = await fetch(`${base}/api/v1/cache`, {
      method: "DELETE",
      headers: { "X-API-Key": SECRET },
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ success: true, message: "Cache cleared" });

    // 5. After clear, next call is MISS again
    const afterClear = await fetch(
      `${base}/api/v1/reviews?url=${encodeURIComponent("https://share.google/abc")}&sort_type=newest&pages=2&clean=false`,
      { headers: { "X-API-Key": SECRET } },
    );
    expect(afterClear.status).toBe(200);
    expect(afterClear.headers.get("x-cache")).toBe("MISS");
    expect(scrape).toHaveBeenCalledTimes(3);
  });

  it("returns place profile metadata alongside reviews on MISS and HIT", async () => {
    const mockProfile = {
      name: "Siswanto Aki",
      avatar_url: "https://lh4.googleusercontent.com/avatar.jpg",
      cover_photo_url: null,
      description: "Layanan antar 24 jam",
      rating: 5,
      reviews_count: 4,
      categories: ["Auto parts store"],
      address: "Kanggotan No.21",
      neighborhood: "Kanggotan, Pleret",
      region: "Bantul Regency",
      country_code: "ID",
      timezone: "Asia/Jakarta",
      coordinates: { lat: -7.86, lng: 110.39 },
      website: "http://akimobiljogja.com/",
      phone: "0882-2796-8449",
      phone_international: "+62 882-2796-8449",
      open_status: "Open 24 hours",
      opening_hours: [{ day: "Saturday", hours: ["Open 24 hours"] }],
      place_id: "ChIJ4Y6sGfVXei4RS0YAHFTMA-I",
      hex_id: "0x2e7a57f519ac8ee1:0xe203cc541c00464b",
      kgmid: "/g/11rzwv0y_t",
      maps_url: "https://www.google.com/maps/place/Siswanto+Aki",
    };
    const scrapeWithProfile = vi.fn().mockResolvedValue({
      profile: mockProfile,
      reviews: [{ review_id: "r1" }],
    });
    const base = await listen(createApiServer({ apiKey: SECRET, scrapeWithProfile }));

    const first = await fetch(`${base}/api/v1/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": SECRET },
      body: JSON.stringify({ url: "https://share.google/xyz" }),
    });
    expect(first.status).toBe(200);
    expect(first.headers.get("x-cache")).toBe("MISS");
    expect(await first.json()).toEqual({
      success: true,
      cached: false,
      count: 1,
      profile: mockProfile,
      data: [{ review_id: "r1" }],
    });

    const second = await fetch(`${base}/api/v1/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": SECRET },
      body: JSON.stringify({ url: "https://share.google/xyz" }),
    });
    expect(second.status).toBe(200);
    expect(second.headers.get("x-cache")).toBe("HIT");
    expect(await second.json()).toEqual({
      success: true,
      cached: true,
      count: 1,
      profile: mockProfile,
      data: [{ review_id: "r1" }],
    });
    expect(scrapeWithProfile).toHaveBeenCalledTimes(1);
  });

  it("validates request methods, body, and parameters", async () => {
    const scrape = vi.fn().mockResolvedValue([]);
    const base = await listen(createApiServer({ apiKey: SECRET, maxPages: 5, scrape }));
    const headers = { "X-API-Key": SECRET, "Content-Type": "application/json" };

    // Unsupported method
    expect((await fetch(`${base}/api/v1/reviews`, { method: "PUT", headers })).status).toBe(405);

    // Empty body
    expect((await fetch(`${base}/api/v1/reviews`, { method: "POST", headers, body: "" })).status).toBe(400);

    // Invalid JSON
    expect((await fetch(`${base}/api/v1/reviews`, { method: "POST", headers, body: "{bad" })).status).toBe(400);

    // Non-object JSON
    expect((await fetch(`${base}/api/v1/reviews`, { method: "POST", headers, body: "[]" })).status).toBe(400);

    // Body too large (>16KB)
    const huge = JSON.stringify({ url: "https://google.com/" + "a".repeat(20_000) });
    expect((await fetch(`${base}/api/v1/reviews`, { method: "POST", headers, body: huge })).status).toBe(413);

    // Missing url
    expect((await fetch(`${base}/api/v1/reviews`, { method: "POST", headers, body: "{}" })).status).toBe(400);

    // Non-string sort_type
    expect(
      (await fetch(`${base}/api/v1/reviews`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url: "https://google.com/maps", sort_type: 123 }),
      })).status,
    ).toBe(400);

    // Pages out of range
    expect(
      (await fetch(`${base}/api/v1/reviews`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url: "https://google.com/maps", pages: 99 }),
      })).status,
    ).toBe(400);

    // Invalid boolean
    expect(
      (await fetch(`${base}/api/v1/reviews`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url: "https://google.com/maps", clean: "maybe" }),
      })).status,
    ).toBe(400);

    // Defaults (pages=1, sort_type=relevant, clean=true)
    const ok = await fetch(`${base}/api/v1/reviews`, {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://google.com/maps" }),
    });
    expect(ok.status).toBe(200);
    expect(scrape).toHaveBeenCalledWith({
      url: "https://google.com/maps",
      sort_type: "relevant",
      pages: 1,
      clean: true,
    });
  });

  it("maps scraper validation errors to 400 and upstream errors to 502", async () => {
    const scrape = vi
      .fn()
      .mockRejectedValueOnce(new Error("Scraper Error: Invalid URL"))
      .mockRejectedValueOnce(new Error("Scraper Error: Failed to fetch: 500"))
      .mockRejectedValueOnce("raw string failure");
    const base = await listen(createApiServer({ apiKey: SECRET, scrape }));
    const headers = { "X-API-Key": SECRET };

    const r1 = await fetch(`${base}/api/v1/reviews?url=https://google.com/1`, { headers });
    expect(r1.status).toBe(400);

    const r2 = await fetch(`${base}/api/v1/reviews?url=https://google.com/2`, { headers });
    expect(r2.status).toBe(502);

    const r3 = await fetch(`${base}/api/v1/reviews?url=https://google.com/3`, { headers });
    expect(r3.status).toBe(502);
  });

  it("enforces rate limiting and resets after the window", async () => {
    vi.useFakeTimers();
    const scrape = vi.fn().mockResolvedValue([]);
    const base = await listen(
      createApiServer({ apiKey: SECRET, rateLimitMax: 1, rateLimitWindowMs: 5_000, scrape }),
    );
    const headers = { "X-API-Key": SECRET };

    const first = await fetch(`${base}/api/v1/reviews?url=https://google.com/a`, { headers });
    expect(first.status).toBe(200);

    const limited = await fetch(`${base}/api/v1/reviews?url=https://google.com/a`, { headers });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    vi.advanceTimersByTime(5_001);
    const afterReset = await fetch(`${base}/api/v1/reviews?url=https://google.com/a`, { headers });
    expect(afterReset.status).toBe(200);
  });

  it("returns 500 on unexpected internal errors and handles proxy without ignoreTls", async () => {
    const scrape = vi.fn().mockResolvedValue([]);
    const server = createApiServer({ apiKey: SECRET, proxyUrl: "http://proxy:8080", scrape });
    const base = await listen(server);
    const res = await fetch(`${base}/api/v1/reviews?url=https://google.com/p`, {
      headers: { "X-API-Key": SECRET },
    });
    expect(res.status).toBe(200);
    expect(scrape).toHaveBeenCalledWith({
      url: "https://google.com/p",
      sort_type: "relevant",
      pages: 1,
      clean: true,
      proxy: { proxyUrl: "http://proxy:8080", ignoreTls: false },
    });

    // Trigger an unexpected stream error to exercise the 500 handler
    const badReq = {
      method: "POST",
      url: "/api/v1/reviews",
      headers: { "x-api-key": SECRET },
      async *[Symbol.asyncIterator]() {
        throw new Error("stream exploded");
      },
    };
    const responseStatus = await new Promise<number>(resolve => {
      const fakeRes = {
        setHeader: vi.fn(),
        writeHead: vi.fn((status: number) => {
          resolve(status);
        }),
        end: vi.fn(),
      };
      server.emit("request", badReq as never, fakeRes as never);
    });
    expect(responseStatus).toBe(500);
  });
});

describe("server env config & startup", () => {
  it("loads defaults and optional env variables", () => {
    expect(() => loadConfigFromEnv({})).toThrow(/Missing required environment variable: API_KEY/);
    expect(() => loadConfigFromEnv({ API_KEY: SECRET, PORT: "abc" })).toThrow(/Invalid environment variable PORT/);

    expect(loadConfigFromEnv({ API_KEY: SECRET })).toEqual({
      apiKey: SECRET,
      host: "127.0.0.1",
      port: 3000,
    });

    expect(
      loadConfigFromEnv({
        API_KEY: SECRET,
        HOST: "0.0.0.0",
        PORT: "8080",
        MAX_PAGES: "5",
        CACHE_TTL_MS: "1000",
        CACHE_MAX_ENTRIES: "50",
        RATE_LIMIT_MAX: "10",
        RATE_LIMIT_WINDOW_MS: "30000",
        ALLOWED_ORIGINS: "https://a.com, https://b.com",
        PROXY_URL: "http://proxy:8080",
        PROXY_IGNORE_TLS: "true",
      }),
    ).toEqual({
      apiKey: SECRET,
      host: "0.0.0.0",
      port: 8080,
      maxPages: 5,
      cacheTtlMs: 1000,
      cacheMaxEntries: 50,
      rateLimitMax: 10,
      rateLimitWindowMs: 30000,
      allowedOrigins: ["https://a.com", "https://b.com"],
      proxyUrl: "http://proxy:8080",
      ignoreTls: true,
    });
  });

  it("starts and stops cleanly via startServer", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const server = await startServer({ API_KEY: SECRET, HOST: "127.0.0.1", PORT: "0" });
      servers.push(server);
      const addr = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${addr.port}/health`);
      expect(res.status).toBe(200);
      expect(logSpy).toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });
});
