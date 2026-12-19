import { Db, MongoClient, ObjectId } from "mongodb";
import { OrderProgression } from "../../src/modules/draft/domain/progression";
import { Rng } from "./rng";

export type SimTeam = {
  id: string;
  name: string;
  coachIds: string[];
  subs: string[];
};

export type SimTier = { id: string; name: string; cost: number | null };

export type SimPokemon = {
  id: string;
  name: string;
  tierId: string | null;
  cost: number | null;
  banned: boolean;
  addons: { name: string; cost: number }[];
};

export type SimWorld = {
  database: string;
  leagueSlug: string;
  tournamentSlug: string;
  poolSlug: string;
  draftId: string;
  tournamentId: string;
  ownerSub: string;
  organizerSub: string;
  teams: SimTeam[];
  rounds: number;
  minPicks: number;
  pointTotal: number | null;
  timerLength: number;
  orderProgression: OrderProgression;
  tiers: SimTier[];
  pokemon: SimPokemon[];
  source: string;
};

export type SeedOptions = {
  sourceDatabase: string;
  targetDatabase: string;
  source: string;
  teamCount: number;
  coCoachTeams: number;
  timerLength: number;
  rounds?: number;
  points?: number;
  allowRemovals: boolean;
  pause?: { start: Date; end: Date };
  bank?: SimBank;
  orderProgression: OrderProgression;
  rng: Rng;
};

export type SimBank = { start: number; perPick: number; turnLimit?: number };

const LEAGUE_SLUG = "draft-sim";
const TOURNAMENT_SLUG = "sim-cup";
const POOL_SLUG = "sim-pool";

export function assertSimDatabase(name: string): void {
  if (!/^draftzone_sim[a-z0-9_]*$/.test(name))
    throw new Error(
      `Refusing to write to database "${name}": the simulator only writes to databases named draftzone_sim*`,
    );
}

async function findSource(db: Db, source: string) {
  const [leagueSlug, tournamentSlug] = source.split("/");
  const league = await db.collection("leagues").findOne({ slug: leagueSlug });
  if (!league) throw new Error(`No league "${leagueSlug}" in the source database`);
  const tournament = await db
    .collection("leaguetournaments")
    .findOne({ slug: tournamentSlug, league: league._id });
  if (!tournament)
    throw new Error(`No tournament "${tournamentSlug}" in league "${leagueSlug}"`);
  if (!tournament.tierList)
    throw new Error(`Tournament "${source}" has no tier list`);
  const tierList = await db
    .collection("leaguetierlists")
    .findOne({ _id: tournament.tierList });
  if (!tierList) throw new Error(`Tier list for "${source}" is missing`);
  return { tournament, tierList };
}

