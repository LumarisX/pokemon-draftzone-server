import { Rng } from "../draft-sim/rng";
import { GradedTeam, seedGrades } from "../seed-test-league/grades";
import { Db, MongoClient, ObjectId } from "mongodb";
import { FinalResult } from "@modules/tournament/sub-modules/hosted-tournament/tournament-outcomes";
import {
  DEMO_BUDGET,
  DEMO_FORMAT,
  DEMO_LEAGUE_SLUG,
  DEMO_RULESET,
  DEMO_TEAMS,
  demoTierList,
  demoTiers,
  TIER_COSTS,
  TierName,
} from "./league";
import { demoSeason, REGULAR_WEEKS, tableAfter } from "./season";
import {
  accountId,
  buildStage,
  championOf,
  DAY_OF,
  DEMO_STAGES,
  demoId,
  finalOutcomes,
  OWNER,
  StageDocs,
  TIER_LIST_VERSION,
  tournamentSlug,
  weekStart,
} from "./stages";

const LOCAL_MONGO = "mongodb://127.0.0.1:27017/?directConnection=true";
const FANS = 12;
const BY_TOURNAMENT_ID = [
  "leagueteams",
  "leaguedrafts",
  "leaguestages",
  "leaguematchups",
  "tournamentapplications",
  "teamdrops",
];
const BY_TOURNAMENT = [
  "tournamentlogs",
  "rankingballots",
  "rankinggradeevents",
  "rankingsnapshots",
];

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : (process.argv[index + 1] ?? fallback);
}

function assertLocalDatabase(name: string): void {
  if (!/^draftzone_(dev|sim|test)[a-z0-9_]*$/.test(name))
    throw new Error(
      `Refusing to write to "${name}": this script only writes to local databases named draftzone_dev, draftzone_sim* or draftzone_test*`,
    );
}

function assertTeams(tierList: ReturnType<typeof demoTierList>): void {
  const seen = new Set<string>();
  for (const team of DEMO_TEAMS) {
    let spent = 0;
    for (const [id, tier] of team.picks) {
      if (seen.has(id)) throw new Error(`${id} is drafted twice`);
      seen.add(id);
      if (tierList.get(id)?.tier !== tier)
        throw new Error(`${team.name} drafted ${id}, which is not legal`);
      spent += TIER_COSTS[tier];
    }
    if (spent > DEMO_BUDGET)
      throw new Error(`${team.name} spent ${spent} of ${DEMO_BUDGET} points`);
  }
}

function demoAccounts(now: Date) {
  return [
    { key: "organizer", name: "Professor Oak" },
    ...DEMO_TEAMS.map((team) => ({ key: team.key, name: team.coach })),
  ].map(({ key, name }) => ({
    _id: new ObjectId(accountId(key)),
    auth0Sub: `demo|${key}`,
    username: `demo-${key}`,
    displayName: name,
    privateProfile: true,
    demo: true,
    roles: [],
    joined: now,
    lastCheckedAdsAt: now,
    lastLogin: now,
    settings: {},
    createdAt: now,
    updatedAt: now,
  }));
}

async function insertGrades(
  db: Db,
  docs: StageDocs,
  finalWins: Map<string, number>,
  day: number,
  now: Date,
): Promise<void> {
  const rng = new Rng(FANS);
  const at = (target: number) =>
    new Date(now.getTime() + (target - day) * 24 * 60 * 60 * 1000);
  const teams: GradedTeam[] = docs.teams.map((team, index) => ({
    id: team._id,
    pool: docs.draft._id,
    roster: DEMO_TEAMS[index].picks.map(([id]) => id),
    coachAccounts: [accountId(DEMO_TEAMS[index].key)],
    quality: 1 + finalWins.get(DEMO_TEAMS[index].key)! * 0.6,
  }));
  await seedGrades(
    db,
    rng,
    docs.tournament._id,
    teams,
    [
      ...DEMO_TEAMS.map((team) => accountId(team.key)),
      ...Array.from({ length: FANS }, (_, index) => accountId(`fan-${index}`)),
    ],
    {
      from: at(DAY_OF.draftEnd),
      cutoff: at(weekStart(1) + 1),
      now: at(weekStart(2)),
    },
    false,
  );
}

