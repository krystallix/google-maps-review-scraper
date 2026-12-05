import type { Impit } from "impit";
import type { CookieJar } from "tough-cookie";

export enum SortEnum {
    "relevant" = 1,
    "newest" = 2,
    "highest_rating" = 3,
    "lowest_rating" = 4
}

export interface ParsedReview {
    review_id: string;
    time: { published: unknown | null; relative: string | null; last_edited: unknown | null };
    author: {
        name: string;
        avatar_url: string;
        profile_url: string;
        url: string;
        id: string;
        reviews_count: number | null;
        photos_count: number | null;
        is_local_guide: boolean;
    };
    review: {
        rating: number;
        text: string | null;
        language: string | null;
        likes: number;
        url: string | null;
    };
    images: Array<{
        id: string;
        url: string;
        size: { width: number; height: number };
        location: { friendly?: string; lat: number; long: number };
        caption: string | null;
    }> | null;
    source: string;
    response: { text: string | null; time: { published: unknown | null; last_edited: unknown | null } } | null;
}

type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonObject
    | JsonArray;

export type JsonArray = JsonValue[];

interface JsonObject {
    [key: string]: JsonValue;
};

export interface ProxyConfig {
    url: string | undefined,
    tls?: boolean
}

export interface HTTPClient {
    proxy: ProxyConfig
}

export interface RotateClientReturn {
    client: Impit,
    cookieJar: CookieJar
}

export interface RotateCookies {
    psid: string,
    psidts: string
}

export interface Validate {
    url: string,
    sort_type: string,
    pages: number,
    clean: boolean
}

export interface FetchReviewsParams {
    placeId: string;
    sortOrder: 1 | 2 | 3 | 4;
    client: Impit;
    paginationToken?: string;
}

export interface PaginateReviewsParams {
    placeId: string;
    sortOrder: 1 | 2 | 3 | 4;
    pages: number;
    clean: boolean;
    client: Impit;
}

export interface PlaceOpeningHoursEntry {
    day: string;
    hours: string[];
}

export interface PlaceProfile {
    name: string | null;
    avatar_url: string | null;
    cover_photo_url: string | null;
    description: string | null;
    rating: number | null;
    reviews_count: number | null;
    categories: string[];
    address: string | null;
    neighborhood: string | null;
    region: string | null;
    country_code: string | null;
    timezone: string | null;
    coordinates: { lat: number; lng: number } | null;
    website: string | null;
    phone: string | null;
    phone_international: string | null;
    open_status: string | null;
    opening_hours: PlaceOpeningHoursEntry[] | null;
    place_id: string | null;
    hex_id: string | null;
    kgmid: string | null;
    maps_url: string | null;
}

export interface ScrapeResult {
    profile: PlaceProfile | null;
    reviews: ParsedReview[] | JsonArray;
}

export interface Scraper {
    url: string;
    sort_type?: string;
    pages?: number;
    clean?: boolean;
    cookies?: Record<string, string> | undefined;
    proxy?: {
        proxyUrl?: string | undefined;
        ignoreTls?: boolean;
    }
}
