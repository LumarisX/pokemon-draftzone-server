import { ConfigService } from "@nestjs/config";
import { parseSiteStatus, sameWindow } from "./site-status";
import { SITE_STATUS_URL, SiteStatusService } from "./site-status.service";

const now = new Date("2026-12-20T06:00:00Z");
const window = {
  id: "dec-20",
  start: "2026-12-20T08:00:00Z",
  end: "2026-12-20T09:00:00Z",
};

describe("parseSiteStatus", () => {
  it("reads a window", () => {
    expect(parseSiteStatus({ maintenance: window }, now)).toEqual({
      ok: true,
      window: {
        id: "dec-20",
        start: new Date(window.start),
        end: new Date(window.end),
      },
    });
  });

  it("reads a cleared notice as no window", () => {
    expect(parseSiteStatus({ maintenance: null }, now)).toEqual({ ok: true, window: null });
    expect(parseSiteStatus({}, now)).toEqual({ ok: true, window: null });
  });

  it("drops a window that has already ended", () => {
    expect(
      parseSiteStatus({ maintenance: window }, new Date("2026-12-20T09:00:00Z")),
    ).toEqual({ ok: true, window: null });
  });

  it.each([
    ["no id", { ...window, id: "" }],
    ["a bad date", { ...window, start: "soon" }],
    ["an end before the start", { ...window, end: "2026-12-20T07:00:00Z" }],
    ["a window over 12 hours", { ...window, end: "2026-12-21T09:00:00Z" }],
  ])("refuses %s", (_label, maintenance) => {
    expect(parseSiteStatus({ maintenance }, now).ok).toBe(false);
  });

  it("refuses a body that is not an object", () => {
    expect(parseSiteStatus("<!doctype html>", now).ok).toBe(false);
  });
});

describe("sameWindow", () => {
  it("compares id, start and end", () => {
    const a = { id: "a", start: new Date(window.start), end: new Date(window.end) };
    expect(sameWindow(a, { ...a })).toBe(true);
    expect(sameWindow(a, { ...a, end: new Date("2026-12-20T10:00:00Z") })).toBe(false);
    expect(sameWindow(null, null)).toBe(true);
    expect(sameWindow(a, null)).toBe(false);
  });
});

describe("SiteStatusService", () => {
  function service(env: Record<string, string | undefined>) {
    return new SiteStatusService({
      get: (key: string) => env[key],
    } as unknown as ConfigService);
  }

  afterEach(() => jest.restoreAllMocks());

  it("stays off in development unless a URL is set", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");
    await service({ NODE_ENV: "development" }).refresh();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads the public status file outside development", async () => {
    const fetchSpy = jest
      .spyOn(global, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ maintenance: null })));
    await service({ NODE_ENV: "production" }).refresh();
    expect(String(fetchSpy.mock.calls[0][0])).toContain(SITE_STATUS_URL);
  });

  it("can be switched off with SITE_STATUS_URL=off", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");
    await service({ NODE_ENV: "production", SITE_STATUS_URL: "off" }).refresh();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("turns a future window into a clock pause and announces changes", () => {
    const status = service({ NODE_ENV: "production" });
    const seen: unknown[] = [];
    status.changes.subscribe((value) => seen.push(value));
    const future = {
      id: "x",
      start: new Date(Date.now() + 60_000),
      end: new Date(Date.now() + 120_000),
    };

    status.apply(future);
    status.apply({ ...future });
    expect(status.pauses()).toEqual([{ start: future.start, end: future.end }]);
    expect(seen).toHaveLength(1);

    status.apply(null);
    expect(status.pauses()).toEqual([]);
    expect(seen).toHaveLength(2);
  });

  it("keeps the last window when the file cannot be read", async () => {
    const status = service({ NODE_ENV: "production" });
    const future = {
      id: "x",
      start: new Date(Date.now() + 60_000),
      end: new Date(Date.now() + 120_000),
    };
    status.apply(future);
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("offline"));
    jest.spyOn((status as any).logger, "warn").mockImplementation(() => undefined);

    await status.refresh();

    expect(status.maintenance()).toEqual(future);
  });
});
