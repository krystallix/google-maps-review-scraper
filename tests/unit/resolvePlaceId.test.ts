import { describe, expect, it } from "vitest";
import {
  extractPlaceId,
  extractPlaceIdFromMapSearch,
  resolvePlaceId,
} from "../../src/utils.js";
import { asClient, clientOf, textResponse } from "../helpers/boq.js";

describe("extractPlaceId", () => {
  it("extracts a single place id", () => {
    expect(
      extractPlaceId("https://www.google.com/maps/place/x/data=!3m1!1s0xAAA:0xBBB!9z"),
    ).toBe("0xAAA:0xBBB");
  });

  it("prefers the second place id when two matches exist", () => {
    expect(
      extractPlaceId("https://www.google.com/maps/place/x/data=!4m2!1sFIRST!4m2!1sSECOND!9z"),
    ).toBe("SECOND");
  });

  it("supports URL-encoded colons and place ids at the end of the URL", () => {
    expect(
      extractPlaceId("https://www.google.com/maps/place/x/data=!3m1!1s0xAAA%3A0xBBB"),
    ).toBe("0xAAA:0xBBB");
    expect(
      extractPlaceId("https://www.google.com/maps/place/x/data=!3m1!1s0xAAA:0xBBB?entry=ttu"),
    ).toBe("0xAAA:0xBBB");
  });

  it("returns null when no place id is present", () => {
    expect(extractPlaceId("https://www.google.com/maps/place/x")).toBeNull();
  });
});

describe("extractPlaceIdFromMapSearch", () => {
  it("picks the hex place id immediately preceding the matching kgmid", () => {
    const body =
      '[["0x1111:0xaaaa","/g/first"],["0x2222:0xbbbb","/g/target"],["0x3333:0xcccc","/g/last"]]';
    expect(extractPlaceIdFromMapSearch(body, "/g/target")).toBe("0x2222:0xbbbb");
  });

  it("falls back to the first hex place id when kgmid is absent or not found", () => {
    const body = '[["0x0:0x1111"],["0x2222:0xbbbb","/g/other"]]';
    expect(extractPlaceIdFromMapSearch(body)).toBe("0x2222:0xbbbb");
    expect(extractPlaceIdFromMapSearch(body, "/g/missing")).toBe("0x2222:0xbbbb");
  });

  it("falls back to the first hex place id when no hex id precedes kgmid", () => {
    const body = '["/g/target",["0x2222:0xbbbb"]]';
    expect(extractPlaceIdFromMapSearch(body, "/g/target")).toBe("0x2222:0xbbbb");
  });

  it("returns null when no hex place id exists in the response", () => {
    expect(extractPlaceIdFromMapSearch('["0x0:0x1111","/g/target"]', "/g/target")).toBeNull();
  });
});

describe("resolvePlaceId", () => {
  it("returns the direct place id without making any HTTP request", async () => {
    const client = clientOf();
    const result = await resolvePlaceId(
      "https://www.google.com/maps/place/x/data=!3m1!1s0xAAA:0xBBB!9z",
      asClient(client),
    );
    expect(result).toBe("0xAAA:0xBBB");
    expect(client.fetch).not.toHaveBeenCalled();
  });

  it("resolves a short link that redirects directly to a full Maps URL", async () => {
    const client = clientOf(
      textResponse(
        "",
        true,
        "https://www.google.com/maps/place/Foo/data=!3m1!1s0xAAA:0xBBB!8m2",
      ),
    );
    const result = await resolvePlaceId("https://maps.app.goo.gl/xyz", asClient(client));
    expect(result).toBe("0xAAA:0xBBB");
    expect(client.fetch).toHaveBeenCalledTimes(1);
  });

  it("resolves a share.google link via redirect and tbm=map search", async () => {
    const client = clientOf(
      textResponse(
        "",
        true,
        "https://www.google.com/search?kgmid=/g/11rzwv0y_t&q=Test+Place",
      ),
      textResponse('[["0x2e7a57f519ac8ee1:0xe203cc541c00464b","/g/11rzwv0y_t"]]'),
    );
    const result = await resolvePlaceId("https://share.google/nlSUTFRzJJtcyl7Za", asClient(client));
    expect(result).toBe("0x2e7a57f519ac8ee1:0xe203cc541c00464b");
    expect(client.fetch).toHaveBeenCalledTimes(2);
    expect(client.fetch.mock.calls[1]![0]).toContain("tbm=map");
    expect(client.fetch.mock.calls[1]![0]).toContain("q=Test%20Place");
  });

  it("resolves a direct Google Search URL with q and kgmid", async () => {
    const client = clientOf(
      textResponse('[["0x1234:0x5678","/g/abc"]]'),
    );
    const result = await resolvePlaceId(
      "https://www.google.com/search?kgmid=/g/abc&q=Direct+Place",
      asClient(client),
    );
    expect(result).toBe("0x1234:0x5678");
    expect(client.fetch).toHaveBeenCalledTimes(1);
  });

  it("returns null without fetching when a normal google.com URL has no place id or query", async () => {
    const client = clientOf();
    const result = await resolvePlaceId("https://www.google.com/maps/place/x", asClient(client));
    expect(result).toBeNull();
    expect(client.fetch).not.toHaveBeenCalled();
  });

  it("returns null when a short link redirects to a URL with no place id or query", async () => {
    const client = clientOf(textResponse("", true, "https://www.google.com/"));
    const result = await resolvePlaceId("https://share.google/unknown", asClient(client));
    expect(result).toBeNull();
  });

  it("throws when the short-link redirect request fails", async () => {
    const client = clientOf(textResponse("error", false, "https://share.google/bad"));
    await expect(
      resolvePlaceId("https://share.google/bad", asClient(client)),
    ).rejects.toThrow(/Failed to resolve URL: 500/);
  });

  it("throws when the tbm=map search request fails", async () => {
    const client = clientOf(
      textResponse("", true, "https://www.google.com/search?q=Place"),
      textResponse("error", false),
    );
    await expect(
      resolvePlaceId("https://share.google/bad-map", asClient(client)),
    ).rejects.toThrow(/Failed to resolve place: 500/);
  });
});
