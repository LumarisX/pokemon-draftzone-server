import { ArchiveRepository } from "@modules/archive/archive.repository";
import { isPreDraftStatus } from "@modules/draft/domain/pick-order";
import { DraftRepository } from "@modules/draft/draft.repository";
import { seasonPhase } from "@modules/league/my-league-entry";
import { MySeasonsService } from "@modules/league/my-seasons.service";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PowerRankingRepository } from "@modules/power-ranking/power-ranking.repository";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { ExternalTournamentRepository } from "@modules/tournament/sub-modules/external-tournament/external-tournament.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Injectable } from "@nestjs/common";
import {
  CoachFacts,
  DashboardRow,
  externalRow,
  HostedSeason,
  hostedRow,
  organizerRow,
  tournamentFacts,
} from "./dashboard.domain";
import { byUrgency, OrganizerInput } from "./dashboard.items";
import { lifecycle, Lifecycle, setupSteps } from "./dashboard.setup";

type TournamentState = {
  lifecycle: Lifecycle;
  phase: ReturnType<typeof seasonPhase>;
  organizer: OrganizerInput;
};

@Injectable()
export class DashboardService {
  constructor(
    private readonly seasons: MySeasonsService,
    private readonly hostedRepo: HostedTournamentRepository,
    private readonly externalRepo: ExternalTournamentRepository,
    private readonly archiveRepo: ArchiveRepository,
    private readonly draftRepo: DraftRepository,
    private readonly teamRepo: TeamRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly applicationRepo: TournamentApplicationRepository,
    private readonly preseason: PreseasonService,
    private readonly rankingRepo: PowerRankingRepository,
  ) {}

  async getDashboard(sub: string) {
    const [hosted, staffed, external, externalCompleted, legacyCompleted] =
      await Promise.all([
        this.seasons.hosted(sub, { includeCompleted: false }),
        this.hostedRepo.findByStaff(sub),
        this.externalRepo.findByOwner(sub),
        this.externalRepo.countCompletedByOwner(sub),
        this.archiveRepo.countByOwner(sub),
      ]);

    const staffedIds = new Set(staffed.map((tournament) => tournament.id));
    const coachOnlyIds = [
      ...new Set(
        hosted.tournaments
          .map((season) => season.tournamentId)
          .filter((id) => !staffedIds.has(id)),
      ),
    ];
    const tournaments = [
      ...staffed.filter((tournament) => !tournament.completedAt),
      ...(await this.hostedRepo.findManyByIds(coachOnlyIds)),
    ];
    const byId = new Map(tournaments.map((tournament) => [tournament.id, tournament]));
    const states = await this.states(tournaments);
    const now = Date.now();

    const seasonsByTournament = new Map<string, HostedSeason[]>();
    for (const season of hosted.tournaments)
      seasonsByTournament.set(season.tournamentId, [
        ...(seasonsByTournament.get(season.tournamentId) ?? []),
        season,
      ]);

    const seated = new Set<string>();
    const hostedRows = await Promise.all(
      [...seasonsByTournament].flatMap(([tournamentId, seasons]) => {
        const tournament = byId.get(tournamentId);
        const state = states.get(tournamentId);
        if (!tournament || !state) return [];
        seated.add(tournament.id);
        return [
          this.coachFacts(seasons[0], tournament, sub).then((coach) =>
            hostedRow(
              seasons,
              tournament,
              tournamentFacts(tournament, state.lifecycle, now),
              coach,
              staffedIds.has(tournament.id) ? state.organizer : null,
              now,
            ),
          ),
        ];
      }),
    );

    const organizerRows = tournaments.flatMap((tournament) => {
      const state = states.get(tournament.id);
      if (!staffedIds.has(tournament.id) || seated.has(tournament.id) || !state)
        return [];
      return [
        organizerRow(
          tournament,
          state.phase,
          tournamentFacts(tournament, state.lifecycle, now),
          state.organizer,
          now,
        ),
      ];
    });

    const rows: DashboardRow[] = [
      ...hostedRows,
      ...organizerRows,
      ...external.map((tournament) => externalRow(tournament, now)),
    ].sort(byUrgency);

    return {
      rows,
      completedCount:
        hosted.completedCount + externalCompleted + legacyCompleted,
    };
  }

  private async states(
    tournaments: HostedTournament[],
  ): Promise<Map<string, TournamentState>> {
    const ids = tournaments.map((tournament) => tournament.id);
    const [pools, applications, unassigned, progress] = await Promise.all([
      this.draftRepo.findAllByTournaments(ids),
      this.applicationRepo.countByTournaments(ids),
      this.teamRepo.countUnassignedByTournaments(ids),
      this.matchupRepo.progressByStages(
        tournaments.flatMap((tournament) =>
          tournament.stages.map((stage) => stage._id),
        ),
      ),
    ]);
    const progressByStage = new Map(progress.map((row) => [row.stageId, row]));

    return new Map(
      tournaments.map((tournament) => {
        const own = pools.filter(
          (pool) => pool.tournamentId.toString() === tournament.id,
        );
        const signUps = applications.get(tournament.id) ?? { total: 0, pending: 0 };
        const matchups = tournament.stages.reduce(
          (sum, stage) => {
            const row = progressByStage.get(stage._id.toString());
            return row
              ? {
                  total: sum.total + row.total,
                  played: sum.played + row.played,
                  held: sum.held + row.held,
                }
              : sum;
          },
          { total: 0, played: 0, held: 0 },
        );
        const phase = lifecycle({
          completedAt: tournament.completedAt ?? null,
          seasonStart: tournament.seasonStart ?? null,
          seasonEnd: tournament.seasonEnd ?? null,
          draftStart: tournament.draftStart ?? null,
          signUpAccess: tournament.signUpAccess,
          anyPoolStarted: own.some((pool) => !isPreDraftStatus(pool.status)),
          applicationCount: signUps.total,
        });
        return [
          tournament.id,
          {
            lifecycle: phase,
            phase: seasonPhase(
              tournament.completedAt,
              own.map((pool) => pool.status),
            ),
            organizer: {
              pendingSignUps: signUps.pending,
              heldReports: matchups.held,
              pendingTrades: tournament.trades.filter(
                (trade) => trade.status === "PENDING",
              ).length,
              steps: setupSteps({
                lifecycle: phase,
                completed: !!tournament.completedAt,
                hasTierList: !!tournament.tierListId,
                poolCount: own.length,
                unscheduledPools: own.filter((pool) => !pool.draftStart).length,
                unassignedTeams: unassigned.get(tournament.id) ?? 0,
                matchupCount: matchups.total,
                playedCount: matchups.played,
                seasonStart: tournament.seasonStart ?? null,
              }),
            },
          },
        ];
      }),
    );
  }

  private async coachFacts(
    season: HostedSeason,
    tournament: HostedTournament,
    sub: string,
  ): Promise<CoachFacts> {
    return {
      grading:
        season.phase === "season" ? await this.grading(tournament, sub) : null,
    };
  }

  private async grading(
    tournament: HostedTournament,
    sub: string,
  ): Promise<CoachFacts["grading"]> {
    if (await this.preseason.cutoff(tournament)) return null;
    const [field, ballot] = await Promise.all([
      this.preseason.field(tournament),
      this.rankingRepo.findBallot(tournament.id, sub),
    ]);
    if (field.teams.size === 0) return null;
    const graded = (ballot?.grades ?? []).filter(
      (grade) => grade.grade !== null && field.teams.has(grade.team),
    ).length;
    return { graded, total: field.teams.size };
  }
}
