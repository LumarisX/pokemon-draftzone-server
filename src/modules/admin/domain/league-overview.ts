import {
  PHASE_LABELS,
  phaseRank,
  TOURNAMENT_PHASES,
  TournamentPhase,
} from "@modules/tournament/tournament-phase";

const DAY_MS = 24 * 60 * 60 * 1000;

export const QUIET_DAYS = 30;
export const SETUP_IDLE_DAYS = 14;
export const APPLICANT_WAIT_DAYS = 7;
export const DRAFT_STUCK_DAYS = 3;
export const SEASON_STALLED_DAYS = 14;
export const NOT_CLOSED_DAYS = 7;

export interface LeagueFacts {
  id: string;
  slug: string;
  name: string;
  owner: string;
  organizers: string[];
  createdAt: Date;
}

export interface TournamentFacts {
  slug: string;
  name: string;
  leagueId: string;
  createdAt: Date;
  phase: TournamentPhase;
  completed: boolean;
  visibility: "public" | "private";
  advertised: boolean;
  format: string | null;
  ruleset: string | null;
  maxTeams: number | null;
  teams: number;
  droppedTeams: number;
  applications: number;
  pendingApplications: number;
  oldestPendingAt: Date | null;
  lastApplicationAt: Date | null;
  pools: number;
  livePools: number;
  startedPools: number;
  lastPoolChangeAt: Date | null;
  lastPickAt: Date | null;
  matches: number;
  playedMatches: number;
  lateMatches: number;
  lastPlayedAt: Date | null;
  lastLogAt: Date | null;
}

export const ATTENTION_KEYS = [
  "draft-stuck",
  "applicants-waiting",
  "season-stalled",
  "not-closed",
  "setup-idle",
  "quiet",
] as const;

export type AttentionKey = (typeof ATTENTION_KEYS)[number];

export interface Attention {
  key: AttentionKey;
  days: number;
  count: number | null;
}

export const FUNNEL_STEPS = [
  "created",
  "signups",
  "drafted",
  "played",
  "completed",
] as const;

export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export interface FunnelRow {
  step: FunnelStep;
  reached: number;
  quiet: number;
}

export interface LabelledCount {
  label: string;
  count: number;
}

export interface LeagueSummary {
  leagues: number;
  emptyLeagues: number;
  tournaments: number;
  activeTournaments: number;
  completedTournaments: number;
  hosts: number;
  activeHosts: number;
  returningHosts: number;
  teams: number;
  droppedTeams: number;
}

export function daysSince(date: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - date.getTime()) / DAY_MS));
}

function latest(dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>(
    (best, date) => (date && (!best || date > best) ? date : best),
    null,
  );
}

export function lastActivityAt(tournament: TournamentFacts): Date {
  return (
    latest([
      tournament.lastApplicationAt,
      tournament.lastPickAt,
      tournament.lastPlayedAt,
      tournament.lastLogAt,
      tournament.createdAt,
    ]) ?? tournament.createdAt
  );
}

export function isQuiet(tournament: TournamentFacts, now: Date): boolean {
  return (
    !tournament.completed &&
    daysSince(lastActivityAt(tournament), now) >= QUIET_DAYS
  );
}

export function isActive(tournament: TournamentFacts, now: Date): boolean {
  return !tournament.completed && !isQuiet(tournament, now);
}

export function attentionFor(
  tournament: TournamentFacts,
  now: Date,
): Attention[] {
  if (tournament.completed) return [];
  const flags: Attention[] = [];
  const flag = (
    key: AttentionKey,
    since: Date,
    limit: number,
    count: number | null = null,
  ) => {
    const days = daysSince(since, now);
    if (days >= limit) flags.push({ key, days, count });
  };
  const activity = lastActivityAt(tournament);

  if (tournament.livePools > 0)
    flag(
      "draft-stuck",
      tournament.lastPickAt ?? tournament.lastPoolChangeAt ?? activity,
      DRAFT_STUCK_DAYS,
    );

  if (tournament.pendingApplications > 0 && tournament.oldestPendingAt)
    flag(
      "applicants-waiting",
      tournament.oldestPendingAt,
      APPLICANT_WAIT_DAYS,
      tournament.pendingApplications,
    );

  if (tournament.phase === "matches") {
    const lastMatch =
      tournament.lastPlayedAt ?? tournament.lastPickAt ?? activity;
    if (tournament.lateMatches > 0)
      flag(
        "season-stalled",
        lastMatch,
        SEASON_STALLED_DAYS,
        tournament.lateMatches,
      );
    if (
      tournament.matches > 0 &&
      tournament.playedMatches === tournament.matches
    )
      flag("not-closed", lastMatch, NOT_CLOSED_DAYS);
  }

  if (tournament.phase === "setup")
    flag("setup-idle", activity, SETUP_IDLE_DAYS);

  if (flags.length === 0) flag("quiet", activity, QUIET_DAYS);
  return flags;
}