async function removeDemo(db: Db): Promise<boolean> {
  const league = await db
    .collection("leagues")
    .findOne({ slug: DEMO_LEAGUE_SLUG });
  if (!league) return false;
  if (league["demo"] !== true)
    throw new Error(
      `A real league already uses the address "${DEMO_LEAGUE_SLUG}", so nothing was changed`,
    );
  const tournaments = (
    await db
      .collection("leaguetournaments")
      .find({ league: league._id })
      .project({ _id: 1 })
      .toArray()
  ).map((tournament) => tournament._id as ObjectId);
  const teams = (
    await db
      .collection("leagueteams")
      .find({ tournamentId: { $in: tournaments } })
      .project({ _id: 1 })
      .toArray()
  ).map((team) => team._id as ObjectId);
  const tierListId = demoId("tier-list");

  await db.collection("leaguecoaches").deleteMany({ teamId: { $in: teams } });
  for (const name of BY_TOURNAMENT_ID)
    await db
      .collection(name)
      .deleteMany({ tournamentId: { $in: tournaments } });
  for (const name of BY_TOURNAMENT)
    await db.collection(name).deleteMany({ tournament: { $in: tournaments } });
  await db.collection("tierlistrevisions").deleteMany({ tierList: tierListId });
  await db.collection("leaguetierlists").deleteOne({ _id: tierListId });
  await db.collection("leaguetournaments").deleteMany({ league: league._id });
  await db.collection("users").deleteMany({
    _id: { $in: demoAccounts(new Date()).map((account) => account._id) },
    demo: true,
  });
  await db.collection("leagues").deleteOne({ _id: league._id });
  return true;
}

function tierListDocs(leagueId: ObjectId, now: Date) {
  const _id = demoId("tier-list");
  const tierId = (name: TierName) => demoId("tier", name);
  const tiers = demoTiers();
  const entries = [...demoTierList()];
  const banned = { moves: [], abilities: [] };
  const list = {
    _id,
    slug: "demo-tier-list",
    name: "Demo Tier List",
    description: "The tier list for the demo league.",
    createdBy: OWNER,
    owner: { sub: OWNER },
    editableBy: leagueId,
    forkCount: 0,
    useCount: 0,
    version: TIER_LIST_VERSION,
    tags: [],
    featured: false,
    official: false,
    pokemon: Object.fromEntries(
      entries.map(([id, { name, tier, banned: isBanned }]) => [
        id,
        {
          name,
          ...(tier ? { tierId: tierId(tier) } : {}),
          ...(isBanned ? { banned: true } : {}),
        },
      ]),
    ),
    tiers: tiers.map((tier) => ({ _id: tierId(tier.name), ...tier })),
    banned,
    format: DEMO_FORMAT,
    ruleset: DEMO_RULESET,
    settings: { isPublic: false, visibility: "unlisted" },
    createdAt: now,
    updatedAt: now,
  };
  const revision = {
    _id: demoId("tier-list", "revision"),
    tierList: _id,
    version: TIER_LIST_VERSION,
    actor: OWNER,
    kind: "create",
    summary: "Created the tier list",
    changes: [],
    state: {
      format: DEMO_FORMAT,
      ruleset: DEMO_RULESET,
      tiers: tiers.map((tier) => ({
        id: tierId(tier.name).toHexString(),
        ...tier,
      })),
      pokemon: Object.fromEntries(
        entries.map(([id, { name, tier, banned: isBanned }]) => [
          id,
          {
            name,
            ...(tier ? { tierId: tierId(tier).toHexString() } : {}),
            ...(isBanned ? { banned: true } : {}),
          },
        ]),
      ),
      banned,
    },
    createdAt: now,
  };
  return { list, revision };
}

