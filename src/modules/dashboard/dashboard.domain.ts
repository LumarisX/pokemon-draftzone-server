import { FormResult, SeasonPhase } from "@modules/league/my-league-entry";
import { MySeasonsService } from "@modules/league/my-seasons.service";
import { PokemonMapper } from "@modules/pokemon/pokemon.mapper";
import { ExternalTournament } from "@modules/tournament/sub-modules/external-tournament/external-tournament.domain";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import {
  coachItems,
  DashboardItem,
  organizerItems,
  OrganizerInput,
  sortItems,
  waitingItem,
} from "./dashboard.items";
import { TournamentPhase } from "@modules/tournament/tournament-phase";

export type HostedSeason = Awaited<
  ReturnType<MySeasonsService["hosted"]>
>["tournaments"][number];

export type DashboardDraft = {
  picksMade: number;
  rosterSize: number | null;
  onClock: boolean;
  round: number | null;
  pick: number | null;
};

export type DashboardTeam = {
  slug: string | null;
  poolSlug: string | null;
  phase: SeasonPhase;
  name: string;
  logo: string | null;
  pokemon: unknown[];
  record: { wins: number; draws: number; losses: number } | null;
  form: FormResult[];
  standing: { rank: number; of: number } | null;
  draft: DashboardDraft | null;
};

export type DashboardRow = {
  id: string;
  kind: "hosted" | "external";
  roles: { coach: boolean; organizer: boolean };
  phase: SeasonPhase;
  leagueName: string;
  tournamentName: string | null;
  logo: string | null;
  format: string | null;
  ruleset: string | null;
  rosterSize: number | null;
  teams: DashboardTeam[];
  hosted: { leagueSlug: string; tournamentSlug: string } | null;
  external: { slug: string } | null;
  items: DashboardItem[];
};

export type TournamentFacts = {
  tournamentPhase: TournamentPhase;
  coachReporting: boolean;
  signUpDeadline: string | null;
  signUpsOpen: boolean;
  draftStart: string | null;
  nextRoundDeadline: { round: string; when: string } | null;
};

export type CoachFacts = {
  grading: { graded: number; total: number } | null;
};

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function tournamentFacts(
  tournament: HostedTournament,
  now = Date.now(),
): TournamentFacts {
  const nextRound = tournament.rounds
    .filter((round) => round.matchDeadline && round.matchDeadline.getTime() > now)
    .sort((a, b) => a.matchDeadline!.getTime() - b.matchDeadline!.getTime())[0];
  return {
    tournamentPhase: tournament.phase,
    coachReporting: tournament.matchSettings?.coachReporting !== false,
    signUpDeadline: iso(tournament.signUpDeadline),
    signUpsOpen: tournament.publicSignUpsOpen(now),
    draftStart: iso(tournament.draftStart),
    nextRoundDeadline: nextRound
      ? { round: nextRound.name, when: nextRound.matchDeadline!.toISOString() }
      : null,
  };
}

function withFallback(
  items: DashboardItem[],
  phase: SeasonPhase,
  facts: TournamentFacts | null,
  now: number,
): DashboardItem[] {
  if (items.length) return sortItems(items);
  return [
    waitingItem(
      {
        phase,
        tournamentPhase: facts?.tournamentPhase ?? null,
        signUpDeadline: facts?.signUpDeadline ?? null,
        signUpsOpen: facts?.signUpsOpen ?? false,
        draftStart: facts?.draftStart ?? null,
        nextRoundDeadline: facts?.nextRoundDeadline ?? null,
      },
      now,
    ),
  ];
}

function seasonItems(
  season: HostedSeason,
  facts: TournamentFacts,
  grading: CoachFacts["grading"],
  now: number,
): DashboardItem[] {
  const draft = season.draftState;
  return coachItems(
    {
      phase: season.phase,
      onClock: !!draft?.onClock,
      pickDeadline: draft?.deadline ?? null,
      picksUntil: draft?.picksUntil ?? null,
      next: season.next
        ? {
            slug: season.next.matchupSlug,
            id: null,
            round: season.next.round,
            opponent: season.next.opponent,
            when: season.next.when,
            exactTime: season.next.exactTime,
          }
        : null,
      awaiting: season.awaiting.map((entry) => ({
        slug: entry.matchupSlug,
        id: null,
        round: entry.round,
        opponent: entry.opponent,
        when: entry.when,
        reported: entry.reported,
      })),
      coachReporting: facts.coachReporting,
      grading,
    },
    now,
  ).map((item) =>
    item.kind === "grade" ? item : { ...item, team: season.teamSlug },
  );
}

