import { config } from "dotenv";
import { Db, MongoClient, ObjectId } from "mongodb";
import { join } from "path";
import { Rng } from "../draft-sim/rng";

config({ path: join(__dirname, "..", "..", ".env") });

const LOCAL_MONGO = "mongodb://127.0.0.1:27017/?directConnection=true";
const LEAGUE_SLUG = "test-league";
const TOURNAMENT_SLUG = "power-rankings-test";
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const ROUNDS = 7;
const MAX_GRADE = 13;
const FACTORS = ["speed", "hazards", "defense", "coverage", "wincons"] as const;
const BLURBS = [
  "Speed control for days.",
  "Hazard stack looks scary.",
  "Too many Ground weaknesses.",
  "One bad matchup away from sweeping the league.",
  "Paper thin on the special side.",
  "Best picks of the draft, no contest.",
  "Overpaid for the first round.",
  "Sleeper team, watch out.",
];

type Options = {
  source: string;
  database: string;
  me: string | null;
  fans: number;
  seed: number;
  preseason: boolean;
  remove: boolean;
};

type SeededTeam = {
  id: ObjectId;
  pool: ObjectId;
  roster: string[];
  coachAccounts: string[];
  quality: number;
};

function parseArgs(argv: string[]): Options {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const [key, inline] = arg.slice(2).split("=");
    if (inline !== undefined) values.set(key, inline);
    else if (argv[i + 1] && !argv[i + 1].startsWith("--"))
      values.set(key, argv[++i]);
    else flags.add(key);
  }
  return {
    source: values.get("source") ?? "pdbl/s3-singles",
    database: values.get("db") ?? "draftzone_dev",
    me: values.get("me") ?? null,
    fans: Number(values.get("fans") ?? 14),
    seed: Number(values.get("seed") ?? 7),
    preseason: flags.has("preseason"),
    remove: flags.has("remove"),
  };
}

function assertLocalDatabase(name: string): void {
  if (!/^draftzone_(dev|sim|test)[a-z0-9_]*$/.test(name))
    throw new Error(
      `Refusing to write to "${name}": this script only writes to local databases named draftzone_dev, draftzone_sim* or draftzone_test*`,
    );
}

async function connect(): Promise<MongoClient> {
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
  return client;
}

async function removeExisting(db: Db): Promise<boolean> {
  const league = await db.collection("leagues").findOne({ slug: LEAGUE_SLUG });
  if (!league) return false;
  const tournaments = await db
    .collection("leaguetournaments")
    .find({ league: league._id })
    .project({ _id: 1 })
    .toArray();
  const ids = tournaments.map((tournament) => tournament._id);
  const teams = await db
    .collection("leagueteams")
    .find({ tournamentId: { $in: ids } })
    .project({ _id: 1 })
    .toArray();
  const teamIds = teams.map((team) => team._id);

  await db.collection("leaguecoaches").deleteMany({
    $or: [{ teamId: { $in: teamIds } }, { tournamentId: { $in: ids } }],
  });
  await db.collection("leagueteams").deleteMany({ tournamentId: { $in: ids } });
  await db.collection("leaguedrafts").deleteMany({ tournamentId: { $in: ids } });
  await db.collection("leaguestages").deleteMany({ tournament: { $in: ids } });
  await db.collection("leaguematchups").deleteMany({ tournamentId: { $in: ids } });
  for (const collection of [
    "rankingballots",
    "rankinggradeevents",
    "rankingsnapshots",
  ])
    await db.collection(collection).deleteMany({ tournament: { $in: ids } });
  await db.collection("leaguetierlists").deleteMany({
    $or: [{ tournament: { $in: ids } }, { "owner.league": league._id }],
  });
  await db.collection("leaguetournaments").deleteMany({ league: league._id });
  await db.collection("leagues").deleteOne({ _id: league._id });
  return true;
}

