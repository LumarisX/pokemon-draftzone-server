import { createHash } from "crypto";
import { ObjectId } from "mongodb";
import {
  computeTournamentOutcomes,
  FinalResult,
  OutcomeRepositories,
} from "@modules/tournament/sub-modules/hosted-tournament/tournament-outcomes";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import {
  DEMO_BUDGET,
  DEMO_FORMAT,
  DEMO_RULES,
  DEMO_RULESET,
  DEMO_TEAMS,
  DEMO_VIEWER_TEAM,
  DemoTeam,
} from "./league";
import {
  DEMO_TRADES,
  DemoMatch,
  DemoSeason,
  PLAYOFF_TEAMS,
  REGULAR_WEEKS,
  RIVALRY_WEEK,
  Side,
  winnerOf,
} from "./season";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ROUNDS = DEMO_TEAMS[0].picks.length;
const TURN_SECONDS = 4 * 60 * 60;
const ON_THE_CLOCK_LEFT = 102 * MINUTE;
const DRAFT_ROUND = 6;
const QUEUED = [[], ["gliscor", "donphan"], ["slowkinggalar", "slowbro"]];
const EVENING_UTC = 0;
const MIDNIGHT_UTC = 4 * HOUR + 59 * MINUTE;
const REPORTED_MATCH = `week-${RIVALRY_WEEK}-2`;
const EARLY_APPROVALS = 5;
const EARLY_APPLICATIONS = 7;
const SIDES = ["side1", "side2"] as const;

function teamLogo(team: DemoTeam): string {
  return `/assets/demo/logos/${team.key}.webp`;
}

function nearest(time: number, clock: number): number {
  return Math.round((time - clock) / DAY) * DAY + clock;
}

export const TIER_LIST_VERSION = 1;

export const DAY_OF = {
  created: -15,
  signUpsOpen: -14,
  deadline: 0,
  draftStart: 1,
  draftEnd: 6,
  seasonStart: 7,
};
export const weekStart = (week: number) => DAY_OF.seasonStart + (week - 1) * 7;
const SEASON_END = weekStart(REGULAR_WEEKS + 3);

export const DEMO_STAGES = [
  { key: "sign-ups", name: "Sign-Ups", phase: "signups", day: -3 },
  { key: "draft", name: "Draft", phase: "drafting", day: 4 },
  {
    key: "mid-season",
    name: "Mid-Season",
    phase: "matches",
    day: weekStart(RIVALRY_WEEK) + 2,
  },
  {
    key: "playoffs",
    name: "Playoffs",
    phase: "matches",
    day: weekStart(REGULAR_WEEKS + 2) + 2,
  },
  {
    key: "finished",
    name: "Finished",
    phase: "completed",
    day: SEASON_END + 2,
  },
] as const;
export type DemoStage = (typeof DEMO_STAGES)[number];

export function demoId(...parts: (string | number)[]): ObjectId {
  return new ObjectId(
    createHash("sha256")
      .update(["demo-league", ...parts].join(":"))
      .digest("hex")
      .slice(0, 24),
  );
}

export const tournamentSlug = (stage: DemoStage) => `demo-${stage.key}`;
export const accountId = (key: string) => demoId("account", key).toHexString();
export const OWNER = accountId("organizer");
const coachAccount = accountId;
const teamId = (stage: DemoStage, team: string) =>
  demoId(stage.key, "team", team);
const coachId = (stage: DemoStage, team: string) =>
  demoId(stage.key, "coach", team);
const matchId = (stage: DemoStage, key: string) =>
  demoId(stage.key, "match", key);
const roundId = (stage: DemoStage, week: number) =>
  demoId(stage.key, "round", week);

type Doc = Record<string, unknown> & { _id: ObjectId };
type PickPlan = {
  team: string;
  pokemon: string;
  tier: string;
  overall: number;
};

export type StageDocs = {
  tournament: Doc;
  draft: Doc;
  teams: Doc[];
  coaches: Doc[];
  applications: Doc[];
  stages: Doc[];
  matchups: Doc[];
  logs: Doc[];
};

