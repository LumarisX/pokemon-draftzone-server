import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { MatchupReportEntity } from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { can } from "@modules/tournament/tournament-policy";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import { BracketAdvancementService } from "./bracket-advancement.service";
import { buildMatchLabels } from "./domain/match-labels";
import { disputeView } from "./domain/matchup-view";
import { reportReviewer, ReportReviewer } from "./domain/report-review";
import { scheduleMatchups } from "./domain/schedule-view";
import { rosterVisibilityFor } from "./domain/roster-visibility";
import { rosterContext } from "./domain/stage-axis";
import { PopulatedStageMatchup } from "./domain/standings";
import { StageRepository } from "./stage.repository";

function reportSummary(
  reporterNames: ReadonlyMap<string, string>,
  report: MatchupReportEntity | undefined,
  reviewer: ReportReviewer | null,
) {
  if (!report) return undefined;
  return {
    submittedByName:
      (report.submittedBy && reporterNames.get(report.submittedBy)) ??
      "A coach",
    submittedAt: report.submittedAt,
    score: { team1: report.side1Score ?? 0, team2: report.side2Score ?? 0 },
    winner: report.winner,
    forfeit: report.forfeit ?? false,
    notes: report.notes,
    reviewer,
    dispute: disputeView(report),
  };
}

@Injectable()
export class TournamentScheduleService {
  constructor(
    private readonly stageRepo: StageRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly teamRepo: TeamRepository,
    private readonly advancement: BracketAdvancementService,
    private readonly draftRepo: DraftRepository,
    private readonly userService: UserService,
  ) {}

  async getSchedule(
    leagueSlug: string,
    tournamentSlug: string,
    options: {
      teamSlug?: string | string[];
      roundFilter?: string;
      sub?: string;
    } = {},
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const canSeeHidden = can(tournament, options.sub, "viewHidden");
    const canReviewResults = can(tournament, options.sub, "manageResults");
    const canManageSchedule = can(tournament, options.sub, "manageSchedule");

    const stages = (
      await this.stageRepo.findAllByTournament(tournament.id)
    ).filter((stage) => stage.public !== false || canSeeHidden);
    const stageById = new Map(
      stages.map((stage) => [stage._id.toString(), stage]),
    );

    const teamIds = await this.teamRepo.findIdsBySlugs(
      tournament.id,
      (Array.isArray(options.teamSlug)
        ? options.teamSlug
        : [options.teamSlug]
      ).filter((slug): slug is string => Boolean(slug)),
    );
    const hasTeamFilter = options.teamSlug !== undefined;

    const axis = tournament.rounds;
    const currentIndex = tournament.currentRoundIndex;

    const currentOnly = options.roundFilter?.toLowerCase() === "current";
    const current = axis[currentIndex];
    const rounds = axis.filter(
      (round) => !currentOnly || (current && round._id.equals(current._id)),
    );

    const matchups = (await this.matchupRepo.findByRoundsAcrossStages(
      stages.map((stage) => stage._id),
      rounds.map((round) => round._id),
      hasTeamFilter ? { teamIds } : undefined,
    )) as unknown as PopulatedStageMatchup[];

    const matchLabels = buildMatchLabels(
      await this.matchupRepo.findLabelFieldsByStages(
        stages.map((stage) => stage._id),
      ),
      new Map(axis.map((round, index) => [round._id.toString(), index])),
    );

    const { walkovers, feeding } = await this.advancement.findStatus(
      stages.map((stage) => stage._id),
    );

    const byRound = new Map<string, Map<string, PopulatedStageMatchup[]>>();
    for (const matchup of matchups) {
      if (!matchup.round || !matchup.stage) continue;
      const roundKey = matchup.round.toString();
      const stageKey = matchup.stage.toString();
      const stagesInRound = byRound.get(roundKey) ?? new Map();
      stagesInRound.set(stageKey, [
        ...(stagesInRound.get(stageKey) ?? []),
        matchup,
      ]);
      byRound.set(roundKey, stagesInRound);
    }

    const roster = rosterContext(tournament);
    const canSeeRoster = rosterVisibilityFor(
      tournament,
      await this.draftRepo.findAllByTournament(tournament.id),
      options.sub,
    );

    const reporterNames: ReadonlyMap<string, string> = canReviewResults
      ? await this.userService.displayNamesFor(
          matchups.map((matchup) => matchup.report?.submittedBy),
        )
      : new Map();

    const view = axis
      .map((round, roundIndex) => ({ round, roundIndex }))
      .filter(({ round }) => rounds.some((r) => r._id.equals(round._id)))
      .map(({ round, roundIndex }) => {
        const stagesInRound = byRound.get(round._id.toString()) ?? new Map();
        return {
          _id: round._id,
          name: round.name,
          matchDeadline: round.matchDeadline ?? null,
          stages: [...stagesInRound.entries()]
            .map(([stageId, stageMatchups]) => ({
              stage: stageById.get(stageId),
              stageMatchups,
            }))
            .filter((entry) => entry.stage)
            .sort((a, b) => a.stage!.order - b.stage!.order)
            .map(({ stage, stageMatchups }) => {
              const scheduled = scheduleMatchups(stageMatchups, {
                roster,
                canSeeRoster,
                roundIndex,
                roundDeadline: round.matchDeadline,
                forfeitGameDiff: tournament.forfeit.gameDiff,
                keepUnresolvedOpponent: hasTeamFilter,
                matchLabels,
                walkovers,
                feeding: canManageSchedule ? feeding : undefined,
              });
              if (!canReviewResults) {
                return {
                  _id: stage!._id,
                  slug: stage!.slug,
                  name: stage!.name,
                  type: stage!.type,
                  matchups: scheduled,
                };
              }
              const matchupsById = new Map<string, PopulatedStageMatchup>(
                stageMatchups.map((matchup: PopulatedStageMatchup) => [
                  matchup._id.toString(),
                  matchup,
                ]),
              );
              return {
                _id: stage!._id,
                slug: stage!.slug,
                name: stage!.name,
                type: stage!.type,
                matchups: scheduled.map((matchup) => {
                  const doc = matchupsById.get(matchup.id);
                  return {
                    ...matchup,
                    status: doc?.status,
                    report: reportSummary(
                      reporterNames,
                      doc?.report,
                      doc
                        ? reportReviewer(
                            doc,
                            round,
                            tournament.matchSettings?.opponentApproval === true,
                          )
                        : null,
                    ),
                  };
                }),
              };
            })
            .filter((stage) => stage.matchups.length > 0),
        };
      });

    const returned = hasTeamFilter
      ? view.filter((round) => round.stages.length > 0)
      : view;
    const earlierRounds = new Set(
      axis.slice(0, Math.max(currentIndex, 0)).map((r) => r._id.toString()),
    );

    return {
      rounds: returned,
      currentRoundIndex:
        currentIndex < 0
          ? currentIndex
          : returned.filter((r) => earlierRounds.has(r._id.toString())).length,
      weekCount: axis.length,
    };
  }
}
