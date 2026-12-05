import type { Impit } from "impit";
import getBoqUrl from "./boqEndpoint.js";
import boqParser from "./boqParser.js";
import { SortEnum, type FetchReviewsParams, type JsonArray, type PaginateReviewsParams, type ParsedReview, type Validate } from "./types.js";

const SHORT_LINK_HOSTS = new Set(["share.google", "maps.app.goo.gl", "goo.gl"]);
const MAP_SEARCH_PB = "!4m8!1m3!1d1000!2d0!3d0!3m2!1i1024!2i768!4f13.1!10b1";
const PLACE_ID_REGEX = /!1s([a-zA-Z0-9_:%-]+)(?=!|$|[?&#])/g;
const HEX_PLACE_ID_REGEX = /0x[1-9a-fA-F][0-9a-fA-F]*:0x[0-9a-fA-F]+/g;

/**
 * Validate scraper input parameters, throwing on invalid values.
 *
 * @param options           - The parameters to validate.
 * @param options.url       - The Google Maps URL (must be on `google.com` or a subdomain).
 * @param options.sort_type - Sort order name key that resolves to a numeric `SortEnum` value.
 * @param options.pages     - Number of pages (must be a number).
 * @param options.clean     - Whether to return parsed reviews (must be boolean).
 * @throws {Error} If any parameter is invalid.
 */
export function validateParams({ url, sort_type, pages, clean }: Validate) {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(`Invalid URL format: ${url}`);
  }

  // A trailing dot denotes the DNS root (e.g. "www.google.com."), so strip one
  // optional dot to treat fully-qualified hostnames the same as their normal form.
  const host = parsedUrl.hostname.replace(/\.$/, "");
  const isGoogleHost = host === "google.com" || host.endsWith(".google.com");
  if (!isGoogleHost && !SHORT_LINK_HOSTS.has(host)) {
    throw new Error(`Invalid host: ${host}`);
  }

  // Numeric TypeScript enums emit a reverse mapping, so `SortEnum` also has the
  // keys "1"-"4" whose values are the *name* strings. Resolving the value and
  // requiring a number rejects those reverse keys (and inherited keys) rather
  // than accepting mere key presence.
  const sortValue = SortEnum[sort_type as keyof typeof SortEnum];
  if (typeof sortValue !== "number") {
    const validSortTypes = Object.keys(SortEnum).filter((key) => Number.isNaN(Number(key)));
    throw new Error(`Invalid sort type: ${sort_type}. Expected: ${validSortTypes.join(", ")}`);
  }

  if (Number.isNaN(pages)) {
    throw new Error(`Invalid pages value: ${pages}`);
  }

  if (typeof clean !== "boolean") {
    throw new Error(`Invalid value for 'clean': ${clean}`);
  }
}

/**
 * Extract a Google Place ID (`!1s...!`) from a Google Maps URL.
 *
 * @param url - The URL string to inspect.
 * @returns The decoded Place ID, or `null` if none is present.
 */
export function extractPlaceId(url: string): string | null {
  const matches = [...url.matchAll(PLACE_ID_REGEX)];
  const raw = matches[1]?.[1] ?? matches[0]?.[1];
  return raw ? decodeURIComponent(raw) : null;
}

/**
 * Extract a hex Place ID (`0x...:0x...`) from a Google Maps search (`tbm=map`) response.
 * When a `kgmid` is provided and found in the payload, prefers the hex Place ID
 * immediately preceding it so multi-result searches resolve to the exact place.
 *
 * @param text  - The raw response body from the `tbm=map` search endpoint.
 * @param kgmid - Optional Knowledge Graph Machine ID (e.g. `/g/11rzwv0y_t`).
 * @returns The matched hex Place ID, or `null` if none is found.
 */
export function extractPlaceIdFromMapSearch(text: string, kgmid?: string | null): string | null {
  if (kgmid) {
    const kgIdx = text.indexOf(kgmid);
    if (kgIdx !== -1) {
      const before = [...text.slice(0, kgIdx).matchAll(HEX_PLACE_ID_REGEX)];
      const closest = before.at(-1)?.[0];
      if (closest) return closest;
    }
  }
  const match = text.match(HEX_PLACE_ID_REGEX);
  return match?.[0] ?? null;
}

/**
 * Resolve a Google Maps URL (including short links such as `share.google`,
 * `maps.app.goo.gl`, and `goo.gl`, or Google Search URLs with `q`/`kgmid`)
 * into a Place ID suitable for the BOQ reviews endpoint.
 *
 * @param url    - The input Google Maps or short URL.
 * @param client - The HTTP client used to follow redirects and resolve search queries.
 * @returns The resolved Place ID, or `null` if it cannot be determined.
 * @throws {Error} If an HTTP resolution request fails with a non-OK status.
 */
export async function resolvePlaceId(url: string, client: Impit): Promise<string | null> {
  const direct = extractPlaceId(url);
  if (direct) return direct;

  let parsed = new URL(url);
  const host = parsed.hostname.replace(/\.$/, "");

  if (SHORT_LINK_HOSTS.has(host)) {
    const res = await client.fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to resolve URL: ${res.status} ${res.statusText}`);
    }
    const fromRedirect = extractPlaceId(res.url);
    if (fromRedirect) return fromRedirect;
    parsed = new URL(res.url);
  }

  const query = parsed.searchParams.get("q");
  if (!query) return null;

  const kgmid = parsed.searchParams.get("kgmid");
  const searchUrl = `https://www.google.com/search?tbm=map&hl=en&pb=${MAP_SEARCH_PB}&q=${encodeURIComponent(query)}`;
  const mapRes = await client.fetch(searchUrl);
  if (!mapRes.ok) {
    throw new Error(`Failed to resolve place: ${mapRes.status} ${mapRes.statusText}`);
  }

  return extractPlaceIdFromMapSearch(await mapRes.text(), kgmid);
}

/**
 * Fetch a single page of raw reviews from the BOQ endpoint.
 *
 * @param options                 - The fetch parameters.
 * @param options.placeId         - The Google Place ID.
 * @param options.sortOrder       - Sort order enum value.
 * @param options.client          - The HTTP client to use.
 * @param options.paginationToken - Token for fetching the next page.
 * @returns The raw JSON array response.
 * @throws {Error} On fetch failure or invalid response format.
 */
export async function fetchReviews({ placeId, sortOrder, client, paginationToken = "" }: FetchReviewsParams): Promise<JsonArray> {
  const apiUrl = getBoqUrl({ placeId, sortOrder, paginationToken });
  const response = await client.fetch(apiUrl);

  if (!response.ok) {
    throw new Error(`Failed to fetch: ${response.status} ${response.statusText}`);
  }

  const textData = await response.text();

  const parts = textData.split(")]}'");
  const rawJson = parts.length > 1 ? parts[1] : parts[0];

  if (!rawJson) {
    throw new Error("No valid JSON data found in the response.");
  }

  const data: unknown = JSON.parse(rawJson);
  if (!Array.isArray(data)) {
    throw new Error("Invalid JSON data found in the response.");
  }

  return data as JsonArray;
}

/**
 * Extract the review array and pagination token from a raw BOQ response.
 *
 * @param data The raw JSON-parsed response.
 * @returns An object with `reviews` and `nextToken`, or `null` if extraction fails.
 */
export function extractPage(data: unknown): { reviews: JsonArray; nextToken: string } | null {
  if (!Array.isArray(data) || data.length < 2) return null;
  const payload = data[1];
  if (!Array.isArray(payload) || payload.length <= 10 || !payload[10]) return null;
  const node = payload[10];
  if (!Array.isArray(node) || node.length < 3 || !Array.isArray(node[2])) return null;
  return {
    reviews: node[2] as JsonArray,
    nextToken: node.length > 6 && typeof node[6] === "string" ? node[6] : "",
  };
}

/**
 * Fetch multiple pages of reviews, optionally parsing into structured objects.
 *
 * @param options           - Pagination parameters.
 * @param options.placeId   - The Google Place ID.
 * @param options.sortOrder - Sort order enum value.
 * @param options.pages     - Number of pages to fetch (`-1` for all).
 * @param options.clean     - When `true`, return parsed `ParsedReview` objects.
 * @param options.client    - The HTTP client to use.
 * @returns An array of raw review data or parsed `ParsedReview` objects.
 */
export async function paginateReviews({ placeId, sortOrder, pages, clean, client }: PaginateReviewsParams): Promise<ParsedReview[] | JsonArray> {
  const initialData = await fetchReviews({ placeId, sortOrder, client });
  const initial = extractPage(initialData);
  if (!initial) return [];

  let allReviews = [...initial.reviews];
  let nextToken = initial.nextToken;

  if (!nextToken || pages === 1) {
    return clean ? boqParser(allReviews) : allReviews;
  }

  const maxReviews = pages === -1 ? Infinity : pages * 10;

  while (nextToken && allReviews.length < maxReviews) {
    try {
      const data = await fetchReviews({ placeId, sortOrder, client, paginationToken: nextToken });
      const page = extractPage(data);
      if (!page) break;

      allReviews.push(...page.reviews);

      if (!page.nextToken || page.nextToken === nextToken) break;

      nextToken = page.nextToken;
    } catch (error) {
      console.error("Error fetching page:", error);
      break;
    }
  }

  if (pages !== -1 && allReviews.length > maxReviews) {
    allReviews = allReviews.slice(0, maxReviews);
  }

  return clean ? boqParser(allReviews) : allReviews;
}