function draftPicks(): PickPlan[] {
  return Array.from({ length: ROUNDS }, (_, round) => {
    const order = round % 2 ? [...DEMO_TEAMS].reverse() : DEMO_TEAMS;
    return order.map((team, index) => ({
      team: team.key,
      pokemon: team.picks[round][0],
      tier: team.picks[round][1],
      overall: round * DEMO_TEAMS.length + index,
    }));
  }).flat();
}

function matchDay(match: DemoMatch): number {
  if (match.week === REGULAR_WEEKS + 2) return weekStart(match.week) + 3.1;
  if (match.week === RIVALRY_WEEK && involves(match, DEMO_VIEWER_TEAM))
    return weekStart(match.week) + 3.2;
  if (match.week === RIVALRY_WEEK && match.position === 0)
    return weekStart(match.week) + 1.1;
  if (match.key === REPORTED_MATCH) return weekStart(match.week) + 1.6;
  return (
    weekStart(match.week) + 2.5 + ((match.position * 5 + match.week) % 7) * 0.55
  );
}

function involves(match: DemoMatch, team: string): boolean {
  return match.side1 === team || match.side2 === team;
}

function gameResult(match: DemoMatch) {
  const { game } = match;
  const side = (key: Side) => {
    const pokemon = Object.fromEntries(
      game.lineups[key].map((id) => {
        const mine = game.kos.filter(
          (ko) => ko.attacker.team === key && ko.attacker.pokemon === id,
        );
        const indirect = mine.filter((ko) => ko.indirect).length;
        const fainted = game.kos.some(
          (ko) => ko.victim.team === key && ko.victim.pokemon === id,
        );
        return [
          id,
          {
            kills: { direct: mine.length - indirect, indirect, teammate: 0 },
            status: fainted ? "fainted" : "survived",
          },
        ];
      }),
    );
    const left = Object.values(pokemon).filter(
      (line) => line.status !== "fainted",
    ).length;
    return { score: left, pokemon };
  };
  return {
    winner: game.winner,
    kos: game.kos,
    side1: side("side1"),
    side2: side("side2"),
  };
}

