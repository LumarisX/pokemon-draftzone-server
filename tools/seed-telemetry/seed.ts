import { MongoClient } from "mongodb";
import {
  bandOf,
  Counts,
  LOAD_BANDS,
  REQUEST_BANDS,
  TAP_BANDS,
} from "../../src/modules/telemetry/domain/bands";
import { problemKey } from "../../src/modules/telemetry/domain/clean";
import {
  CounterKind,
  counterExpiry,
  problemExpiry,
  ProblemSource,
} from "../../src/modules/telemetry/telemetry.constants";
import { Rng } from "../draft-sim/rng";

const LOCAL_MONGO = "mongodb://127.0.0.1:27017/?directConnection=true";
const DEFAULT_DATABASE = "draftzone_dev";
const DAY = 24 * 60 * 60 * 1000;
const DAYS = 200;
const DEPLOY_EVERY = 9;
const PHONE_SHARE = 0.62;
const SIGNED_IN_SHARE = 0.4;
const TIMED_SAMPLE = 0.5;
const TOURNAMENT = "leagues/:leagueSlug/tournaments/:tournamentSlug";
const TOURNAMENT_API = `/${TOURNAMENT}`;
const WEEKDAY_WEIGHT = [1.35, 1, 0.9, 0.9, 0.95, 1.05, 1.3];
const HOUR_WEIGHT = [
  9, 9, 8, 7, 5, 3, 2, 1, 1, 1, 1, 2, 3, 4, 4, 5, 6, 6, 7, 7, 8, 8, 9, 9,
];

const PAGES: [name: string, perDay: number, typicalLoadMs: number][] = [
  ["/", 90, 900],
  ["leagues", 70, 1200],
  [TOURNAMENT, 85, 1300],
  [`${TOURNAMENT}/standings`, 60, 1400],
  [`${TOURNAMENT}/schedule`, 55, 1300],
  [`${TOURNAMENT}/matchups/:matchupSlug`, 48, 1700],
  [`${TOURNAMENT}/teams/:teamSlug`, 40, 1500],
  [`${TOURNAMENT}/pools/:poolSlug/draft`, 34, 2300],
  [`${TOURNAMENT}/power-rankings`, 18, 1600],
  [`${TOURNAMENT}/tier-list`, 26, 2600],
  ["planner", 44, 2100],
  ["tier-lists", 16, 1500],
  ["leagues/find", 12, 1100],
  ["support", 5, 900],
  ["about", 4, 900],
];

const ENDPOINTS: [name: string, perDay: number, typicalMs: number][] = [
  ["GET /leagues-home", 160, 140],
  [`GET ${TOURNAMENT_API}`, 420, 90],
  [`GET ${TOURNAMENT_API}/schedule`, 130, 180],
  [`GET ${TOURNAMENT_API}/matchups/:matchupSlug`, 110, 210],
  [`GET ${TOURNAMENT_API}/power-rankings`, 40, 650],
  [`GET ${TOURNAMENT_API}/tier-list`, 70, 320],
  ["GET /data/pokemon", 90, 260],
  ["GET /data/learnsets", 25, 480],
  ["GET /planner/plans", 55, 60],
  ["POST /replay/analyze", 14, 1500],
];

const ACTIONS: [name: string, perDay: number][] = [
  ["pokemon-searched", 38],
  ["replay-analyzed", 13],
  ["sign-in", 22],
  ["sign-up-sent", 4],
  ["demo-opened", 6],
  ["demo-sign-in", 1],
  ["support-shown-tournament", 5],
  ["support-shown-final-results", 3],
  ["support-shown-draft", 2],
  ["support-clicked", 1],
  ["support-later", 2],
  ["support-fourthwall", 0.6],
  ["support-coffee", 0.3],
];

const SOURCES: [name: string, perDay: number][] = [
  ["discord", 64],
  ["direct", 58],
  ["search", 21],
  ["other", 6],
];

const REDIRECTS: [name: string, perDay: number][] = [
  ["leagues/:id/tournaments/:id/drafts/:id", 3],
  ["leagues/:id/admins", 0.5],
];

const REFUSALS: [code: string, perDay: number][] = [
  ["AUTH-001", 9],
  ["LR-001", 4],
  ["DR-001", 2],
  ["VAL-001", 3],
];

interface SeededProblem {
  source: ProblemSource;
  type: string;
  message: string;
  where: string;
  stack: string[];
  browsers?: Counts;
  count: number;
  firstDaysAgo: number;
  lastHoursAgo: number;
  fixed?: boolean;
}