function seasonTeam(season: HostedSeason): DashboardTeam {
  const draft = season.draftState;
  return {
    slug: season.teamSlug,
    poolSlug: season.poolSlug ?? null,
    phase: season.phase,
    name: season.teamName,
    logo: season.logo ?? null,
    pokemon: season.draft,
    record: season.score
      ? {
          wins: season.score.wins,
          draws: season.score.draws,
          losses: season.score.losses,
        }
      : null,
    form: season.form,
    standing: season.standing,
    draft: draft
      ? {
          picksMade: draft.picksMade,
          rosterSize: draft.rosterSize,
          onClock: draft.onClock,
          round: draft.round,
          pick: draft.pick,
        }
      : null,
  };
}

function tournamentLogo(tournament: HostedTournament): string | null {
  return tournament.logo || tournament.leagueLogo || null;
}

export function hostedRow(
  seasons: HostedSeason[],
  tournament: HostedTournament,
  facts: TournamentFacts,
  coach: CoachFacts,
  organizer: OrganizerInput | null,
  now = Date.now(),
): DashboardRow {
  const [first] = seasons;
  const items = [
    ...seasons.flatMap((season, index) =>
      seasonItems(season, facts, index === 0 ? coach.grading : null, now),
    ),
    ...(organizer ? organizerItems(organizer) : []),
  ];
  return {
    id: `hosted:${tournament.id}`,
    kind: "hosted",
    roles: { coach: true, organizer: !!organizer },
    phase: first.phase,
    leagueName: first.leagueName,
    tournamentName: first.tournamentName,
    logo: tournamentLogo(tournament),
    format: first.format,
    ruleset: first.ruleset,
    rosterSize: tournament.draftCount?.min ?? null,
    teams: seasons.map(seasonTeam),
    hosted: {
      leagueSlug: first.leagueSlug,
      tournamentSlug: first.tournamentSlug,
    },
    external: null,
    items: withFallback(items, first.phase, facts, now),
  };
}

export function organizerRow(
  tournament: HostedTournament,
  phase: SeasonPhase,
  facts: TournamentFacts,
  organizer: OrganizerInput,
  now = Date.now(),
): DashboardRow {
  return {
    id: `organizer:${tournament.id}`,
    kind: "hosted",
    roles: { coach: false, organizer: true },
    phase,
    leagueName: tournament.leagueName,
    tournamentName: tournament.name,
    logo: tournamentLogo(tournament),
    format: tournament.format?.name ?? null,
    ruleset: tournament.ruleset?.name ?? null,
    rosterSize: tournament.draftCount?.min ?? null,
    teams: [],
    hosted: {
      leagueSlug: tournament.leagueSlug,
      tournamentSlug: tournament.slug,
    },
    external: null,
    items: withFallback(organizerItems(organizer), phase, facts, now),
  };
}

export function externalRow(
  tournament: ExternalTournament,
  now = Date.now(),
): DashboardRow {
  const score = tournament.getScore();
  const next = tournament.getNextMatch(now);
  const played = score.wins + score.losses > 0;
  const items = coachItems(
    {
      phase: "season",
      onClock: false,
      pickDeadline: null,
      picksUntil: null,
      next: next
        ? {
            slug: null,
            id: next.matchupId,
            round: next.round,
            opponent: {
              name: next.opponent.name,
              coach: next.opponent.coach,
              logo: null,
              teamSlug: null,
            },
            when: next.when,
            exactTime: next.exactTime,
          }
        : null,
      awaiting: [],
      coachReporting: true,
      grading: null,
    },
    now,
  );
  return {
    id: `external:${tournament.slug}`,
    kind: "external",
    roles: { coach: true, organizer: false },
    phase: "season",
    leagueName: tournament.leagueName,
    tournamentName: null,
    logo: null,
    format: tournament.format.name,
    ruleset: tournament.ruleset.name,
    rosterSize: null,
    teams: [
      {
        slug: null,
        poolSlug: null,
        phase: "season",
        name: tournament.teamName,
        logo: null,
        pokemon: [
          ...tournament.team.map(PokemonMapper.toClientPayload),
          ...tournament.unresolvedTeam.map(
            PokemonMapper.toUnresolvedClientPayload,
          ),
        ],
        record: played
          ? { wins: score.wins, draws: 0, losses: score.losses }
          : null,
        form: tournament.getForm(),
        standing: null,
        draft: null,
      },
    ],
    hosted: null,
    external: { slug: tournament.slug },
    items: withFallback(items, "season", null, now),
  };
}
