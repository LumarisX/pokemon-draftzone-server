import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "fs";
import { MongoClient } from "mongodb";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { gzipSync } from "zlib";
import { LocalIssuer, SIM_AUDIENCE } from "../draft-sim/auth";
import { SimServer } from "../draft-sim/server";
import { DEMO_LEAGUE_SLUG, DEMO_TEAMS, DEMO_VIEWER_TEAM } from "./league";
import { DEMO_STAGES, DemoStage, tournamentSlug } from "./stages";

const DATABASE = "draftzone_test_demo";
const MONGO = "mongodb://127.0.0.1:27017";
const PORT = 3872;
const SERVER_ROOT = resolve(__dirname, "..", "..");
const CLIENT_ROOT = resolve(SERVER_ROOT, "..", "pokemon-draftzone-client");
const OUTPUT = join(CLIENT_ROOT, "src", "assets", "demo");
const VIEWS = [
  { folder: "league", slug: DEMO_LEAGUE_SLUG, account: DEMO_VIEWER_TEAM },
  { folder: "organizer", slug: "demo-organizer", account: "organizer" },
] as const;
type View = (typeof VIEWS)[number];
const TIER_LIST = "tier-lists/demo-tier-list";
const PARALLEL = 6;
const STAGE_PATHS = [
  "info",
  "roles",
  "rules",
  "rules/page",
  "signup",
  "bracket",
  "stages",
  "standings",
  "trades",
  "tier-list",
  "power-rankings",
  "log",
  "draft-overview",
  "teams/by-pool",
  "pools/main",
  "schedule",
  "schedule?round=current",
];
const ORGANIZER_PATHS = [
  "settings",
  "coaches",
  "teams",
  "final-results",
  "chat/reports",
];
const ORGANIZER_LISTS = new Map([
  ["tier-list?edit=true", "tier-list-edit"],
  ["tier-list/settings", "tier-list-settings"],
  ["tier-list/legality", "tier-list-legality"],
  ["tier-list/export", "tier-list-export"],
]);
const BUCKETED_ASSET = /^https:\/\/[^/]+\/+assets\//;
const PERSONAL_LINKS = new Set(["profileId", "coachProfileId"]);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Responses = Record<string, Json>;
type SharedFile = { name: string; body: Json };

function mapStrings(value: Json, change: (text: string) => string): Json {
  if (typeof value === "string")
    return change(value.replace(BUCKETED_ASSET, "/assets/"));
  if (Array.isArray(value))
    return value.map((item) => mapStrings(item, change));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !PERSONAL_LINKS.has(key))
        .map(([key, item]) => [change(key), mapStrings(item, change)]),
    );
  return value;
}

function shortSlugs(value: Json, view: View): Json {
  return mapStrings(value, (text) =>
    DEMO_STAGES.reduce(
      (current, stage) =>
        current === tournamentSlug(stage)
          ? stage.key
          : current.replaceAll(`${tournamentSlug(stage)}-`, ""),
      text.replaceAll(DEMO_LEAGUE_SLUG, view.slug),
    ),
  );
}

class Client {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly view: View,
    private readonly address: string,
  ) {}

  private fetch(path: string): Promise<Response> {
    return fetch(`${this.baseUrl}/${path}`, {
      headers: {
        authorization: `Bearer ${this.token}`,
        "x-forwarded-for": this.address,
      },
    });
  }

  async exists(path: string): Promise<boolean> {
    return (await this.fetch(path)).status !== 404;
  }

  async get(path: string): Promise<Json> {
    const response = await this.fetch(path);
    if (!response.ok)
      throw new Error(
        `${response.status} from ${path}: ${await response.text()}`,
      );
    return shortSlugs((await response.json()) as Json, this.view);
  }

  async has(path: string): Promise<boolean> {
    return (await this.fetch(path)).ok;
  }

  async getAll(paths: string[]): Promise<Map<string, Json>> {
    const queue = [...paths];
    const found = new Map<string, Json>();
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let path = queue.shift(); path !== undefined; path = queue.shift())
          found.set(path, await this.get(path));
      }),
    );
    return found;
  }
}

