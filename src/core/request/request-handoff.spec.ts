import {
  requestHandoff,
  shareInRequest,
  takeFromRequest,
} from "./request-handoff";

function inRequest<T>(run: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) =>
    requestHandoff({}, {}, () => run().then(resolve, reject)),
  );
}

describe("request handoff", () => {
  it("loads a key once until it is taken", () =>
    inRequest(async () => {
      const load = jest.fn().mockResolvedValue("first");

      await shareInRequest("key", load);
      await shareInRequest("key", load);

      expect(load).toHaveBeenCalledTimes(1);
      await expect(takeFromRequest("key")).resolves.toBe("first");
    }));

  it("hands a value over only once, so a later read is fresh", () =>
    inRequest(async () => {
      await shareInRequest("key", async () => "first");

      await takeFromRequest("key");

      expect(takeFromRequest("key")).toBeUndefined();
    }));

  it("keeps requests apart", async () => {
    await inRequest(() => shareInRequest("key", async () => "first"));

    await inRequest(async () => {
      expect(takeFromRequest("key")).toBeUndefined();
    });
  });

  it("holds nothing outside a request", async () => {
    const load = jest.fn().mockResolvedValue("value");

    await shareInRequest("key", load);
    await shareInRequest("key", load);

    expect(load).toHaveBeenCalledTimes(2);
    expect(takeFromRequest("key")).toBeUndefined();
  });
});