export function buildStage(
  season: DemoSeason,
  stage: DemoStage,
  leagueId: ObjectId,
  tierListId: ObjectId,
  now: Date,
): StageDocs {
  const at = (day: number) => new Date(now.getTime() + (day - stage.day) * DAY);
  const happened = (day: number) => day <= stage.day;
  const deadline = (day: number) =>
    new Date(nearest(at(day).getTime(), MIDNIGHT_UTC));
  const evening = (day: number, slot = 0) => {
    const time = nearest(at(day).getTime(), EVENING_UTC + slot * 30 * MINUTE);
    if (happened(day))
      return new Date(time > now.getTime() ? time - DAY : time);
    return new Date(time < now.getTime() + DAY ? time + DAY : time);
  };
  const tournamentId = demoId(stage.key, "tournament");
  const draftId = demoId(stage.key, "draft");
  const regularId = demoId(stage.key, "stage", "regular");
  const playoffsId = demoId(stage.key, "stage", "playoffs");
  const slug = tournamentSlug(stage);
  const drafted = happened(DAY_OF.draftEnd);
  const drafting = stage.phase === "drafting";
  const signingUp = stage.phase === "signups";
  const completed = stage.phase === "completed";

  const viewerIndex = DEMO_TEAMS.findIndex(
    (team) => team.key === DEMO_VIEWER_TEAM,
  );
  const lastRound = DRAFT_ROUND - 1;
  const midDraftCounter =
    lastRound * DEMO_TEAMS.length +
    (lastRound % 2 ? DEMO_TEAMS.length - 1 - viewerIndex : viewerIndex);
  const allPicks = draftPicks();
  const counter = drafted ? allPicks.length : drafting ? midDraftCounter : 0;
  const picks = allPicks.slice(0, counter);
  const draftFrom = evening(DAY_OF.draftStart).getTime();
  const draftTo = drafting
    ? now.getTime() - (TURN_SECONDS * 1000 - ON_THE_CLOCK_LEFT)
    : deadline(DAY_OF.draftEnd).getTime();
  const pickedAt = (overall: number) =>
    new Date(draftFrom + ((overall + 1) / counter) * (draftTo - draftFrom));

  const applied = signingUp
    ? DEMO_TEAMS.filter((team) => team.key !== "jacksonville-manectrics").slice(
        0,
        EARLY_APPLICATIONS,
      )
    : DEMO_TEAMS;
  const approved = signingUp ? applied.slice(0, EARLY_APPROVALS) : applied;
  const appliedAt = (index: number) => at(DAY_OF.signUpsOpen + 1 + index * 1.4);
  const stamps = (created: Date, updated = created) => ({
    createdAt: created,
    updatedAt: updated,
  });

  const coaches: Doc[] = approved.map((team, index) => ({
    _id: coachId(stage, team.key),
    auth0Id: coachAccount(team.key),
    name: team.coach,
    gameName: "",
    timezone: team.timezone,
    experience: "",
    droppedBefore: false,
    confirmed: true,
    teamId: teamId(stage, team.key),
    signedUpAt: appliedAt(index),
    ...stamps(appliedAt(index)),
  }));

  const teams: Doc[] = approved.map((team, index) => ({
    _id: teamId(stage, team.key),
    slug: `${slug}-${team.key}`,
    tournamentId,
    draftId,
    primaryCoach: coachId(stage, team.key),
    teamName: team.name,
    logo: teamLogo(team),
    status: "approved",
    picks:
      drafting && team.key === DEMO_VIEWER_TEAM
        ? QUEUED.map((round) => round.map((pokemonId) => ({ pokemonId })))
        : [],
    pickLog: picks
      .filter((pick) => pick.team === team.key)
      .map((pick) => ({
        pokemon: { id: pick.pokemon },
        timestamp: pickedAt(pick.overall),
        picker: coachId(stage, team.key),
      })),
    skipCount: 0,
    nameHistory: [],
    ...stamps(appliedAt(index)),
  }));

  const applications: Doc[] = applied.map((team, index) => {
    const seated = approved.includes(team);
    return {
      _id: demoId(stage.key, "application", team.key),
      tournamentId,
      auth0Id: coachAccount(team.key),
      name: team.coach,
      gameName: "",
      timezone: team.timezone,
      experience: "",
      droppedBefore: false,
      confirmed: true,
      preferredTeamName: team.name,
      preferredLogo: teamLogo(team),
      intent: "team",
      status: seated ? "approved" : "pending",
      answers: [],
      submittedAt: appliedAt(index),
      ...(seated
        ? {
            resultingTeamId: teamId(stage, team.key),
            resultingCoachId: coachId(stage, team.key),
            decidedBy: OWNER,
            decidedAt: new Date(appliedAt(index).getTime() + 5 * HOUR),
          }
        : {}),
      ...stamps(appliedAt(index)),
    };
  });

  const draft: Doc = {
    _id: draftId,
    slug: "main",
    name: "Main Pool",
    tournamentId,
    status: signingUp ? "PRE_DRAFT" : drafting ? "IN_PROGRESS" : "COMPLETED",
    playingAt: null,
    sequentialTurns: true,
    orderProgression: "snake",
    counter,
    pickVersion: counter,
    skipTimerPenalty: 30,
    turnPauses: [],
    timerLength: TURN_SECONDS,
    noTimer: false,
    useRandomSeeding: true,
    teamOrder: approved.map((team) => teamId(stage, team.key)),
    orderDrawnAt: signingUp ? null : evening(DAY_OF.draftStart),
    ...(signingUp ? {} : { orderDrawTrigger: "start" }),
    orderRevealAt: null,
    picksVisibleTo: "everyone",
    allowDuplicates: false,
    allowRemovals: false,
    draftStart: evening(DAY_OF.draftStart),
    draftEnd: deadline(DAY_OF.draftEnd),
    ...(drafting
      ? {
          turnLength: TURN_SECONDS,
          skipTime: new Date(now.getTime() + ON_THE_CLOCK_LEFT),
        }
      : {}),
    ...stamps(at(DAY_OF.created)),
  };

  const rounds = Array.from({ length: REGULAR_WEEKS + 2 }, (_, index) => ({
    _id: roundId(stage, index + 1),
    name:
      index < REGULAR_WEEKS
        ? `Round ${index + 1}`
        : index === REGULAR_WEEKS
          ? "Semifinals"
          : "Final",
    matchDeadline: deadline(weekStart(index + 2)),
  }));

  const stages: Doc[] = [];
  const matchups: Doc[] = [];
  let firstResultAt: Date | null = null;
  if (drafted) {
    const semifinalsSet = happened(weekStart(REGULAR_WEEKS + 1));
    stages.push(
      {
        _id: regularId,
        slug: `${slug}-regular-season`,
        tournamentId,
        order: 0,
        name: "Regular Season",
        type: "round-robin",
        public: true,
        entrants: DEMO_TEAMS.map((team) => ({
          kind: "team",
          team: teamId(stage, team.key),
        })),
        seedingLog: [],
        drawPool: [],
        ...stamps(at(DAY_OF.draftEnd)),
      },
      {
        _id: playoffsId,
        slug: `${slug}-playoffs`,
        tournamentId,
        order: 1,
        name: "Playoffs",
        type: "single-elimination",
        public: true,
        entrants: Array.from({ length: PLAYOFF_TEAMS }, (_, index) => ({
          kind: "place",
          sourceStage: regularId,
          place: index + 1,
          ...(semifinalsSet
            ? { team: teamId(stage, season.playoffSeeds[index]) }
            : {}),
        })),
        seedingLog: [],
        drawPool: [],
        ...stamps(at(DAY_OF.draftEnd)),
      },
    );

    const seedOf = new Map(
      DEMO_TEAMS.map((team, index) => [team.key, index + 1]),
    );
    const semifinalSlots: Record<string, [number, number]> = {
      "semifinal-1": [1, 4],
      "semifinal-2": [2, 3],
    };
    for (const match of [
      ...season.regular,
      ...season.semifinals,
      season.final,
    ]) {
      const day = matchDay(match);
      const playedAt = evening(day, match.position);
      const reported =
        stage.key === "mid-season" && match.key === REPORTED_MATCH;
      const played = happened(day) && !reported;
      const isFinal = match.key === "final";
      const teamsKnown = isFinal
        ? season.semifinals.every((semi) => happened(matchDay(semi)))
        : match.week <= REGULAR_WEEKS || semifinalsSet;
      const side = (key: Side) => {
        const index = SIDES.indexOf(key);
        const slot = isFinal
          ? {
              type: "winner",
              matchId: matchId(
                stage,
                season.semifinals[index].key,
              ).toHexString(),
            }
          : {
              type: "seed",
              seed:
                semifinalSlots[match.key]?.[index] ?? seedOf.get(match[key])!,
            };
        return {
          slot,
          ...(teamsKnown ? { team: teamId(stage, match[key]) } : {}),
          ...(played ? { score: match.game.winner === key ? 1 : 0 } : {}),
        };
      };
      if (played && (!firstResultAt || playedAt < firstResultAt))
        firstResultAt = playedAt;
      const booked =
        played ||
        reported ||
        (teamsKnown && day - stage.day < 5 && stage.day < day);
      matchups.push({
        _id: matchId(stage, match.key),
        slug: `${slug}-${match.key}`,
        tournamentId,
        stage: match.week <= REGULAR_WEEKS ? regularId : playoffsId,
        round: roundId(stage, match.week),
        position: match.position,
        side1: side("side1"),
        side2: side("side2"),
        results: played ? [gameResult(match)] : [],
        ...(booked ? { scheduledDate: playedAt } : {}),
        ...(played
          ? {
              playedAt,
              winner: match.game.winner,
              status: "approved",
            }
          : {}),
        ...(reported
          ? {
              playedAt,
              status: "pending",
              report: {
                team: teamId(stage, match[match.game.winner]),
                submittedBy: coachAccount(match[match.game.winner]),
                submittedAt: new Date(
                  Math.min(playedAt.getTime() + HOUR, now.getTime()),
                ),
                results: [gameResult(match)],
                side1Score: match.game.winner === "side1" ? 1 : 0,
                side2Score: match.game.winner === "side2" ? 1 : 0,
                winner: match.game.winner,
              },
            }
          : {}),
        ...stamps(at(DAY_OF.draftEnd), played ? playedAt : at(DAY_OF.draftEnd)),
      });
    }
    draft["playingAt"] = firstResultAt;
  }

  const currentWeek = drafted
    ? Math.min(
        REGULAR_WEEKS + 2,
        Math.floor((stage.day - DAY_OF.seasonStart) / 7) + 1,
      )
    : 0;
  const trades = drafted
    ? DEMO_TRADES.filter((trade) => happened(weekStart(trade.week) - 3)).map(
        (trade) => tradeDoc(trade, weekStart(trade.week) - 3),
      )
    : [];
  function tradeDoc(trade: (typeof DEMO_TRADES)[number], day: number) {
    return {
      _id: demoId(stage.key, "trade", trade.key),
      side1: {
        team: teamId(stage, trade.from.team),
        pokemon: [{ id: trade.from.pokemon }],
        tradePoints: 0,
      },
      side2: {
        team: teamId(stage, trade.to.team),
        pokemon: [{ id: trade.to.pokemon }],
        tradePoints: 0,
      },
      timestamp: at(day),
      activeRoundId: roundId(stage, trade.week),
      status: trade.approved ? "APPROVED" : "REJECTED",
      submittedBy: coachAccount(trade.from.team),
      resolvedBy: OWNER,
    };
  }
  if (stage.key === "mid-season") {
    const pending = DEMO_TRADES.find((trade) => !trade.approved)!;
    const { resolvedBy: _resolvedBy, ...open } = tradeDoc(
      pending,
      stage.day - 0.3,
    );
    trades.push({
      ...open,
      status: "PENDING",
      proposedBy: open.side1.team,
      agreedAt: at(stage.day - 0.2),
    } as unknown as (typeof trades)[number]);
  }

  const logs = logEntries();
  function logEntries(): Doc[] {
    const phaseChange = (
      day: number,
      before: string,
      after: string,
      summary: string,
    ) => ({
      day,
      type: "tournament.phase",
      summary,
      target: { kind: "tournament" },
      details: {
        changes: [{ field: "phase", label: "Phase", before, after }],
      },
    });
    const entries = [
      phaseChange(DAY_OF.signUpsOpen, "Setup", "Sign-Ups", "Opened sign-ups"),
      ...approved.map((team, index) => ({
        day: DAY_OF.signUpsOpen + 1 + index * 1.4 + 5 / 24,
        type: "signup.approved",
        summary: `Approved ${team.coach}'s sign-up as ${team.name}`,
        target: {
          kind: "team",
          id: `${slug}-${team.key}`,
          name: team.name,
        },
        details: undefined,
      })),
      phaseChange(
        DAY_OF.deadline + 0.2,
        "Sign-Ups",
        "Roster Locked",
        "Locked the roster",
      ),
      phaseChange(
        SEASON_END + 0.5,
        "Matches",
        "Completed",
        "Completed the tournament",
      ),
    ];
    return entries
      .filter((entry) => happened(entry.day))
      .sort((a, b) => a.day - b.day)
      .map(({ day, details, ...entry }, index) => ({
        _id: demoId(stage.key, "log", index),
        tournament: tournamentId,
        seq: index + 1,
        actor: OWNER,
        ...entry,
        ...(details ? { details } : {}),
        createdAt: at(day),
      }));
  }

  const tournament: Doc = {
    _id: tournamentId,
    name: stage.name,
    slug,
    description:
      "A made-up season you can look around in. Nothing here is a real league.",
    league: leagueId,
    phase: stage.phase,
    signUpDeadline: deadline(DAY_OF.deadline),
    draftStart: evening(DAY_OF.draftStart),
    draftEnd: deadline(DAY_OF.draftEnd),
    seasonStart: at(DAY_OF.seasonStart),
    seasonEnd: at(SEASON_END),
    tierList: tierListId,
    tierListPin: {
      version: TIER_LIST_VERSION,
      format: DEMO_FORMAT,
      ruleset: DEMO_RULESET,
    },
    rules: DEMO_RULES,
    stages: stages.map((entry) => entry._id),
    currentStageIndex: !drafted ? -1 : currentWeek > REGULAR_WEEKS ? 1 : 0,
    rounds: drafted ? rounds : [],
    currentRoundIndex: currentWeek - 1,
    trades,
    tradesVersion: trades.length,
    rosterVersion: 0,
    forfeit: { gameDiff: 1, pokemonDiff: 3 },
    diffMode: "pokemon",
    draftCount: { min: ROUNDS, max: ROUNDS },
    pointTotal: DEMO_BUDGET,
    maxTeams: DEMO_TEAMS.length,
    signUpQuestions: [],
    signUpAccess: signingUp ? "open" : "closed",
    visibility: "public",
    advertised: false,
    viewers: [],
    tierRequirements: [],
    prizeSplit: [],
    matchSettings: { chat: false, coachReporting: true },
    logSeq: logs.length,
    ...(firstResultAt ? { firstResultAt } : {}),
    ...(completed
      ? {
          completedAt: at(SEASON_END + 0.5),
          finalOrganizers: [{ sub: OWNER, owner: true }],
        }
      : {}),
    ...stamps(at(DAY_OF.created)),
  };

  return {
    tournament,
    draft,
    teams,
    coaches,
    applications,
    stages,
    matchups,
    logs,
  };
}

