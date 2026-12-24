import { percentile, REQUEST_BANDS, bandOf } from "./domain/bands";
import { cleanText, problemKey, serverStack } from "./domain/clean";
import { CounterRow } from "./domain/counter-buffer";
import { browserOf, isBot, NameLimiter, parseIntake } from "./domain/intake";
import { healthReport, usageReport } from "./domain/report";
import { weeklySummary } from "./domain/weekly-summary";

const envelope = {
  version: "202612241430-abc1234",
  device: "phone",
  signedIn: true,
};

describe("cleanText", () => {
  it.each([
    [
      "Failed https://pokemondraftzone.com/leagues/pdbl?token=secret now",
      "Failed [address] now",
    ],
    ['No team called "Red Rockets" here', "No team called [text] here"],
    ["Tournament not found: 65f1a2b3c4d5e6f7a8b9c0d1", "Tournament not found: [id]"],
    ["User auth0|abc123 is blocked", "User [account] is blocked"],
    ["Mail to red@kanto.com bounced", "Mail to [email] bounced"],
    ["dup key: { slug: \"kanto\" }", "dup key: { slug: [text] }"],
  ])("hides values in %s", (text, expected) => {
    expect(cleanText(text)).toBe(expected);
  });

  it("keeps the property name a crash was reading", () => {
    const text = "Cannot read properties of undefined (reading 'name')";
    expect(cleanText(text)).toBe(text);
  });

  it("leaves apostrophes in prose alone", () => {
    const text = "Can't find the league's teams";
    expect(cleanText(text)).toBe(text);
  });
});

describe("problemKey", () => {
  it("groups the same crash across builds with different minified names", () => {
    const key = (message: string) =>
      problemKey("browser", "TypeError", message, "planner");
    expect(key("t.getFoo is not a function")).toBe(
      key("e.getFoo is not a function"),
    );
    expect(key("t.getFoo is not a function")).not.toBe(
      key("t.getBar is not a function"),
    );
  });

  it("drops the message line from a server stack", () => {
    expect(serverStack("Error: secret\n    at run (/app/a.js:1:2)")).toEqual([
      "at run (/app/a.js:1:2)",
    ]);
  });
});

describe("parseIntake", () => {
  it("reads counts and splits them by device and sign-in", () => {
    const intake = parseIntake(
      JSON.stringify({
        ...envelope,
        counts: [
          { kind: "load" },
          { kind: "page", name: "leagues/:leagueSlug", count: 3 },
          { kind: "page-load", name: "/", ms: 1200 },
        ],
      }),
    );
    expect(intake?.counts).toEqual([
      { kind: "load", name: envelope.version, variant: "phone-in", count: 1 },
      {
        kind: "page",
        name: "leagues/:leagueSlug",
        variant: "phone-in",
        count: 3,
      },
      { kind: "page-load", name: "/", variant: "phone-b1500", count: 1 },
    ]);
  });

  it("drops anything not on a list or badly shaped", () => {
    const intake = parseIntake({
      ...envelope,
      counts: [
        { kind: "request", name: "GET /admin" },
        { kind: "action", name: "made-up" },
        { kind: "page", name: "leagues/PDBL?token=x" },
        { kind: "page", name: "a.$b" },
        { kind: "page", name: "planner", count: -5 },
        { kind: "source", name: "https://example.com" },
        null,
      ],
    });
    expect(intake?.counts).toEqual([]);
  });

  it("caps how much one count can add", () => {
    const intake = parseIntake({
      ...envelope,
      counts: [{ kind: "page", name: "planner", count: 1_000_000 }],
    });
    expect(intake?.counts[0].count).toBe(50);
  });

  it("cleans crashes and keeps only code positions from the stack", () => {
    const intake = parseIntake({
      ...envelope,
      crashes: [
        {
          type: "TypeError",
          message: 'Bad "Garchomp"',
          page: "https://x/leagues/pdbl",
          stack: ["chunk-ABC.js:1:20", "https://x/?token=1"],
        },
      ],
    });
    expect(intake?.crashes).toEqual([
      {
        type: "TypeError",
        message: "Bad [text]",
        page: "unknown",
        stack: ["chunk-ABC.js:1:20"],
      },
    ]);
  });

  it.each(["", "{", "[]", undefined, { ...envelope, version: "a b" }])(
    "refuses %p",
    (body) => expect(parseIntake(body)).toBeNull(),
  );
});

