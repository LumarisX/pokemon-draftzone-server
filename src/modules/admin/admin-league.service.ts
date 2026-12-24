import { VersionedCache } from "@core/cache/versioned-cache";
import { rulesetLabel } from "@core/data/rulesets/rulesets";
import { viewVerdict } from "@modules/tournament/sub-modules/hosted-tournament/tournament-visibility";
import { PHASE_LABELS } from "@modules/tournament/tournament-phase";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import {
  AdminLeagueRepository,
  DailyCounts,
  LEAGUE_METRICS,
  LeagueMetric,
} from "./admin-league.repository";
import {
  Attention,
  attentionFor,
  FunnelRow,
  funnelOf,
  isActive,
  LabelledCount,
  lastActivityAt,
  LeagueFacts,
  LeagueSummary,
  phaseCounts,
  QUIET_DAYS,
  sizeCounts,
  summaryOf,
  topValues,
  TournamentFacts,
} from "./domain/league-overview";
import {
  BucketCount,
  BucketUnit,
  PeriodCount,
  periodCount,
  rebucket,
} from "./domain/time-buckets";

export const LEAGUE_OVERVIEW_TTL_MS = 5 * 60_000;
const PERIOD_DAYS = 30;
const TOP_VALUES = 6;

export interface AdminPerson {
  name: string;
  profileId: string | null;
}

export interface AdminLeagueRef {
  slug: string;
  name: string;
  owner: AdminPerson;
}

export interface AdminTournamentRow {
  slug: string;
  name: string;
  league: AdminLeagueRef;
  phase: string;
  phaseLabel: string;
  active: boolean;
  completed: boolean;
  visibility: "public" | "private";
  advertised: boolean;
  viewable: boolean;
  createdAt: Date;
  lastActivityAt: Date;
  teams: number;
  maxTeams: number | null;
  pendingApplications: number;
  matches: number;
  playedMatches: number;
  attention: Attention[];
}

export interface LeagueOverview {
  generatedAt: Date;
  quietDays: number;
  periodDays: number;
  summary: LeagueSummary & { activeCoaches: number };
  period: Record<LeagueMetric | "leagues", PeriodCount>;
  funnel: FunnelRow[];
  phases: LabelledCount[];
  sizes: LabelledCount[];
  formats: LabelledCount[];
  rulesets: LabelledCount[];
  tournaments: AdminTournamentRow[];
  emptyLeagues: (AdminLeagueRef & { createdAt: Date })[];
}

export type LeagueTimeSeries = { bucket: BucketUnit } & Record<
  LeagueMetric,
  BucketCount[]
>;

interface Snapshot {
  takenAt: Date;
  leagues: LeagueFacts[];
  tournaments: TournamentFacts[];
  daily: DailyCounts;
  activeCoaches: number;
}

@Injectable()
export class AdminLeagueService {
  private readonly snapshots = new VersionedCache<Snapshot>(1);

  constructor(
    private readonly repository: AdminLeagueRepository,
    private readonly userService: UserService,
  ) {}

  async overview(viewer: string): Promise<LeagueOverview> {
    const { takenAt, leagues, tournaments, daily, activeCoaches } =
      await this.snapshot();
    const owners = leagues.map((league) => league.owner);
    const [names, profileIds] = await Promise.all([
      this.userService.displayNamesFor(owners),
      this.userService.profileIdsFor(owners),
    ]);
    const refs = new Map(
      leagues.map((league) => [
        league.id,
        {
          slug: league.slug,
          name: league.name,
          owner: {
            name: names.get(league.owner) ?? "",
            profileId: profileIds.get(league.owner) ?? null,
          },
        } satisfies AdminLeagueRef,
      ]),
    );
    const run = new Set(
      leagues
        .filter(
          (league) =>
            league.owner === viewer || league.organizers.includes(viewer),
        )
        .map((league) => league.id),
    );
    const hosting = new Set(tournaments.map(({ leagueId }) => leagueId));
    const period = (key: keyof DailyCounts) =>
      periodCount(daily[key], PERIOD_DAYS, takenAt);

    return {
      generatedAt: takenAt,
      quietDays: QUIET_DAYS,
      periodDays: PERIOD_DAYS,
      summary: { ...summaryOf(leagues, tournaments, takenAt), activeCoaches },
      period: {
        leagues: period("leagues"),
        tournaments: period("tournaments"),
        signUps: period("signUps"),
        picks: period("picks"),
        matches: period("matches"),
      },
      funnel: funnelOf(tournaments, takenAt),
      phases: phaseCounts(tournaments),
      sizes: sizeCounts(tournaments),
      formats: topValues(
        tournaments.map(({ format }) => format),
        TOP_VALUES,
      ),
      rulesets: topValues(
        tournaments.map(({ ruleset }) => ruleset && rulesetLabel(ruleset)),
        TOP_VALUES,
      ),
      tournaments: tournaments.flatMap((tournament) => {
        const league = refs.get(tournament.leagueId);
        return league
          ? [toRow(tournament, league, run.has(tournament.leagueId), takenAt)]
          : [];
      }),
      emptyLeagues: leagues
        .filter((league) => !hosting.has(league.id))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((league) => ({
          ...refs.get(league.id)!,
          createdAt: league.createdAt,
        })),
    };
  }

  async timeSeries(bucket: BucketUnit): Promise<LeagueTimeSeries> {
    const { daily, takenAt } = await this.snapshot();
    const series = LEAGUE_METRICS.map((metric) => [
      metric,
      rebucket(daily[metric], bucket, takenAt),
    ]);
    return { bucket, ...Object.fromEntries(series) };
  }

  private snapshot(): Promise<Snapshot> {
    const window = Math.floor(Date.now() / LEAGUE_OVERVIEW_TTL_MS);
    return this.snapshots.get("leagues", String(window), () => this.take());
  }

  private async take(): Promise<Snapshot> {
    const takenAt = new Date();
    const [leagues, tournaments, daily] = await Promise.all([
      this.repository.leagueFacts(),
      this.repository.tournamentFacts(takenAt),
      this.repository.dailyCounts(),
    ]);
    const activeCoaches = await this.repository.countCoaches(
      tournaments
        .filter((tournament) => isActive(tournament, takenAt))
        .map(({ slug }) => slug),
    );
    return { takenAt, leagues, tournaments, daily, activeCoaches };
  }
}

function toRow(
  tournament: TournamentFacts,
  league: AdminLeagueRef,
  organizer: boolean,
  now: Date,
): AdminTournamentRow {
  return {
    slug: tournament.slug,
    name: tournament.name,
    league,
    phase: tournament.phase,
    phaseLabel: PHASE_LABELS[tournament.phase],
    active: isActive(tournament, now),
    completed: tournament.completed,
    visibility: tournament.visibility,
    advertised: tournament.advertised,
    viewable:
      viewVerdict(tournament, { organizer, member: false }) === "allowed",
    createdAt: tournament.createdAt,
    lastActivityAt: lastActivityAt(tournament),
    teams: tournament.teams,
    maxTeams: tournament.maxTeams,
    pendingApplications: tournament.pendingApplications,
    matches: tournament.matches,
    playedMatches: tournament.playedMatches,
    attention: attentionFor(tournament, now),
  };
}