export async function seedWorld(
  client: MongoClient,
  options: SeedOptions,
): Promise<SimWorld> {
  assertSimDatabase(options.targetDatabase);
  const source = client.db(options.sourceDatabase);
  const target = client.db(options.targetDatabase);
  const { tournament: sourceTournament, tierList: sourceTierList } =
    await findSource(source, options.source);

  await target.dropDatabase();

  const now = new Date();
  const leagueId = new ObjectId();
  const tournamentId = new ObjectId();
  const tierListId = new ObjectId();
  const draftId = new ObjectId();
  const ownerSub = "sim|owner";
  const organizerSub = "sim|organizer";
  const accounts = new Map<string, { _id: ObjectId; displayName: string }>();
  const accountFor = (signIn: string, displayName: string): string => {
    let account = accounts.get(signIn);
    if (!account) {
      account = { _id: new ObjectId(), displayName };
      accounts.set(signIn, account);
    }
    return account._id.toHexString();
  };

  await target.collection("leagues").insertOne({
    _id: leagueId,
    name: "Draft Sim League",
    slug: LEAGUE_SLUG,
    owner: accountFor(ownerSub, "Sim Owner"),
    ownerName: "Sim Owner",
    organizers: [
      { sub: accountFor(organizerSub, "Sim Organizer"), name: "Sim Organizer" },
    ],
    listed: false,
    createdAt: now,
    updatedAt: now,
  });

  const {
    _id: _sourceTierListId,
    slug: _sourceTierListSlug,
    ...tierListRest
  } = sourceTierList;
  await target.collection("leaguetierlists").insertOne({
    ...tierListRest,
    _id: tierListId,
    slug: "sim-tier-list",
    name: `Sim copy of ${sourceTierList.name}`,
    owner: { sub: accountFor(ownerSub, "Sim Owner") },
    editableBy: leagueId,
    createdAt: now,
    updatedAt: now,
  });

  const rounds = options.rounds ?? sourceTournament.draftCount.max;
  const minPicks = Math.min(sourceTournament.draftCount.min, rounds);
  const pointTotal =
    options.points ??
    (typeof sourceTournament.pointTotal === "number" ? sourceTournament.pointTotal : null);
  const {
    _id: _sourceTournamentId,
    slug: _sourceTournamentSlug,
    discordSettings: _discordSettings,
    discordLinkCode: _discordLinkCode,
    discord: _discord,
    owner: _owner,
    organizers: _organizers,
    teams: _teams,
    archived: _archived,
    completedAt: _completedAt,
    finalOrganizers: _finalOrganizers,
    tierListPin: _tierListPin,
    ...tournamentRest
  } = sourceTournament;
  await target.collection("leaguetournaments").insertOne({
    ...tournamentRest,
    _id: tournamentId,
    slug: TOURNAMENT_SLUG,
    name: `Draft Sim (${sourceTournament.name})`,
    phase: "roster-locked",
    league: leagueId,
    tierList: tierListId,
    draftCount: { min: minPicks, max: rounds },
    pointTotal,
    stages: [],
    currentStageIndex: -1,
    rounds: [],
    currentRoundIndex: -1,
    trades: [],
    signUpQuestions: [],
    signUpAccess: "open",
    signUpDeadline: new Date(now.getTime() - 24 * 60 * 60 * 1000),
    draftClock: {
      ...(tournamentRest.draftClock ?? {}),
      ...(options.pause
        ? {
            pauseHours: {
              mode: "fixed",
              start: options.pause.start.toISOString().slice(11, 16),
              end: options.pause.end.toISOString().slice(11, 16),
              timezone: "UTC",
            },
          }
        : {}),
      ...(options.bank ? { mode: "bank", bank: options.bank } : { mode: "turn" }),
    },
    createdAt: now,
    updatedAt: now,
  });

  const teams: SimTeam[] = [];
  const coCoached = new Set(
    options.rng
      .shuffle([...Array(options.teamCount).keys()])
      .slice(0, options.coCoachTeams),
  );
  for (let index = 0; index < options.teamCount; index++) {
    const number = index + 1;
    const teamId = new ObjectId();
    const coachSubs = [`sim|coach-${number}`];
    if (coCoached.has(index)) coachSubs.push(`sim|cocoach-${number}`);
    const coachIds = coachSubs.map(() => new ObjectId());
    await target.collection("leaguecoaches").insertMany(
      coachSubs.map((sub, seat) => ({
        _id: coachIds[seat],
        auth0Id: accountFor(
          sub,
          seat === 0 ? `Coach ${number}` : `Co-Coach ${number}`,
        ),
        name: seat === 0 ? `Coach ${number}` : `Co-Coach ${number}`,
        gameName: `sim${number}${seat ? "b" : ""}`,
        timezone: "UTC",
        experience: "",
        droppedBefore: false,
        confirmed: true,
        teamId,
        signedUpAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const name = `Sim Team ${number}`;
    await target.collection("leagueteams").insertOne({
      _id: teamId,
      slug: `sim-team-${number}`,
      tournamentId,
      draftId,
      primaryCoach: coachIds[0],
      teamName: name,
      status: "approved",
      picks: [],
      pickLog: [],
      skipCount: 0,
      nameHistory: [],
      createdAt: now,
      updatedAt: now,
    });
    teams.push({
      id: teamId.toHexString(),
      name,
      coachIds: coachIds.map((id) => id.toHexString()),
      subs: coachSubs,
    });
  }

  await target.collection("users").insertMany(
    [...accounts].map(([signIn, { _id, displayName }]) => ({
      _id,
      auth0Sub: signIn,
      displayName,
      joined: now,
      lastLogin: now,
      lastCheckedAdsAt: new Date(0),
      settings: {},
      roles: [],
    })),
  );

  await target.collection("leaguedrafts").insertOne({
    _id: draftId,
    slug: POOL_SLUG,
    name: "Sim Pool",
    tournamentId,
    status: "PRE_DRAFT",
    sequentialTurns: true,
    orderProgression: options.orderProgression,
    counter: 0,
    pickVersion: 0,
    skipTimerPenalty: 30,
    timerLength: options.timerLength,
    noTimer: false,
    useRandomSeeding: true,
    teamOrder: [],
    picksVisibleTo: "everyone",
    allowDuplicates: false,
    allowRemovals: options.allowRemovals,
    createdAt: now,
    updatedAt: now,
  });

  const tiers: SimTier[] = (sourceTierList.tiers ?? []).map(
    (tier: { _id: ObjectId; name: string; cost?: number | null }) => ({
      id: tier._id.toHexString(),
      name: tier.name,
      cost: typeof tier.cost === "number" && Number.isFinite(tier.cost) ? tier.cost : null,
    }),
  );
  const unpriced = tiers.filter((tier) => tier.cost === null).map((tier) => `"${tier.name}"`);
  if (unpriced.length)
    throw new Error(
      `${sourceTierList.name} has tiers with no cost (${unpriced.join(", ")}); the draft would refuse to start. Run scripts/migrate-banned-tiers.ts on ${options.sourceDatabase} or price them.`,
    );
  const tierById = new Map(tiers.map((tier) => [tier.id, tier]));
  const pokemon: SimPokemon[] = Object.entries(
    (sourceTierList.pokemon ?? {}) as Record<
      string,
      {
        name: string;
        tierId?: ObjectId;
        banned?: boolean;
        addons?: { name: string; cost: number }[];
      }
    >,
  ).map(([id, entry]) => {
    const tierId =
      entry.tierId && tierById.has(entry.tierId.toHexString())
        ? entry.tierId.toHexString()
        : null;
    return {
      id,
      name: entry.name,
      tierId,
      cost: tierId ? (tierById.get(tierId)?.cost ?? null) : null,
      banned: entry.banned === true,
      addons: (entry.addons ?? []).map(({ name, cost }) => ({ name, cost })),
    };
  });

  return {
    database: options.targetDatabase,
    leagueSlug: LEAGUE_SLUG,
    tournamentSlug: TOURNAMENT_SLUG,
    poolSlug: POOL_SLUG,
    draftId: draftId.toHexString(),
    tournamentId: tournamentId.toHexString(),
    ownerSub,
    organizerSub,
    teams,
    rounds,
    minPicks,
    pointTotal,
    timerLength: options.timerLength,
    orderProgression: options.orderProgression,
    tiers,
    pokemon,
    source: options.source,
  };
}
