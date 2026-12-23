import { copyKos } from "@modules/matchup/domain/kos";
import { MatchResultEntity } from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import { MatchupAdvancement, Walkover } from "./advancement";
import { deadlineView } from "./match-deadline";
import { MatchLabel } from "./match-labels";
import { getRosterByRound } from "./roster";
import { RosterVisibility } from "./roster-visibility";
import { RosterContext } from "./stage-axis";
import { hasResolvedSides, PopulatedStageMatchup } from "./standings";

export interface ScheduleViewOptions {
  roster: RosterContext;
  canSeeRoster: RosterVisibility;
  roundIndex: number;
  roundDeadline?: Date | null;
  forfeitGameDiff: number;
  keepUnresolvedOpponent?: boolean;
  matchLabels?: Map<string, MatchLabel>;
  walkovers?: ReadonlyMap<string, Walkover>;
  feeding?: ReadonlySet<string>;
}

export function matchResultsView(results: readonly MatchResultEntity[]) {
  return results.map((result) => ({
    link: result.replay,
    team1: {
      team: Object.fromEntries(result.side1.pokemon.entries()),
      score: result.side1.score,
      winner: result.winner === "side1",
    },
    team2: {
      team: Object.fromEntries(result.side2.pokemon.entries()),
      score: result.side2.score,
      winner: result.winner === "side2",
    },
    ...(result.kos ? { kos: copyKos(result.kos) } : {}),
  }));
}

function rosterFor(
  team: PopulatedStageMatchup["side1"]["team"],
  options: ScheduleViewOptions,
) {
  if (!options.canSeeRoster(team!)) return [];
  return getRosterByRound(team!, options.roster, options.roundIndex).map(
    (pokemon) => ({
      id: pokemon.id,
      capt: {
        ...(pokemon.addons?.includes("Tera Captain") ? { tera: true } : {}),
      },
    }),
  );
}

export interface ScheduleSide {
  name: string;
  coach: string;
  score?: number;
  logo?: string;
  id: string | null;
  slug: string | null;
  from: { slug: string; label: string } | null;
  draft: ReturnType<typeof rosterFor>;
}

function unresolvedSide(
  slot: PopulatedStageMatchup["side1"]["slot"],
  options: ScheduleViewOptions,
  bye: boolean,
): ScheduleSide {
  const source = slot?.matchId
    ? (options.matchLabels?.get(slot.matchId) ?? null)
    : null;
  const outcome =
    slot?.type === "winner"
      ? "Winner"
      : slot?.type === "loser"
        ? "Loser"
        : null;

  const name = bye
    ? "Bye"
    : slot?.type === "seed" && slot.seed
      ? `Seed ${slot.seed}`
      : outcome && source
        ? `${outcome} of ${source.label}`
        : "TBD";

  return {
    name,
    coach: "",
    score: 0,
    logo: undefined,
    id: null,
    slug: null,
    from:
      outcome && source?.slug
        ? { slug: source.slug, label: source.label }
        : null,
    draft: [],
  };
}

function walkoverOf(
  matchup: PopulatedStageMatchup,
  options: ScheduleViewOptions,
): Walkover | null {
  return options.walkovers?.get(matchup._id.toString()) ?? null;
}

export function toScheduleMatchup(
  matchup: PopulatedStageMatchup,
  options: ScheduleViewOptions,
) {
  const walkover = walkoverOf(matchup, options);
  const forfeitWinner = matchup.forfeit
    ? matchup.winner
    : walkover && walkover !== "void"
      ? walkover
      : null;

  const side = (which: "side1" | "side2"): ScheduleSide => {
    const team = matchup[which].team;
    if (!team)
      return unresolvedSide(
        matchup[which].slot,
        options,
        walkover !== null && walkover !== which,
      );
    return {
      name: team.teamName,
      coach: team.primaryCoach.name,
      score: forfeitWinner
        ? forfeitWinner === which
          ? options.forfeitGameDiff
          : 0
        : matchup[which].score,
      logo: team.logo,
      id: team._id.toString(),
      slug: team.slug,
      from: null,
      draft: rosterFor(team, options),
    };
  };

  return {
    id: matchup._id.toString(),
    slug: matchup.slug,
    label: options.matchLabels?.get(matchup._id.toString())?.label,
    scheduledDate: matchup.scheduledDate ?? null,
    ...deadlineView(matchup, { matchDeadline: options.roundDeadline }),
    team1: side("side1"),
    team2: side("side2"),
    matches: matchResultsView(matchup.results),
    score: { team1: matchup.side1.score, team2: matchup.side2.score },
    advances: (matchup.advances ?? null) as MatchupAdvancement | null,
    walkover,
    feedsBracket: options.feeding?.has(matchup._id.toString()) ?? false,
    winner: matchup.forfeit
      ? matchup.winner === "side1"
        ? "side1ffw"
        : matchup.winner === "side2"
          ? "side2ffw"
          : "dffl"
      : (matchup.winner ??
        (walkover === "side1"
          ? "side1ffw"
          : walkover === "side2"
            ? "side2ffw"
            : undefined)),
  };
}

export function scheduleMatchups(
  matchups: PopulatedStageMatchup[],
  options: ScheduleViewOptions,
) {
  const hasTeam = (matchup: PopulatedStageMatchup) =>
    Boolean(matchup.side1.team ?? matchup.side2.team);
  const isDecided = (matchup: PopulatedStageMatchup) =>
    Boolean(matchup.winner) || walkoverOf(matchup, options) !== null;

  const keep = options.keepUnresolvedOpponent
    ? hasTeam
    : (matchup: PopulatedStageMatchup) =>
        hasResolvedSides(matchup) || (isDecided(matchup) && hasTeam(matchup));

  return matchups
    .filter(keep)
    .map((matchup) => toScheduleMatchup(matchup, options));
}