async function resolveMe(
  db: Db,
  me: string,
): Promise<{ account: string; name: string }> {
  const matches = await db
    .collection("users")
    .find({
      $or: [
        { username: me },
        { displayName: me },
        { "discord.username": me },
      ],
    })
    .collation({ locale: "en", strength: 2 })
    .sort({ lastLogin: -1 })
    .toArray();
  const [user, ...skipped] = matches;
  if (!user)
    throw new Error(
      `No user with username, display name or Discord name "${me}" in this database`,
    );
  if (skipped.length)
    console.log(
      `"${me}" matches ${matches.length} accounts; using ${user._id.toHexString()} (${user.auth0Sub}), the most recent sign-in`,
    );
  const internal = process.env.ACCOUNT_ID_MODE === "internal";
  return {
    account: internal ? user._id.toHexString() : user.auth0Sub,
    name: user.displayName ?? user.username ?? me,
  };
}

function clampGrade(value: number): number {
  return Math.min(MAX_GRADE, Math.max(0, Math.round(value)));
}

function factorsFor(rng: Rng, quality: number): Record<string, number> {
  const base = 1 + (quality / MAX_GRADE) * 4;
  return Object.fromEntries(
    FACTORS.map((factor) => [
      factor,
      Math.min(5, Math.max(1, Math.round(base + rng.between(-1.5, 1.5)))),
    ]),
  );
}