describe("browsers", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

  it("names the kind of browser and spots bots", () => {
    expect(browserOf(iphone)).toBe("Safari on iOS");
    expect(isBot(iphone)).toBe(false);
    expect(isBot("Googlebot/2.1")).toBe(true);
    expect(isBot(undefined)).toBe(true);
  });
});

describe("NameLimiter", () => {
  it("stops new names past the daily limit and starts again the next day", () => {
    const limiter = new NameLimiter();
    const today = new Date("2026-12-24T12:00:00Z");
    for (let i = 0; i < 200; i++) limiter.allows("page", `p${i}`, today);
    expect(limiter.allows("page", "one-more", today)).toBe(false);
    expect(limiter.allows("page", "p1", today)).toBe(true);
    expect(
      limiter.allows("page", "one-more", new Date("2026-12-25T00:00:00Z")),
    ).toBe(true);
  });
});

describe("percentile", () => {
  it("finds the typical and slow end from bands", () => {
    const counts = { b50: 90, b800: 10 };
    expect(percentile(counts, REQUEST_BANDS, 0.5)).toBe(28);
    expect(percentile(counts, REQUEST_BANDS, 0.95)).toBe(600);
    expect(percentile({}, REQUEST_BANDS, 0.5)).toBeNull();
    expect(percentile({ over: 1 }, REQUEST_BANDS, 0.5)).toBe(6400);
  });

  it("puts a time in its band", () => {
    expect(bandOf(50, REQUEST_BANDS)).toBe("b50");
    expect(bandOf(50.1, REQUEST_BANDS)).toBe("b100");
    expect(bandOf(9999, REQUEST_BANDS)).toBe("over");
  });
});

describe("reports", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const day = (text: string) => new Date(`${text}T00:00:00Z`);
  const row = (
    date: string,
    kind: CounterRow["kind"],
    name: string,
    counts: Record<string, number>,
  ): CounterRow => ({ day: day(date), kind, name, counts });

  const rows = [
    row("2026-12-24", "load", "v2", { "phone-in": 6, "desktop-out": 4 }),
    row("2026-12-15", "load", "v1", { "phone-in": 5 }),
    row("2026-12-24", "page", "planner", { "phone-out": 150 }),
    row("2026-12-15", "page", "planner", { "phone-out": 100 }),
    row("2026-12-24", "crash", "v2", { all: 2 }),
    row("2026-12-24", "request", "GET /fast", { b50: 10 }),
    row("2026-12-24", "request", "GET /slow", { b3200: 5 }),
    row("2026-12-24", "refusal", "LR-001", { all: 3 }),
    row("2026-12-24", "hour", "requests", { "5": 7 }),
  ];

  it("compares usage with the period before", () => {
    const usage = usageReport(rows, 7, now);
    expect(usage.loads).toMatchObject({
      count: 10,
      previous: 5,
      phone: 6,
      signedIn: 6,
    });
    expect(usage.pages).toEqual([
      { name: "planner", count: 150, previous: 100, phone: 150, signedIn: 0 },
    ]);
    expect(usage.daily).toHaveLength(7);
    expect(usage.daily[6].count).toBe(10);
    expect(usage.versions.map(({ version }) => version)).toEqual(["v2"]);
  });

  it("ranks endpoints by total time waited and names refusals", () => {
    const health = healthReport(
      rows,
      [],
      new Map([["LR-001", "League not found"]]),
      "s1",
      7,
      now,
    );
    expect(health.endpoints.map(({ name }) => name)).toEqual([
      "GET /slow",
      "GET /fast",
    ]);
    expect(health.refusals).toEqual([
      { code: "LR-001", message: "League not found", count: 3 },
    ]);
    expect(health.versions[0]).toMatchObject({
      version: "v2",
      loads: 10,
      crashes: 2,
    });
    expect(health.hours[5]).toBe(7);
  });

  it("writes a weekly summary Discord accepts, even with no data", () => {
    for (const data of [rows, []]) {
      const fields = weeklySummary(
        usageReport(data, 7, now),
        healthReport(data, [], new Map(), "s1", 7, now),
      );
      for (const { value } of fields) {
        expect(value.length).toBeGreaterThan(0);
        expect(value.length).toBeLessThanOrEqual(1024);
      }
    }
  });
});
