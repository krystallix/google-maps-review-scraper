import { afterEach, describe, expect, it, vi } from "vitest";
import { TtlCache } from "../../src/api/cache.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("TtlCache", () => {
  it("stores and retrieves entries before TTL expires", () => {
    const cache = new TtlCache<string>(1_000, 10);
    cache.set("k1", "v1");
    expect(cache.size).toBe(1);
    expect(cache.get("k1")).toBe("v1");
    expect(cache.get("missing")).toBeUndefined();
  });

  it("evicts expired entries on get", () => {
    vi.useFakeTimers();
    const cache = new TtlCache<string>(500, 10);
    cache.set("k1", "v1");
    vi.advanceTimersByTime(501);
    expect(cache.get("k1")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("evicts least-recently-used entry when capacity is reached", () => {
    const cache = new TtlCache<string>(10_000, 2);
    cache.set("a", "1");
    cache.set("b", "2");
    // Touch "a" so "b" becomes LRU
    expect(cache.get("a")).toBe("1");
    cache.set("c", "3");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("1");
    expect(cache.get("c")).toBe("3");
  });

  it("updates an existing key without evicting another entry", () => {
    const cache = new TtlCache<string>(10_000, 2);
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("a", "1-updated");
    expect(cache.size).toBe(2);
    expect(cache.get("a")).toBe("1-updated");
    expect(cache.get("b")).toBe("2");
  });

  it("does nothing when ttlMs or maxEntries is 0", () => {
    const zeroTtl = new TtlCache<string>(0, 10);
    zeroTtl.set("a", "1");
    expect(zeroTtl.size).toBe(0);

    const zeroMax = new TtlCache<string>(10_000, 0);
    zeroMax.set("a", "1");
    expect(zeroMax.size).toBe(0);
  });

  it("clears all entries", () => {
    const cache = new TtlCache<string>(10_000, 10);
    cache.set("a", "1");
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