const PROBLEMS: SeededProblem[] = [
  {
    source: "browser",
    type: "TypeError",
    message: "Cannot read properties of undefined (reading 'pokemon')",
    where: `${TOURNAMENT}/matchups/:matchupSlug`,
    stack: ["chunk-TESTAAAA.js:1:20418", "chunk-TESTBBBB.js:1:7731"],
    browsers: { "Safari on iOS": 21, "Chrome on Android": 6 },
    count: 27,
    firstDaysAgo: 5,
    lastHoursAgo: 2,
  },
  {
    source: "server",
    type: "MongoServerError",
    message: "Operation exceeded time limit",
    where: `GET ${TOURNAMENT_API}/power-rankings`,
    stack: ["modules/power-rankings/power-rankings.repository.js:84:20"],
    count: 12,
    firstDaysAgo: 3,
    lastHoursAgo: 7,
  },
  {
    source: "discord",
    type: "DiscordAPIError",
    message: "Failed to send message to channel: Missing Access",
    where: "DiscordService",
    stack: [],
    count: 41,
    firstDaysAgo: 16,
    lastHoursAgo: 11,
  },
  {
    source: "job",
    type: "Error",
    message: "Job draft-reminder failed: Draft not found",
    where: "AgendaService",
    stack: ["modules/agenda/agenda.service.js:210:15"],
    count: 2,
    firstDaysAgo: 8,
    lastHoursAgo: 60,
  },
  {
    source: "browser",
    type: "RangeError",
    message: "Invalid time value",
    where: `${TOURNAMENT}/schedule`,
    stack: ["chunk-TESTCCCC.js:1:5120"],
    browsers: { "Firefox on Windows": 9 },
    count: 9,
    firstDaysAgo: 40,
    lastHoursAgo: 24 * 22,
    fixed: true,
  },
];

const rng = new Rng(7);

function around(value: number): number {
  const amount = value * rng.between(0.75, 1.25);
  return Math.floor(amount) + (rng.chance(amount % 1) ? 1 : 0);
}

