import { ArchiveRepository } from "@modules/archive/archive.repository";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueService } from "@modules/league/league.service";
import { seasonPhase } from "@modules/league/my-league-entry";
import { MySeasonsService } from "@modules/league/my-seasons.service";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PowerRankingRepository } from "@modules/power-ranking/power-ranking.repository";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import { reportReviewer } from "@modules/stage/domain/report-review";
import { awaitingTeamId } from "@modules/stage/domain/trades";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { ExternalTournamentRepository } from "@modules/tournament/sub-modules/external-tournament/external-tournament.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Injectable } from "@nestjs/common";
import {
  CoachFacts,
  HomeRow,
  externalRow,
  HostedSeason,
  hostedRow,
  organizerRow,
  tournamentFacts,
} from "./leagues-home.domain";
import { byUrgency, OrganizerInput } from "./leagues-home.items";
import { setupSteps } from "./leagues-home.setup";

type TournamentState = {
  phase: ReturnType<typeof seasonPhase>;
  organizer: OrganizerInput;
};

@Injectable()
export class LeaguesHomeService {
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
    private readonly leagueService: LeagueService,
  ) {}

  async getLeaguesHome(sub: string) {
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
              tournamentFacts(tournament, now),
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
          tournamentFacts(tournament, now),
          state.organizer,
          now,
        ),
      ];
    });

    const rows: HomeRow[] = [
      ...hostedRows,
      ...organizerRows,
      ...external.map((tournament) => externalRow(tournament, now)),
    ].sort(byUrgency);

    return {
      rows,
      leagues: await this.leagueService.getMemberDirectory(
        sub,
        new Set(
          rows.flatMap((row) => (row.hosted ? [row.hosted.leagueSlug] : [])),
        ),
      ),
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
    const heldReports = await this.matchupRepo.findHeldReportsByStages(
      tournaments
        .filter((tournament) => tournament.matchSettings?.opponentApproval)
        .flatMap((tournament) => tournament.stages.map((stage) => stage._id)),
    );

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
        return [
          tournament.id,
          {
            phase: seasonPhase(tournament.phase),
            organizer: {
              pendingSignUps: signUps.pending,
              heldReports: tournament.matchSettings?.opponentApproval
                ? heldReports.filter(
                    (matchup) =>
                      tournament.stages.some((stage) =>
                        stage._id.equals(matchup.stage),
                      ) &&
                      reportReviewer(
                        matchup,
                        tournament.rounds.find((round) =>
                          round._id.equals(matchup.round),
                        ),
                        true,
                      ) === "organizers",
                  ).length
                : matchups.held,
              pendingTrades: tournament.trades.filter(
                (trade) =>
                  trade.status === "PENDING" && !awaitingTeamId(trade),
              ).length,
              steps: setupSteps({
                phase: tournament.phase,
                hasTierList: !!tournament.tierListId,
                pendingSignUps: signUps.pending,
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
