# Private API Server Documentation

This project includes a lightweight, zero-dependency HTTP API server designed for **private self-hosting** (for example, on an Oracle Cloud VPS) behind a reverse proxy, while your frontend runs on Vercel or another platform.

## Security & Privacy Defaults

- **Fail-closed authentication**: The server **refuses to start** if `API_KEY` is missing or empty.
- **Constant-time key check**: API keys are verified using SHA-256 + `crypto.timingSafeEqual` to prevent timing attacks.
- **Loopback bind by default**: Listens on `127.0.0.1:3000` by default so it is never accidentally exposed to the public internet without a reverse proxy or tunnel.
- **Non-indexable**: Every response sets `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff`.
- **CORS disabled by default**: Intended for server-to-server calls (e.g. Vercel Route Handler → VPS API) so your `API_KEY` is never exposed in browser code.
- **Abuse protection**: Built-in rate limiting, request body size cap (16 KB), and `MAX_PAGES` limit.

---

## Quick Start

1. Install dependencies and build:

```bash
pnpm install
pnpm run build
```

2. Create a `.env` file from `.env.example` and generate a strong `API_KEY`:

```bash
cp .env.example .env
openssl rand -hex 32
```

Put the generated value into `API_KEY` in `.env` (`.env` is gitignored and must never be committed).

3. Start the API server:

```bash
pnpm run start:api
```

---

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `API_KEY` | **Yes** | — | Secret key required on all `/api/v1/*` endpoints (`X-API-Key` or `Authorization: Bearer`). |
| `HOST` | No | `127.0.0.1` | Bind host. Keep `127.0.0.1` when behind Nginx/Caddy/Cloudflare Tunnel. |
| `PORT` | No | `3000` | Port to listen on. |
| `MAX_PAGES` | No | `10` | Maximum `pages` value allowed per request (each page yields ~10 reviews). |
| `CACHE_TTL_MS` | No | `21600000` | In-memory cache TTL in ms (default: 6 hours). Set to `0` to disable caching. |
| `CACHE_MAX_ENTRIES` | No | `200` | Maximum number of cached queries (LRU eviction). |
| `RATE_LIMIT_MAX` | No | `30` | Maximum authenticated requests per rate-limit window. |
| `RATE_LIMIT_WINDOW_MS` | No | `60000` | Rate-limit window length in ms (default: 1 minute). |
| `ALLOWED_ORIGINS` | No | *(empty)* | Comma-separated CORS origins (leave empty for server-to-server only). |
| `PROXY_URL` | No | — | Optional HTTP proxy URL for outbound Google requests. |
| `PROXY_IGNORE_TLS` | No | `false` | Set `"true"` to ignore TLS errors when using `PROXY_URL`. |

---

## Authentication

Send your `API_KEY` on every `/api/v1/*` request using either header:

- `X-API-Key: <your-api-key>`
- `Authorization: Bearer <your-api-key>`

Missing or invalid keys return `401 Unauthorized`.

---

## Endpoints

### `GET /health`

Minimal health check for systemd, Docker, or reverse proxies (no authentication required, exposes no internal details).

**Response (`200 OK`):**
```json
{ "status": "ok" }
```

---

### `POST /api/v1/reviews`

Scrape reviews for a Google Maps URL. Supports full place URLs as well as Google short links (`share.google`, `maps.app.goo.gl`, `goo.gl`).

**Request Body (JSON):**

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `url` | `string` | **Yes** | — | Google Maps place URL or short link (`share.google`, `maps.app.goo.gl`, `goo.gl`). |
| `sort_type` | `string` | No | `"relevant"` | One of `"relevant"`, `"newest"`, `"highest_rating"`, `"lowest_rating"`. |
| `pages` | `number` | No | `1` | Integer between `1` and `MAX_PAGES`. |
| `clean` | `boolean` | No | `true` | `true` for structured `ParsedReview[]`, `false` for raw BOQ JSON. |
| `refresh` | `boolean` | No | `false` | Set `true` to bypass the cache and fetch fresh reviews. |

**Example (`curl`):**
```bash
curl -X POST http://127.0.0.1:3000/api/v1/reviews \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $API_KEY" \
  -d '{
    "url": "https://share.google/nlSUTFRzJJtcyl7Za",
    "sort_type": "newest",
    "pages": 1,
    "clean": true
  }'
```

**Response (`200 OK`):**
- Header `X-Cache: MISS` (fresh scrape) or `X-Cache: HIT` (served from cache).

