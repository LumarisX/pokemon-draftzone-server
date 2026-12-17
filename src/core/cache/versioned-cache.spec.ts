import { VersionedCache } from "./versioned-cache";

describe("VersionedCache", () => {
  it("loads once while the version stays the same", async () => {
    const cache = new VersionedCache<string>(5);
    const load = jest.fn().mockResolvedValue("first");

    expect(await cache.get("a", "1", load)).toBe("first");
    expect(await cache.get("a", "1", load)).toBe("first");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shares one load between requests that arrive together", async () => {
    const cache = new VersionedCache<string>(5);
    const load = jest.fn().mockResolvedValue("first");

    await Promise.all([cache.get("a", "1", load), cache.get("a", "1", load)]);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("replaces the value when the version changes", async () => {
    const cache = new VersionedCache<string>(5);
    await cache.get("a", "1", async () => "first");

    expect(await cache.get("a", "2", async () => "second")).toBe("second");
    expect(cache.size).toBe(1);
  });

  it("does not keep a failed or missing load", async () => {
    const cache = new VersionedCache<string | null>(5);

    await expect(
      cache.get("a", "1", () => Promise.reject(new Error("down"))),
    ).rejects.toThrow("down");
    expect(await cache.get("a", "1", async () => null)).toBeNull();
    expect(await cache.get("a", "1", async () => "back")).toBe("back");
  });

  it("lets go of the least recently used entry when full", async () => {
    const cache = new VersionedCache<string>(2);
    const reload = jest.fn().mockResolvedValue("again");
    await cache.get("a", "1", async () => "a");
    await cache.get("b", "1", async () => "b");
    await cache.get("a", "1", reload);
    await cache.get("c", "1", async () => "c");

    expect(cache.size).toBe(2);
    expect(await cache.get("a", "1", reload)).toBe("a");
    expect(reload).not.toHaveBeenCalled();
    expect(await cache.get("b", "1", reload)).toBe("again");
  });
});