function applyOutcomes(docs: StageDocs, results: FinalResult[]): void {
  const teams = new Map(
    docs.teams.map((team) => [team._id.toHexString(), team]),
  );
  for (const result of results) {
    teams.get(result.teamId)!["outcome"] = {
      placement: result.placement,
      of: result.of,
      champion: result.champion,
      ...(result.label ? { label: result.label } : {}),
      wins: result.wins,
      losses: result.losses,
      draws: result.draws,
      ...(result.mvp ? { mvp: result.mvp } : {}),
      ...(result.top.length ? { top: result.top } : {}),
      achievements: result.achievements.map((earned) => ({
        id: earned.id,
        rarity: earned.rarity,
        tier: earned.tier,
        count: earned.count,
        ...(earned.earnedAt ? { earnedAt: earned.earnedAt } : {}),
      })),
    };
  }
}

async function insert(db: Db, collection: string, docs: object[]) {
  if (docs.length) await db.collection(collection).insertMany(docs);
}

async function main() {
  const database = option("db", "draftzone_dev");
  assertLocalDatabase(database);

  const tierList = demoTierList();
  assertTeams(tierList);
  const season = demoSeason();
  const now = new Date();
  const leagueId = demoId("league");
  const { list, revision } = tierListDocs(leagueId, now);
  const built = DEMO_STAGES.map((stage) =>
    buildStage(season, stage, leagueId, list._id, now),
  );
  const finished = built[built.length - 1];
  applyOutcomes(finished, await finalOutcomes(finished));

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
    if (await removeDemo(db)) console.log("Removed the previous demo league");
    if (process.argv.includes("--remove")) return;

    await insert(db, "leagues", [
      {
        _id: leagueId,
        name: "Route 1 Draft League",
        slug: DEMO_LEAGUE_SLUG,
        description: "A made-up league that shows how a season works.",
        owner: OWNER,
        organizers: [],
        listed: false,
        demo: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await insert(db, "users", demoAccounts(now));
    await insert(db, "leaguetierlists", [list]);
    await insert(db, "tierlistrevisions", [revision]);
    const finalWins = new Map(
      tableAfter(season.regular, REGULAR_WEEKS).map((row) => [
        row.team,
        row.wins,
      ]),
    );
    for (const [index, docs] of built.entries()) {
      await insert(db, "leaguetournaments", [docs.tournament]);
      await insert(db, "leaguedrafts", [docs.draft]);
      await insert(db, "leagueteams", docs.teams);
      await insert(db, "leaguecoaches", docs.coaches);
      await insert(db, "tournamentapplications", docs.applications);
      await insert(db, "leaguestages", docs.stages);
      await insert(db, "leaguematchups", docs.matchups);
      await insert(db, "tournamentlogs", docs.logs);
      if (docs.matchups.length)
        await insertGrades(db, docs, finalWins, DEMO_STAGES[index].day, now);
    }

    const names = new Map(DEMO_TEAMS.map((team) => [team.key, team.name]));
    console.log(
      [
        `Season ${season.seed}, ${tierList.size} Pokémon on the tier list`,
        ...tableAfter(season.regular, REGULAR_WEEKS).map(
          (row, index) =>
            `  ${index + 1}. ${names.get(row.team)} ${row.wins}-${row.losses} (${row.diff > 0 ? "+" : ""}${row.diff})`,
        ),
        `Champion: ${names.get(championOf(season))}`,
        ...DEMO_STAGES.map(
          (stage) =>
            `  ${stage.name}: http://localhost:4200/leagues/${DEMO_LEAGUE_SLUG}/tournaments/${tournamentSlug(stage)}`,
        ),
      ].join("\n"),
    );
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
