import type { Impit } from "impit";
import { getPath, stringOrNull } from "./sharedParser.js";
import type { PlaceOpeningHoursEntry, PlaceProfile } from "./types.js";

function numberOrNull(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseCategories(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function parseOpeningHours(raw: unknown): PlaceOpeningHoursEntry[] | null {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const entries: PlaceOpeningHoursEntry[] = [];
    for (const item of raw) {
        if (!Array.isArray(item)) continue;
        const day = stringOrNull(item[0]);
        const slotsRaw = item[3];
        if (!day || !Array.isArray(slotsRaw)) continue;
        const hours = slotsRaw
            .map(slot => (Array.isArray(slot) ? stringOrNull(slot[0]) : null))
            .filter((h): h is string => h !== null);
        if (hours.length > 0) {
            entries.push({ day, hours });
        }
    }
    return entries.length > 0 ? entries : null;
}

/**
 * Build the Google Maps place preview URL for a given Place ID.
 *
 * @param placeId - Hex or ChIJ Google Place ID.
 * @returns The Google Maps preview endpoint URL.
 */
export function getPlaceProfileUrl(placeId: string): string {
    const pb = `!1m17!1s${encodeURIComponent(placeId)}!3m12!1m3!1d1000!2d0!3d0!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!4m2!3d0!4d0!12m4!2m3!1i360!2i120!4i8`;
    return `https://www.google.com/maps/preview/place?authuser=0&hl=en&pb=${pb}`;
}

/**
 * Parse a raw Google Maps `/maps/preview/place` JSON response into a structured `PlaceProfile`.
 *
 * @param raw - The JSON-parsed response payload.
 * @returns A `PlaceProfile` object, or `null` if no valid place data is present.
 */
export function parsePlaceProfile(raw: unknown): PlaceProfile | null {
    const p = getPath(raw, [6]);
    if (!Array.isArray(p) || p.length === 0) return null;

    const name = stringOrNull(p[11]);
    const placeId = stringOrNull(p[78]);
    const hexId = stringOrNull(p[10]);

    if (!name && !placeId && !hexId) return null;

    const lat = numberOrNull(getPath(p, [9, 2]));
    const lng = numberOrNull(getPath(p, [9, 3]));
    const coordinates = lat !== null && lng !== null ? { lat, lng } : null;

    const rawMapsUrl = stringOrNull(p[42]);
    const mapsUrl = rawMapsUrl ? rawMapsUrl.replace("/maps/preview/place/", "/maps/place/") : null;

    return {
        name,
        avatar_url: stringOrNull(p[157]),
        cover_photo_url: stringOrNull(getPath(p, [37, 0, 0, 6, 0])),
        description: stringOrNull(getPath(p, [154, 0, 0])),
        rating: numberOrNull(getPath(p, [4, 7])),
        reviews_count: numberOrNull(getPath(p, [4, 8])),
        categories: parseCategories(p[13]),
        address: stringOrNull(p[39]) ?? stringOrNull(p[18]),
        neighborhood: stringOrNull(p[14]),
        region: stringOrNull(p[166]),
        country_code: stringOrNull(p[243]),
        timezone: stringOrNull(p[30]),
        coordinates,
        website: stringOrNull(getPath(p, [7, 0])),
        phone: stringOrNull(getPath(p, [178, 0, 0])),
        phone_international: stringOrNull(getPath(p, [178, 0, 1, 1, 0])),
        open_status: stringOrNull(getPath(p, [203, 1, 4, 0])),
        opening_hours: parseOpeningHours(getPath(p, [203, 0])),
        place_id: placeId,
        hex_id: hexId,
        kgmid: stringOrNull(p[89]),
        maps_url: mapsUrl,
    };
}

/**
 * Fetch and parse place profile metadata from Google Maps.
 * Returns `null` on failure so review scraping can still succeed independently.
 */
export async function fetchPlaceProfile({
    placeId,
    client,
}: {
    placeId: string;
    client: Impit;
}): Promise<PlaceProfile | null> {
    try {
        const res = await client.fetch(getPlaceProfileUrl(placeId));
        if (!res.ok) return null;

        const text = await res.text();
        const parts = text.split(")]}'");
        const rawJson = parts.length > 1 ? parts[1] : parts[0];
        if (!rawJson) return null;

        const parsed: unknown = JSON.parse(rawJson);
        return parsePlaceProfile(parsed);
    } catch {
        return null;
    }
}