```json
{
  "success": true,
  "cached": false,
  "count": 3,
  "profile": {
    "name": "Place Name",
    "avatar_url": "https://lh4.googleusercontent.com/.../photo.jpg",
    "cover_photo_url": "https://streetviewpixels-pa.googleapis.com/...",
    "description": "Business description",
    "rating": 5,
    "reviews_count": 4,
    "categories": ["Auto parts store"],
    "address": "Full street address",
    "neighborhood": "Neighborhood",
    "region": "City, Province",
    "country_code": "ID",
    "timezone": "Asia/Jakarta",
    "coordinates": { "lat": -7.8665511, "lng": 110.3946065 },
    "website": "https://example.com/",
    "phone": "0882-2796-8449",
    "phone_international": "+62 882-2796-8449",
    "open_status": "Open 24 hours",
    "opening_hours": [{ "day": "Monday", "hours": ["Open 24 hours"] }],
    "place_id": "ChIJ...",
    "hex_id": "0x...:0x...",
    "kgmid": "/g/...",
    "maps_url": "https://www.google.com/maps/place/..."
  },
  "data": [
    {
      "review_id": "ChdDSUhNMG9nS0VJQ0FnSUQyc2FQSjVBRRAB",
      "time": { "published": "1652812431408", "relative": "4 tahun lalu", "last_edited": null },
      "author": {
        "name": "Reviewer Name",
        "avatar_url": "https://lh3.googleusercontent.com/...",
        "profile_url": "https://lh3.googleusercontent.com/...",
        "url": "https://www.google.com/maps/contrib/.../reviews",
        "id": "101214340312329114321",
        "reviews_count": 71,
        "photos_count": 70,
        "is_local_guide": true
      },
      "review": {
        "rating": 5,
        "text": "Great service!",
        "language": "id",
        "likes": 0,
        "url": "https://www.google.com/maps/reviews/data=..."
      },
      "images": null,
      "source": "Google Local Search Panel",
      "response": null
    }
  ]
}
```

---

### `GET /api/v1/reviews`

Same functionality as `POST /api/v1/reviews`, using query parameters:

```bash
curl "http://127.0.0.1:3000/api/v1/reviews?url=https%3A%2F%2Fshare.google%2FnlSUTFRzJJtcyl7Za&pages=1&clean=true" \
  -H "Authorization: Bearer $API_KEY"
```

---

### `DELETE /api/v1/cache`

Clears the in-memory review cache.

```bash
curl -X DELETE http://127.0.0.1:3000/api/v1/cache \
  -H "X-API-Key: $API_KEY"
```

**Response (`200 OK`):**
```json
{ "success": true, "message": "Cache cleared" }
```

---

### Error Status Codes

| Status | Meaning |
| :--- | :--- |
| `400` | Invalid JSON body, missing/invalid parameters, or invalid Google Maps URL. |
| `401` | Missing or invalid `API_KEY`. |
| `404` | Unknown endpoint path. |
| `405` | HTTP method not allowed for this route. |
| `413` | Request body exceeds 16 KB. |
| `429` | Rate limit exceeded (check `Retry-After` header). |
| `502` | Upstream error while fetching from Google Maps. |

---

## Calling from Vercel (Keep `API_KEY` Secret)

Never put `API_KEY` in client-side code (`NEXT_PUBLIC_*`). Call your VPS API from a **Next.js Route Handler** (or Server Action) using server-only environment variables (`REVIEWS_API_URL` and `REVIEWS_API_KEY`):

```ts
// app/api/reviews/route.ts
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url");
  if (!url) {
    return NextResponse.json({ error: "Missing url" }, { status: 400 });
  }

  const res = await fetch(`${process.env.REVIEWS_API_URL}/api/v1/reviews`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": process.env.REVIEWS_API_KEY!,
    },
    body: JSON.stringify({ url, pages: 1, clean: true }),
    next: { revalidate: 3600 }, // Optional Vercel data cache (1 hour)
  });

  const payload = await res.json();
  return NextResponse.json(payload, { status: res.status });
}
```

---

## Deploying Privately on Oracle Cloud VPS

### 1. Run as a `systemd` Service

Create `/etc/systemd/system/reviews-api.service`:

```ini
[Unit]
Description=Private Google Maps Review Scraper API
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/google-maps-review-scraper
EnvironmentFile=/home/ubuntu/google-maps-review-scraper/.env
ExecStart=/usr/bin/node /home/ubuntu/google-maps-review-scraper/scripts/start-api.mjs
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Enable and start:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now reviews-api
sudo systemctl status reviews-api
```

### 2. Expose Securely over HTTPS (Never Expose Port 3000 Directly)

Keep `HOST=127.0.0.1` and do **not** open port `3000` in Oracle Cloud Security Lists / `ufw`. Choose one:

- **Option A — Caddy (automatic HTTPS):**
  ```caddy
  reviews-api.yourdomain.com {
      reverse_proxy 127.0.0.1:3000
  }
  ```
- **Option B — Cloudflare Tunnel (`cloudflared`):**
  Point a private subdomain to `http://127.0.0.1:3000` without opening any inbound ports on your Oracle Cloud VPS at all.