function matchupSlugs(bracket: Json): string[] {
  const matches = (bracket as { matches?: { slug?: string }[] }).matches ?? [];
  return matches.flatMap((match) => (match.slug ? [match.slug] : []));
}

async function recordStage(
  client: Client,
  stage: DemoStage,
  organizing: boolean,
): Promise<{ responses: Responses; shared: Map<string, SharedFile> }> {
  const stored = tournamentSlug(stage);
  const base = `leagues/${DEMO_LEAGUE_SLUG}/tournaments/${stored}`;
  const byPool = JSON.stringify(await client.get(`${base}/teams/by-pool`));
  const teams = DEMO_TEAMS.map((team) => team.key).filter((key) =>
    byPool.includes(`"${key}"`),
  );
  const matchups: string[] = [];
  for (const slug of matchupSlugs(await client.get(`${base}/bracket`)))
    if (await client.exists(`${base}/matchups/${stored}-${slug}`))
      matchups.push(slug);
  const rankings = (await client.get(`${base}/power-rankings`)) as {
    teams: { id: string; slug: string }[];
  };

  const requests = new Map<string, string>(
    STAGE_PATHS.filter((path) => !organizing || path !== "signup").map(
      (path) => [path, path],
    ),
  );
  if (organizing)
    for (const path of ORGANIZER_PATHS)
      if (await client.has(`${base}/${path}`)) requests.set(path, path);
      else console.log(`  ${stage.key} has no ${path}`);
  for (const team of teams) {
    const slug = `${stored}-${team}`;
    requests.set(`teams/${team}`, `teams/${slug}`);
    requests.set(`teams/${team}/achievements`, `teams/${slug}/achievements`);
    requests.set(`schedule?teamSlug=${team}`, `schedule?teamSlug=${slug}`);
    requests.set(`trades?teamSlug=${team}`, `trades?teamSlug=${slug}`);
  }
  const names = new Map<string, string>();
  for (const slug of matchups) {
    requests.set(`matchups/${slug}`, `matchups/${stored}-${slug}`);
    const path = `matchups/${slug}/analysis`;
    requests.set(path, `matchups/${stored}-${slug}/analysis`);
    names.set(path, `analysis/${slug}`);
  }
  if (organizing)
    for (const [path, name] of ORGANIZER_LISTS) {
      requests.set(path, path);
      names.set(path, `analysis/${name}-${stage.key}`);
    }
  for (const team of rankings.teams) {
    const path = `power-rankings/teams/${team.id}/analysis`;
    requests.set(path, path);
    names.set(path, `analysis/team-${team.slug}`);
  }

  const answers = await client.getAll(
    [...requests.values()].map((path) => `${base}/${path}`),
  );
  const responses: Responses = {};
  const shared = new Map<string, SharedFile>();
  for (const path of [...requests.keys()].sort()) {
    const body = answers.get(`${base}/${requests.get(path)}`)!;
    const name = names.get(path);
    if (name)
      shared.set(path, {
        name,
        body: ORGANIZER_LISTS.has(path) ? body : withoutStage(body),
      });
    else responses[path] = body;
  }
  return { responses, shared };
}

function withoutStage(analysis: Json): Json {
  const { team: _team, ...kept } = analysis as { [key: string]: Json };
  if (!kept["details"]) return kept;
  const { leagueName: _name, ...details } = kept["details"] as {
    [key: string]: Json;
  };
  return { ...kept, details };
}

function run(script: string, args: string[]): void {
  const result = spawnSync(
    process.execPath,
    [
      "-r",
      "ts-node/register/transpile-only",
      "-r",
      "tsconfig-paths/register",
      join(__dirname, script),
      ...args,
    ],
    { cwd: SERVER_ROOT, stdio: "inherit" },
  );
  if (result.status !== 0) throw new Error(`${script} failed`);
}

async function dropDatabase(): Promise<void> {
  const mongo = new MongoClient(`${MONGO}/?directConnection=true`);
  try {
    await mongo.connect();
    await mongo.db(DATABASE).dropDatabase();
  } finally {
    await mongo.close();
  }
}