export async function finalOutcomes(docs: StageDocs): Promise<FinalResult[]> {
  const coachById = new Map(
    docs.coaches.map((coach) => [coach._id.toHexString(), coach]),
  );
  const teams = docs.teams.map((team) => {
    const coach = coachById.get(
      (team["primaryCoach"] as ObjectId).toHexString(),
    );
    return { ...team, primaryCoach: coach, coaches: [coach] };
  });
  const teamById = new Map(teams.map((team) => [team._id.toHexString(), team]));
  type StoredSide = { team: ObjectId };
  type StoredResult = Record<Side, { pokemon: Record<string, unknown> }>;
  const populated = docs.matchups.map((matchup) => ({
    ...matchup,
    ...Object.fromEntries(
      SIDES.map((side) => {
        const stored = matchup[side] as StoredSide;
        return [
          side,
          { ...stored, team: teamById.get(stored.team.toHexString()) },
        ];
      }),
    ),
    results: (matchup["results"] as StoredResult[]).map((result) => ({
      ...result,
      ...Object.fromEntries(
        SIDES.map((side) => [
          side,
          {
            ...result[side],
            pokemon: new Map(Object.entries(result[side].pokemon)),
          },
        ]),
      ),
    })),
  }));
  const inStages = (ids: unknown[]) => {
    const wanted = new Set(ids.map(String));
    return (doc: Record<string, unknown>) => wanted.has(String(doc["stage"]));
  };
  const repositories = {
    stageRepo: {
      findAllByTournament: async () => docs.stages,
      teamIdsInSeedOrder: (stage: Doc) =>
        (stage["entrants"] as { team?: ObjectId }[]).flatMap((entrant) =>
          entrant.team ? [entrant.team] : [],
        ),
    },
    teamRepo: {
      findManyByIds: async (ids: ObjectId[]) =>
        ids.map((id) => teamById.get(id.toHexString())),
    },
    matchupRepo: {
      findByStages: async (ids: ObjectId[]) => populated.filter(inStages(ids)),
      findAdvancementFieldsByStages: async (ids: ObjectId[]) =>
        docs.matchups.filter(inStages(ids)),
    },
    draftRepo: { draftPositions: async () => new Map() },
  } as unknown as OutcomeRepositories;
  const { results } = await computeTournamentOutcomes(
    repositories,
    {
      ...docs.tournament,
      id: docs.tournament._id.toHexString(),
    } as unknown as HostedTournament,
    { final: true },
  );
  return results;
}

export function championOf(season: DemoSeason): string {
  return winnerOf(season.final);
}