export function furthestStep(tournament: TournamentFacts): FunnelStep {
  if (tournament.completed) return "completed";
  if (tournament.playedMatches > 0) return "played";
  if (
    tournament.startedPools > 0 ||
    phaseRank(tournament.phase) >= phaseRank("drafting")
  )
    return "drafted";
  if (
    tournament.applications > 0 ||
    phaseRank(tournament.phase) >= phaseRank("signups")
  )
    return "signups";
  return "created";
}

export function funnelOf(
  tournaments: readonly TournamentFacts[],
  now: Date,
): FunnelRow[] {
  const placed = tournaments.map((tournament) => ({
    rank: FUNNEL_STEPS.indexOf(furthestStep(tournament)),
    quiet: isQuiet(tournament, now),
  }));
  return FUNNEL_STEPS.map((step, index) => ({
    step,
    reached: placed.filter(({ rank }) => rank >= index).length,
    quiet: placed.filter(({ rank, quiet }) => rank === index && quiet).length,
  }));
}

export function phaseCounts(
  tournaments: readonly TournamentFacts[],
): LabelledCount[] {
  return TOURNAMENT_PHASES.map((phase) => ({
    label: PHASE_LABELS[phase],
    count: tournaments.filter((tournament) =>
      tournament.completed
        ? phase === "completed"
        : tournament.phase === phase,
    ).length,
  }));
}

const SIZE_BANDS: { label: string; max: number }[] = [
  { label: "Under 8", max: 7 },
  { label: "8–11", max: 11 },
  { label: "12–16", max: 16 },
  { label: "17–32", max: 32 },
  { label: "33+", max: Infinity },
];

export function sizeCounts(
  tournaments: readonly TournamentFacts[],
): LabelledCount[] {
  const sizes = tournaments
    .filter(
      (tournament) =>
        tournament.teams > 0 &&
        FUNNEL_STEPS.indexOf(furthestStep(tournament)) >=
          FUNNEL_STEPS.indexOf("drafted"),
    )
    .map((tournament) => tournament.teams);
  return SIZE_BANDS.map(({ label, max }, index) => {
    const min = index === 0 ? 0 : SIZE_BANDS[index - 1].max + 1;
    return {
      label,
      count: sizes.filter((size) => size >= min && size <= max).length,
    };
  });
}

export function topValues(
  values: readonly (string | null)[],
  limit: number,
): LabelledCount[] {
  const counts = new Map<string, number>();
  for (const value of values)
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  const sorted = [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  if (sorted.length <= limit) return sorted;
  const rest = sorted.slice(limit - 1);
  return [
    ...sorted.slice(0, limit - 1),
    { label: "Other", count: rest.reduce((sum, row) => sum + row.count, 0) },
  ];
}

export function summaryOf(
  leagues: readonly LeagueFacts[],
  tournaments: readonly TournamentFacts[],
  now: Date,
): LeagueSummary {
  const owners = new Map(leagues.map((league) => [league.id, league.owner]));
  const ownersOf = (rows: readonly TournamentFacts[]) =>
    rows
      .map((tournament) => owners.get(tournament.leagueId))
      .filter((owner): owner is string => !!owner);
  const active = tournaments.filter((tournament) => isActive(tournament, now));
  const ran = new Map<string, number>();
  for (const owner of ownersOf(
    tournaments.filter((tournament) => furthestStep(tournament) !== "created"),
  ))
    ran.set(owner, (ran.get(owner) ?? 0) + 1);
  const hosting = new Set(tournaments.map((tournament) => tournament.leagueId));

  return {
    leagues: leagues.length,
    emptyLeagues: leagues.filter((league) => !hosting.has(league.id)).length,
    tournaments: tournaments.length,
    activeTournaments: active.length,
    completedTournaments: tournaments.filter(({ completed }) => completed)
      .length,
    hosts: new Set(ownersOf(tournaments)).size,
    activeHosts: new Set(ownersOf(active)).size,
    returningHosts: [...ran.values()].filter((count) => count > 1).length,
    teams: tournaments.reduce((sum, { teams }) => sum + teams, 0),
    droppedTeams: tournaments.reduce(
      (sum, { droppedTeams }) => sum + droppedTeams,
      0,
    ),
  };
}