function write(files: Map<string, Json>): void {
  const folders = [...VIEWS.map((view) => view.folder), "analysis"].map(
    (name) => join(OUTPUT, name),
  );
  for (const folder of folders) mkdirSync(folder, { recursive: true });
  for (const folder of folders)
    for (const file of readdirSync(folder))
      if (file.endsWith(".json")) rmSync(join(folder, file));
  let raw = 0;
  let packed = 0;
  for (const [name, content] of files) {
    const text = JSON.stringify(content);
    const zipped = gzipSync(text).length;
    raw += text.length;
    packed += zipped;
    writeFileSync(join(OUTPUT, `${name}.json`), text);
    if (!name.startsWith("analysis/"))
      console.log(
        `  ${name}: ${Math.round(text.length / 1024)} KB, ${Math.round(zipped / 1024)} KB compressed`,
      );
  }
  console.log(
    `  ${files.size} files, ${Math.round(raw / 1024)} KB, ${Math.round(packed / 1024)} KB compressed`,
  );
}

async function main() {
  if (!existsSync(CLIENT_ROOT))
    throw new Error(`The client repo was not found at ${CLIENT_ROOT}`);

  run("seed.ts", ["--db", DATABASE]);
  const issuer = new LocalIssuer("demo-league");
  await issuer.start();
  const server = new SimServer({
    port: PORT,
    mongoUri: `${MONGO}/${DATABASE}?directConnection=true`,
    issuer: issuer.issuer,
    audience: SIM_AUDIENCE,
    clockScale: 1,
    logFile: join(tmpdir(), "demo-league-record.log"),
  });
  try {
    await server.start();
    const recordedAt = new Date().toISOString();
    const files = new Map<string, Json>();
    for (const view of VIEWS) {
      const token = issuer.mint(`demo|${view.account}`);
      const visitor = (index: number) =>
        new Client(
          server.baseUrl,
          token,
          view,
          `10.0.${VIEWS.indexOf(view)}.${index + 1}`,
        );
      const client = visitor(DEMO_STAGES.length);
      const organizing = view.folder === "organizer";
      const league = `leagues/${DEMO_LEAGUE_SLUG}`;
      files.set(`${view.folder}/league`, {
        recordedAt,
        responses: {
          "": await client.get(league),
          "hall-of-fame": await client.get(`${league}/hall-of-fame`),
          ...(organizing
            ? { organizers: await client.get(`${league}/organizers`) }
            : {
                "tier-list": await client.get(TIER_LIST),
                "tier-list/revisions": await client.get(
                  `${TIER_LIST}/revisions`,
                ),
              }),
        },
      });
      for (const stage of DEMO_STAGES) {
        const { responses, shared } = await recordStage(
          visitor(DEMO_STAGES.indexOf(stage)),
          stage,
          organizing,
        );
        const sharedNames: Record<string, string> = {};
        for (const [path, { name, body }] of shared) {
          const text = JSON.stringify(body);
          const same = [name, `${name}-${view.folder}`].find((candidate) => {
            const known = files.get(candidate);
            return known === undefined || JSON.stringify(known) === text;
          });
          if (!same || (same !== name && !organizing))
            throw new Error(
              `${name} is different in ${view.folder}/${stage.key}, so it can't be shared`,
            );
          files.set(same, body);
          sharedNames[path] = same;
        }
        files.set(`${view.folder}/${stage.key}`, {
          recordedAt,
          responses,
          files: sharedNames,
        });
      }
    }
    for (const [name, content] of files) {
      const text = JSON.stringify(content);
      const stored = DEMO_STAGES.map((stage) =>
        text.indexOf(tournamentSlug(stage)),
      ).find((index) => index >= 0);
      if (stored !== undefined)
        throw new Error(
          `${name} still has a stored slug in it: ${text.slice(Math.max(0, stored - 80), stored + 60)}`,
        );
    }
    write(files);
    console.log(`Saved to ${OUTPUT}`);
  } finally {
    await server.close();
    await issuer.stop();
    await dropDatabase();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