async function seedGrades(
  db: Db,
  rng: Rng,
  tournamentId: ObjectId,
  teams: SeededTeam[],
  graders: string[],
  window: { from: Date; cutoff: Date; now: Date },
  preseason: boolean,
): Promise<{ ballots: number; events: number }> {
  const events: Record<string, unknown>[] = [];
  const ballots: Record<string, unknown>[] = [];
  const span = window.cutoff.getTime() - window.from.getTime();

  for (const account of graders) {
    const bias = rng.between(-1, 1);
    const coverage = rng.between(0.4, 0.95);
    const grades: {
      team: ObjectId;
      pool: ObjectId;
      grade: number;
      factors?: Record<string, number>;
      note?: string;
    }[] = [];

    for (const team of teams) {
      if (!rng.chance(coverage)) continue;
      const own = team.coachAccounts.includes(account);
      const first = clampGrade(
        team.quality + bias + rng.between(-2.5, 2.5) + (own ? 2 : 0),
      );
      const factors = rng.chance(0.35) ? factorsFor(rng, first) : undefined;
      const note = rng.chance(0.08) ? rng.pick(BLURBS) : undefined;
      const at = new Date(window.from.getTime() + rng.next() * span * 0.95);
      events.push({
        tournament: tournamentId,
        account,
        team: team.id,
        pool: team.pool,
        grade: first,
        factors,
        own,
        roster: team.roster,
        at,
      });

      let grade = first;
      if (preseason && rng.chance(0.25)) {
        grade = clampGrade(first + rng.pick([-2, -1, 1, 2]));
        events.push({
          tournament: tournamentId,
          account,
          team: team.id,
          pool: team.pool,
          grade,
          factors,
          own,
          roster: team.roster,
          at: new Date(
            window.cutoff.getTime() +
              rng.next() * (window.now.getTime() - window.cutoff.getTime()),
          ),
        });
      }
      grades.push({ team: team.id, pool: team.pool, grade, factors, note });
    }

    if (!grades.length) continue;
    grades.sort((a, b) => b.grade - a.grade);
    ballots.push({
      tournament: tournamentId,
      account,
      grades: grades.map((grade, order) => ({ ...grade, order })),
      createdAt: window.from,
      updatedAt: window.now,
    });
  }

  if (events.length) await db.collection("rankinggradeevents").insertMany(events);
  if (ballots.length) await db.collection("rankingballots").insertMany(ballots);
  return { ballots: ballots.length, events: events.length };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  assertLocalDatabase(options.database);
  const client = await connect();
  const db = client.db(options.database);
  console.log(`Connected to ${LOCAL_MONGO} / ${options.database}`);

  try {
    const removed = await removeExisting(db);
    if (removed) console.log(`Removed the previous ${LEAGUE_SLUG}`);
    if (options.remove) return;

    const [sourceLeagueSlug, sourceTournamentSlug] = options.source.split("/");
    const sourceLeague = await db
      .collection("leagues")
      .findOne({ slug: sourceLeagueSlug });
    const sourceTournament = sourceLeague
      ? await db.collection("leaguetournaments").findOne({
          league: sourceLeague._id,
          slug: sourceTournamentSlug,
        })
      : null;
    if (!sourceTournament?.tierList)
      throw new Error(`No tournament with a tier list at "${options.source}"`);
    const sourceTierList = await db
      .collection("leaguetierlists")
      .findOne({ _id: sourceTournament.tierList });
    if (!sourceTierList) throw new Error(`The tier list of ${options.source} is missing`);

    const rng = new Rng(options.seed);
    const me = options.me ? await resolveMe(db, options.me) : null;
    const now = new Date();
    const cutoff = options.preseason
      ? new Date(now.getTime() - DAY)
      : new Date(now.getTime() + WEEK);
    const seasonStart = new Date(cutoff.getTime() - WEEK);
    const draftEnd = new Date(seasonStart.getTime() - 4 * DAY);
    const draftStart = new Date(draftEnd.getTime() - 2 * DAY);

    const leagueId = new ObjectId();
    const tournamentId = new ObjectId();
    const tierListId = new ObjectId();
    const owner = me?.account ?? "test|owner";

    await db.collection("leagues").insertOne({
      _id: leagueId,
      name: "Test League",
      slug: LEAGUE_SLUG,
      owner,
      ownerName: me?.name ?? "Test Owner",
      organizers: [],
      listed: false,
      createdAt: now,
      updatedAt: now,
    });

    const {
      _id: _tierListId,
      slug: _tierListSlug,
      ...tierListRest
    } = sourceTierList;
    await db.collection("leaguetierlists").insertOne({
      ...tierListRest,
      _id: tierListId,
      slug: `${TOURNAMENT_SLUG}-tier-list`,
      name: `Test copy of ${sourceTierList.name}`,
      owner: { kind: "league", league: leagueId },
      tournament: tournamentId,
      createdAt: now,
      updatedAt: now,
    });

    const {
      _id: _tournamentId,
      slug: _tournamentSlug,
      discordSettings: _discordSettings,
      discordLinkCode: _discordLinkCode,
      discord: _discord,
      owner: _owner,
      organizers: _organizers,
      teams: _teams,
      archived: _archived,
      completedAt: _completedAt,
      finalOrganizers: _finalOrganizers,
      logSeq: _logSeq,
      ...tournamentRest
    } = sourceTournament;
    await db.collection("leaguetournaments").insertOne({
      ...tournamentRest,
      _id: tournamentId,
      slug: TOURNAMENT_SLUG,
      name: `Power Rankings Test (${sourceTournament.name})`,
      league: leagueId,
      tierList: tierListId,
      stages: [],
      currentStageIndex: -1,
      rounds: Array.from({ length: ROUNDS }, (_, index) => ({
        _id: new ObjectId(),
        name: `Week ${index + 1}`,
        matchDeadline: new Date(cutoff.getTime() + index * WEEK),
      })),
      currentRoundIndex: options.preseason ? 0 : -1,
      trades: [],
      signUpQuestions: [],
      signUpDeadline: new Date(draftStart.getTime() - DAY),
      draftStart,
      draftEnd,
      seasonStart,
      seasonEnd: new Date(cutoff.getTime() + ROUNDS * WEEK),
      createdAt: now,
      updatedAt: now,
    });

    const sourceDrafts = await db
      .collection("leaguedrafts")
      .find({ tournamentId: sourceTournament._id })
      .sort({ name: 1 })
      .toArray();
    const teams: SeededTeam[] = [];
    let teamNumber = 0;

    for (const sourceDraft of sourceDrafts) {
      const draftId = new ObjectId();
      const {
        _id: _draftId,
        channelId: _channelId,
        skipTime: _skipTime,
        remainingTime: _remainingTime,
        ...draftRest
      } = sourceDraft;
      const sourceTeams = await db
        .collection("leagueteams")
        .find({ draftId: sourceDraft._id, "pickLog.0": { $exists: true } })
        .toArray();

      const teamOrder: ObjectId[] = [];
      for (const sourceTeam of sourceTeams) {
        teamNumber += 1;
        const teamId = new ObjectId();
        const coachId = new ObjectId();
        const coachAccount = `test|coach-${teamNumber}`;
        const coachAccounts = [coachAccount];
        const coaches: Record<string, unknown>[] = [
          {
            _id: coachId,
            auth0Id: coachAccount,
            name: `Test Coach ${teamNumber}`,
            gameName: `tester${teamNumber}`,
            timezone: "UTC",
            experience: "",
            droppedBefore: false,
            confirmed: true,
            status: "approved",
            tournamentId,
            teamId,
            signedUpAt: now,
            createdAt: now,
            updatedAt: now,
          },
        ];
        if (me && teamNumber === 1) {
          coachAccounts.push(me.account);
          coaches.push({
            ...coaches[0],
            _id: new ObjectId(),
            auth0Id: me.account,
            name: me.name,
            gameName: me.name,
          });
        }
        await db.collection("leaguecoaches").insertMany(coaches);

        const pickLog = (sourceTeam.pickLog ?? []).map(
          (entry: Record<string, unknown>) => ({ ...entry, picker: coachId }),
        );
        await db.collection("leagueteams").insertOne({
          _id: teamId,
          slug: `test-team-${teamNumber}`,
          tournamentId,
          draftId,
          primaryCoach: coachId,
          teamName: sourceTeam.teamName,
          logo: sourceTeam.logo,
          status: "approved",
          picks: [],
          pickLog,
          skipCount: 0,
          nameHistory: [],
          createdAt: now,
          updatedAt: now,
        });
        teamOrder.push(teamId);
        teams.push({
          id: teamId,
          pool: draftId,
          roster: pickLog.map(
            (entry: { pokemon: { id: string } }) => entry.pokemon.id,
          ),
          coachAccounts,
          quality: rng.between(2, 12),
        });
      }

      await db.collection("leaguedrafts").insertOne({
        ...draftRest,
        _id: draftId,
        tournamentId,
        status: "COMPLETED",
        teamOrder,
        eventLog: [],
        picksVisibleTo: "everyone",
        createdAt: now,
        updatedAt: now,
      });
    }

    const graders = [
      ...Array.from({ length: options.fans }, (_, i) => `test|fan-${i + 1}`),
      ...teams.slice(0, 4).flatMap((team) => team.coachAccounts.slice(0, 1)),
    ];
    const graded = await seedGrades(
      db,
      rng,
      tournamentId,
      teams,
      graders,
      { from: draftEnd, cutoff, now },
      options.preseason,
    );

    console.log(
      [
        `Seeded ${LEAGUE_SLUG}/${TOURNAMENT_SLUG} from ${options.source}:`,
        `  ${sourceDrafts.length} pools, ${teams.length} teams`,
        `  ${graded.ballots} ballots, ${graded.events} grade events from ${graders.length} graders`,
        `  preseason cutoff ${cutoff.toISOString()} (${options.preseason ? "passed, the snapshot is taken on the first page load" : "a week away"})`,
        me
          ? `  ${me.name} owns the league and co-coaches ${teams.length ? "the first team" : "nothing"}`
          : "  run with --me <username> to own the league and co-coach the first team",
        `  http://localhost:4200/leagues/${LEAGUE_SLUG}/tournaments/${TOURNAMENT_SLUG}/power-rankings`,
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
