import { TeamDropSource } from "@modules/team-drop/team-drop.schema";
import { TournamentPhase } from "@modules/tournament/tournament-phase";

export type HistorySeat = {
  tournament: {
    id: string;
    name: string;
    slug: string;
    leagueId: string;
    leagueSlug: string;
    leagueName: string;
    phase: TournamentPhase;
    completedAt: Date | null;
  };
  team: {
    id: string;
    slug: string;
    teamName: string;
    dropped: boolean;
    hasPicks: boolean;
    outcome: {
      placement: number;
      of: number;
      champion: boolean;
      wins?: number;
      losses?: number;
      draws?: number;
    } | null;
  };
};

export type HistoryDrop = {
  teamId: string;
  tournamentId: string;
  source: TeamDropSource;
  phase: TournamentPhase;
  reason: string | null;
  droppedAt: Date;
  restored: boolean;
};

export type BackgroundStatus = "new" | "new-here" | "returning";

export type DropEntry = {
  leagueName: string;
  tournamentName: string | null;
  phase: TournamentPhase | null;
  source: TeamDropSource | null;
  reason: string | null;
  droppedAt: string | null;
};

export type CoachBackground = {
  status: BackgroundStatus;
  here: {
    seasons: number;
    last: {
      tournamentName: string;
      tournamentSlug: string;
      leagueSlug: string;
      teamName: string;
      teamSlug: string;
      inProgress: boolean;
      dropped: boolean;
      placement: { placement: number; of: number; champion: boolean } | null;
      record: { wins: number; losses: number; draws: number } | null;
    } | null;
  };
  elsewhere: {
    seasons: number;
    leagues: number;
    wins: number;
    losses: number;
    titles: number;
    best: { placement: number; of: number } | null;
  };
  drops: {
    count: number;
    of: number;
    flagged: boolean;
    entries: DropEntry[];
  };
};

const PAST_DRAFTING: readonly TournamentPhase[] = [
  "drafting",
  "matches",
  "completed",
];

export const FLAG_MIN_DROPS = 2;
export const FLAG_MIN_SHARE = 0.3;

type CountedSeat = HistorySeat & { drop: HistoryDrop | "unknown" | null };

function seasonTime(seat: HistorySeat): number {
  if (!seat.tournament.completedAt) return Number.POSITIVE_INFINITY;
  return seat.tournament.completedAt.getTime();
}

function countedSeats(
  seats: readonly HistorySeat[],
  drops: readonly HistoryDrop[],
): CountedSeat[] {
  const openDrops = new Map<string, HistoryDrop>();
  for (const drop of [...drops].sort(
    (a, b) => a.droppedAt.getTime() - b.droppedAt.getTime(),
  )) {
    if (drop.restored) openDrops.delete(drop.teamId);
    else openDrops.set(drop.teamId, drop);
  }

  return seats.flatMap((seat): CountedSeat[] => {
    if (!PAST_DRAFTING.includes(seat.tournament.phase)) return [];
    const drop = openDrops.get(seat.team.id);
    if (drop) {
      if (!PAST_DRAFTING.includes(drop.phase)) return [];
      return [{ ...seat, drop }];
    }
    if (seat.team.dropped) {
      if (!seat.team.hasPicks) return [];
      return [{ ...seat, drop: "unknown" }];
    }
    return [{ ...seat, drop: null }];
  });
}

export function coachBackground(
  seats: readonly HistorySeat[],
  drops: readonly HistoryDrop[],
  current: { tournamentId: string; leagueId: string },
  visibleTournamentIds: ReadonlySet<string>,
): CoachBackground {
  const counted = countedSeats(
    seats.filter((seat) => seat.tournament.id !== current.tournamentId),
    drops,
  );
  const here = counted
    .filter((seat) => seat.tournament.leagueId === current.leagueId)
    .sort((a, b) => seasonTime(b) - seasonTime(a));
  const elsewhere = counted.filter(
    (seat) => seat.tournament.leagueId !== current.leagueId,
  );

  const placed = elsewhere
    .map((seat) => seat.team.outcome)
    .filter((outcome) => !!outcome)
    .sort((a, b) => a.placement - b.placement || b.of - a.of);

  const dropped = counted.filter((seat) => seat.drop !== null);
  const last = here[0];

  return {
    status: counted.length === 0 ? "new" : here.length ? "returning" : "new-here",
    here: {
      seasons: here.length,
      last: last
        ? {
            tournamentName: last.tournament.name,
            tournamentSlug: last.tournament.slug,
            leagueSlug: last.tournament.leagueSlug,
            teamName: last.team.teamName,
            teamSlug: last.team.slug,
            inProgress: last.tournament.phase !== "completed",
            dropped: last.drop !== null,
            placement: last.team.outcome
              ? {
                  placement: last.team.outcome.placement,
                  of: last.team.outcome.of,
                  champion: last.team.outcome.champion,
                }
              : null,
            record:
              last.team.outcome?.wins !== undefined
                ? {
                    wins: last.team.outcome.wins,
                    losses: last.team.outcome.losses ?? 0,
                    draws: last.team.outcome.draws ?? 0,
                  }
                : null,
          }
        : null,
    },
    elsewhere: {
      seasons: elsewhere.length,
      leagues: new Set(elsewhere.map((seat) => seat.tournament.leagueId)).size,
      wins: elsewhere.reduce(
        (sum, seat) => sum + (seat.team.outcome?.wins ?? 0),
        0,
      ),
      losses: elsewhere.reduce(
        (sum, seat) => sum + (seat.team.outcome?.losses ?? 0),
        0,
      ),
      titles: placed.filter((outcome) => outcome.champion).length,
      best: placed[0]
        ? { placement: placed[0].placement, of: placed[0].of }
        : null,
    },
    drops: {
      count: dropped.length,
      of: counted.length,
      flagged:
        dropped.length >= FLAG_MIN_DROPS &&
        dropped.length / counted.length >= FLAG_MIN_SHARE,
      entries: dropped
        .sort((a, b) => seasonTime(b) - seasonTime(a))
        .map((seat): DropEntry => {
          const drop = seat.drop === "unknown" ? null : seat.drop;
          const sameLeague = seat.tournament.leagueId === current.leagueId;
          return {
            leagueName: seat.tournament.leagueName,
            tournamentName: visibleTournamentIds.has(seat.tournament.id)
              ? seat.tournament.name
              : null,
            phase: drop?.phase ?? null,
            source: drop?.source ?? null,
            reason: sameLeague ? (drop?.reason ?? null) : null,
            droppedAt: drop ? drop.droppedAt.toISOString() : null,
          };
        }),
    },
  };
}
