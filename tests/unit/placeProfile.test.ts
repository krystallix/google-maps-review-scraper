import { describe, expect, it, vi } from "vitest";
import type { Impit } from "impit";
import { fetchPlaceProfile, getPlaceProfileUrl, parsePlaceProfile } from "../../src/placeProfile.js";

function buildRawPlacePayload() {
  const p: unknown[] = new Array(250).fill(null);
  p[4] = [null, null, null, null, null, null, null, 4.9, 128];
  p[7] = ["https://example.com/", "example.com"];
  p[9] = [null, null, -7.8665511, 110.3946065];
  p[10] = "0x2e7a57f519ac8ee1:0xe203cc541c00464b";
  p[11] = "Sample Place";
  p[13] = ["Auto parts store", "Battery store"];
  p[14] = "Kanggotan, Pleret";
  p[18] = "Sample Place, Kanggotan No.21";
  p[30] = "Asia/Jakarta";
  p[37] = [
    [
      [
        "panoid-1",
        0,
        1,
        null,
        null,
        null,
        ["https://streetviewpixels-pa.googleapis.com/v1/thumbnail?panoid=panoid-1"],
      ],
    ],
  ];
  p[39] = "Kanggotan No.21, Bantul";
  p[42] = "https://www.google.com/maps/preview/place/Sample+Place/@-7.86,110.39";
  p[78] = "ChIJ4Y6sGfVXei4RS0YAHFTMA-I";
  p[89] = "/g/11rzwv0y_t";
  p[154] = [["Melayani jual dan tukar tambah aki"]];
  p[157] = "https://lh4.googleusercontent.com/avatar/photo.jpg";
  p[166] = "Bantul Regency, Special Region of Yogyakarta";
  p[178] = [["0882-2796-8449", [["0882-2796-8449", 1], ["+62 882-2796-8449", 2]]]];
  p[203] = [
    [
      ["Saturday", 6, [2026, 12, 5], [["Open 24 hours", [[], []]]], 0, 1],
      ["Sunday", 7, [2026, 12, 6], [["08:00–17:00", [[], []]]], 0, 1],
    ],
    [null, 0, 1, null, ["Open 24 hours"]],
  ];
  p[243] = "ID";

  const root: unknown[] = new Array(7).fill(null);
  root[6] = p;
  return root;
}

describe("placeProfile", () => {
  it("builds a valid Google Maps preview/place URL", () => {
    const url = getPlaceProfileUrl("0x2e7a:0xe203");
    expect(url).toContain("https://www.google.com/maps/preview/place?");
    expect(url).toContain(encodeURIComponent("0x2e7a:0xe203"));
  });

  it("parses complete place profile metadata including avatar, cover photo, hours, and contact info", () => {
    const profile = parsePlaceProfile(buildRawPlacePayload());
    expect(profile).toEqual({
      name: "Sample Place",
      avatar_url: "https://lh4.googleusercontent.com/avatar/photo.jpg",
      cover_photo_url: "https://streetviewpixels-pa.googleapis.com/v1/thumbnail?panoid=panoid-1",
      description: "Melayani jual dan tukar tambah aki",
      rating: 4.9,
      reviews_count: 128,
      categories: ["Auto parts store", "Battery store"],
      address: "Kanggotan No.21, Bantul",
      neighborhood: "Kanggotan, Pleret",
      region: "Bantul Regency, Special Region of Yogyakarta",
      country_code: "ID",
      timezone: "Asia/Jakarta",
      coordinates: { lat: -7.8665511, lng: 110.3946065 },
      website: "https://example.com/",
      phone: "0882-2796-8449",
      phone_international: "+62 882-2796-8449",
      open_status: "Open 24 hours",
      opening_hours: [
        { day: "Saturday", hours: ["Open 24 hours"] },
        { day: "Sunday", hours: ["08:00–17:00"] },
      ],
      place_id: "ChIJ4Y6sGfVXei4RS0YAHFTMA-I",
      hex_id: "0x2e7a57f519ac8ee1:0xe203cc541c00464b",
      kgmid: "/g/11rzwv0y_t",
      maps_url: "https://www.google.com/maps/place/Sample+Place/@-7.86,110.39",
    });
  });

  it("returns null for empty or invalid payloads", () => {
    expect(parsePlaceProfile(null)).toBeNull();
    expect(parsePlaceProfile([])).toBeNull();
    expect(parsePlaceProfile([null, null, null, null, null, null, []])).toBeNull();
  });

  it("fetches and strips XSSI prefix, and returns null gracefully on HTTP failure", async () => {
    const rawBody = `)]}'\n${JSON.stringify(buildRawPlacePayload())}`;
    const okClient = {
      fetch: vi.fn().mockResolvedValue({ ok: true, text: async () => rawBody }),
    } as unknown as Impit;

    const okProfile = await fetchPlaceProfile({ placeId: "0x1:0x2", client: okClient });
    expect(okProfile?.name).toBe("Sample Place");
    expect(okProfile?.avatar_url).toBe("https://lh4.googleusercontent.com/avatar/photo.jpg");

    const failClient = {
      fetch: vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    } as unknown as Impit;

    const failProfile = await fetchPlaceProfile({ placeId: "0x1:0x2", client: failClient });
    expect(failProfile).toBeNull();
  });
});