function split(total: number, parts: [key: string, share: number][]): Counts {
  const counts: Counts = {};
  for (let i = 0; i < total; i++) {
    let left = rng.next();
    const [key] = parts.find(([, share]) => (left -= share) < 0) ?? parts[0];
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function audience(total: number): Counts {
  return split(total, [
    ["phone-out", PHONE_SHARE * (1 - SIGNED_IN_SHARE)],
    ["phone-in", PHONE_SHARE * SIGNED_IN_SHARE],
    ["desktop-out", (1 - PHONE_SHARE) * (1 - SIGNED_IN_SHARE)],
    ["desktop-in", (1 - PHONE_SHARE) * SIGNED_IN_SHARE],
  ]);
}

function duration(typicalMs: number): number {
  return typicalMs * Math.exp((rng.next() + rng.next() + rng.next() - 1.5) * 1.5);
}

function times(
  total: number,
  typicalMs: number,
  bands: readonly number[],
  devices: boolean,
): Counts {
  const counts: Counts = {};
  for (let i = 0; i < total; i++) {
    const phone = devices && rng.chance(PHONE_SHARE);
    const band = bandOf(duration(typicalMs * (phone ? 1.7 : 1)), bands);
    const key = devices ? `${phone ? "phone" : "desktop"}-${band}` : band;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function startOfDay(time: number): number {
  return Math.floor(time / DAY) * DAY;
}

function versionOn(day: number): string {
  const deployed = Math.floor(day / DAY / DEPLOY_EVERY) * DEPLOY_EVERY;
  const stamp = new Date(deployed * DAY).toISOString().slice(0, 10);
  const commit = (deployed * 7919).toString(16).padStart(7, "0").slice(-7);
  return `${stamp.replace(/-/g, "")}0000-${commit}`;
}

function counterDocs(now: number) {
  const docs: {
    day: Date;
    kind: CounterKind;
    name: string;
    counts: Counts;
    expiresAt: Date;
  }[] = [];

  for (let ago = DAYS - 1; ago >= 0; ago--) {
    const time = startOfDay(now) - ago * DAY;
    const day = new Date(time);
    const hoursPassed = ago ? 24 : new Date(now).getUTCHours() + 1;
    const busy =
      (1 - (ago / DAYS) * 0.45) *
      WEEKDAY_WEIGHT[day.getUTCDay()] *
      (hoursPassed / 24);
    const version = versionOn(time);
    const add = (kind: CounterKind, name: string, counts: Counts) => {
      const expiresAt = counterExpiry(kind, day);
      if (Object.keys(counts).length && expiresAt.getTime() > now)
        docs.push({ day, kind, name, counts, expiresAt });
    };
    const addPlain = (kind: CounterKind, name: string, perDay: number) => {
      const count = around(perDay * busy);
      if (count) add(kind, name, { all: count });
    };

    add("load", version, audience(around(150 * busy)));
    for (const [name, perDay, loadMs] of PAGES) {
      const opens = around(perDay * busy);
      const timed = Math.round(opens * TIMED_SAMPLE);
      add("page", name, audience(opens));
      add("page-load", name, times(timed, loadMs, LOAD_BANDS, true));
      add("tap", name, times(timed, 70, TAP_BANDS, true));
    }

    let requests = 0;
    for (const [name, perDay, ms] of ENDPOINTS) {
      const calls = around(perDay * busy);
      requests += calls;
      add("request", name, times(calls, ms, REQUEST_BANDS, false));
    }
    const hours = HOUR_WEIGHT.slice(0, hoursPassed);
    const weight = hours.reduce((sum, value) => sum + value, 0);
    add(
      "hour",
      "requests",
      split(
        requests,
        hours.map((value, hour) => [String(hour), value / weight]),
      ),
    );

    for (const [name, perDay] of ACTIONS) addPlain("action", name, perDay);
    for (const [name, perDay] of SOURCES) addPlain("source", name, perDay);
    for (const [name, perDay] of REDIRECTS) addPlain("redirect", name, perDay);
    for (const [name, perDay] of REFUSALS) addPlain("refusal", name, perDay);
    addPlain("not-found", "outside", 3);
    addPlain("not-found", "inside", 0.4);
    addPlain("unreachable", "all", 0.7);
    addPlain("stale", "all", 0.4);
    addPlain("crash", version, 2);
  }
  return docs;
}

function problemDocs(now: number) {
  return PROBLEMS.map(
    ({ firstDaysAgo, lastHoursAgo, fixed, browsers, ...problem }) => {
      const firstSeen = new Date(now - firstDaysAgo * DAY);
      const lastSeen = new Date(now - lastHoursAgo * 60 * 60 * 1000);
      return {
        ...problem,
        key: problemKey(
          problem.source,
          problem.type,
          problem.message,
          problem.where,
        ),
        browsers: browsers ?? {},
        firstSeen,
        lastSeen,
        firstVersion: versionOn(firstSeen.getTime()),
        lastVersion: versionOn(lastSeen.getTime()),
        expiresAt: problemExpiry(lastSeen),
        ...(fixed ? { fixedAt: new Date(lastSeen.getTime() + DAY) } : {}),
      };
    },
  );
}

function assertLocalDatabase(name: string): void {
  if (!/^draftzone_(dev|sim|test)[a-z0-9_]*$/.test(name))
    throw new Error(
      `Refusing to write to "${name}": this script only writes to local databases named draftzone_dev, draftzone_sim* or draftzone_test*`,
    );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf("--db");
  const database = at < 0 ? DEFAULT_DATABASE : (args[at + 1] ?? "");
  assertLocalDatabase(database);

  const client = new MongoClient(LOCAL_MONGO, {
    serverSelectionTimeoutMS: 5000,
  });
  try {
    await client.connect();
  } catch {
    throw new Error(
      "The local database is not reachable. Start Docker Desktop, then run: docker start pdz-mongo",
    );
  }
  try {
    const db = client.db(database);
    console.log(`Connected to ${LOCAL_MONGO} / ${database}`);
    const counts = db.collection("telemetrycounts");
    const problems = db.collection("telemetryproblems");
    await Promise.all([counts.deleteMany({}), problems.deleteMany({})]);
    console.log("Cleared the local telemetry");
    if (args.includes("--remove")) return;

    const now = Date.now();
    const counters = counterDocs(now);
    const seen = problemDocs(now);
    await counts.insertMany(counters);
    await problems.insertMany(seen);
    console.log(
      [
        `Seeded ${counters.length} daily counts over ${DAYS} days and ${seen.length} problems`,
        "  http://localhost:4200/admin/health",
        "  http://localhost:4200/admin/usage",
      ].join("\n"),
    );
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
