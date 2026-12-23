import { TransactionRunner } from "@core/database/transaction-runner";
import { nullIfNotFound, PDZError } from "@core/pdz-error";
import { ErrorCodes, ErrorDefinition } from "@core/pdz-error-codes";
import { ID } from "@pkmn/data";
import mongoose, { Types } from "mongoose";
import {
  ExternalMatchup,
  MatchupSide,
} from "@modules/matchup/sub-modules/external-matchup/external-matchup.domain";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import {
  LeagueMatchupDocument,
  MatchResultEntity,
  MatchupReportEntity,
  playedAtAfter,
  PokemonResultStatsEntity,
} from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";
import { PDZPokemon } from "@modules/pokemon/pokemon.domain";
import { isCoachedBy } from "@modules/team/team.domain";
import { PopulatedTeam, TeamRepository } from "@modules/team/team.repository";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { assertCan, can } from "@modules/tournament/tournament-policy";
import { assertWhen } from "@modules/tournament/tournament-phase";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { ResultApprovedEvent, SEASON_EVENTS } from "./season-events";
import { DraftRepository } from "@modules/draft/draft.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { copyKos } from "@modules/matchup/domain/kos";
import { MatchupAdvancement } from "./domain/advancement";
import {
  copyMatchResult,
  keepUnchangedKos,
  koOutsideGame,
  withKoCounts,
} from "./domain/match-results";
import { matchDeadline } from "./domain/match-deadline";
import { rosterVisibilityFor } from "./domain/roster-visibility";
import { MatchupViewer, toMatchupDetail } from "./domain/matchup-view";
import {
  canDisputeReport,
  isReportOpponent,
  missingReplays,
  reportReviewer,
} from "./domain/report-review";
import { getRosterByRound } from "./domain/roster";
import {
  AxisTournament,
  rosterContext,
  RosterContext,
} from "./domain/stage-axis";
import {
  hasResolvedSides,
  PopulatedStageMatchup,
} from "./domain/standings";
import {
  DisputeMatchupReportDto,
  MatchResultDto,
  PokemonResultDto,
  ReviewMatchupReportDto,
  SetMatchupDeadlineDto,
  SetMatchupNotesDto,
  SetMatchupScheduleDto,
  SubmitMatchupReportDto,
} from "./stage.dto";
import { BracketAdvancementService } from "./bracket-advancement.service";
import { StageRepository } from "./stage.repository";
import { StageDocument } from "./stage.schema";

@Injectable()
export class StageService {
  constructor(
    private readonly stageRepo: StageRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly hostedTournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
    private readonly advancement: BracketAdvancementService,
    private readonly draftRepo: DraftRepository,
    private readonly transactions: TransactionRunner,
    private readonly teamRepo: TeamRepository,
    private readonly userService: UserService,
    private readonly logWriter: TournamentLogWriter,
    private readonly events: EventEmitter2,
  ) {}

  private outcomeOf(matchup: LeagueMatchupDocument) {
    return matchup.winner
      ? [matchup.winner, matchup.side1.score ?? 0, matchup.side2.score ?? 0].join()
      : null;
  }

  private announceResult(
    tournamentId: string,
    matchup: LeagueMatchupDocument,
    before: string | null,
  ) {
    if (this.outcomeOf(matchup) === before) return;
    this.events.emit(SEASON_EVENTS.resultApproved, {
      tournamentId,
      matchupSlug: matchup.slug,
      corrected: before !== null,
    } satisfies ResultApprovedEvent);
  }

  private async rosterVisibility(
    tournament: HostedTournament,
    sub: string | undefined,
  ) {
    return rosterVisibilityFor(
      tournament,
      await this.draftRepo.findAllByTournament(tournament.id),
      sub,
    );
  }

  private async assertBothRostersVisible(
    tournament: HostedTournament,
    matchupDoc: { side1: { team: PopulatedTeam }; side2: { team: PopulatedTeam } },
    sub: string | undefined,
  ) {
    const canSeeRoster = await this.rosterVisibility(tournament, sub);
    if (
      !canSeeRoster(matchupDoc.side1.team) ||
      !canSeeRoster(matchupDoc.side2.team)
    )
      throw new PDZError(ErrorCodes.MATCHUP.ROSTERS_HIDDEN);
  }

  private async assertStageVisible(
    stage: StageDocument,
    sub?: string,
  ): Promise<StageDocument> {
    if (stage.public !== false) return stage;
    if (sub) {
      const tournament = await this.hostedTournamentRepo.findById(
        stage.tournamentId,
      );
      if (can(tournament, sub, "viewHidden")) return stage;
    }
    throw new PDZError(ErrorCodes.STAGE.NOT_FOUND, { stageSlug: stage.slug });
  }

  async listStages(leagueSlug: string, tournamentSlug: string, sub?: string) {
    const tournament = await this.hostedTournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const stages = await this.stageRepo.findAllByTournament(tournament.id);
    const canSeeHidden = can(tournament, sub, "viewHidden");

    return stages
      .filter((stage) => stage.public !== false || canSeeHidden)
      .map((stage) => ({
        _id: stage._id.toString(),
        slug: stage.slug,
        name: stage.name,
        type: stage.type,
        order: stage.order,
        public: stage.public !== false,
      }));
  }

  async getMatchupAnalysis(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub?: string,
  ) {
    const { stageDoc, tournament, matchupDoc } = await this.resolveMatchup(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );

    await this.assertBothRostersVisible(tournament, matchupDoc, sub);

    const ruleset = tournament.requireRuleset("matchupAnalysis");
    const format = tournament.requireFormat("matchupAnalysis");

    const tierList = await nullIfNotFound(
      this.tierListRepo.findForTournament(tournament),
    );

    const rosterCtx = rosterContext(tournament);
    const { roundIndex, roundDoc } = this.matchupRound(tournament, matchupDoc);

    const toSide = (side: {
      team: PopulatedTeam;
      notes?: string;
    }): MatchupSide => {
      const roster = getRosterByRound(
        side.team,
        rosterCtx,
        roundIndex === -1 ? undefined : roundIndex,
      );
      const team: PDZPokemon[] = [];
      for (const pokemon of roster) {
        try {
          team.push(
            new PDZPokemon(
              {
                id: pokemon.id,
                capt: pokemon.addons?.includes("Tera Captain")
                  ? { tera: [] }
                  : undefined,
                draftFormes: tierList?.getPokemonFormeIds(pokemon.id) as
                  ID[] | undefined,
                bannedAbilities: tierList?.bannedAbilitiesFor(pokemon.id),
              },
              ruleset,
            ),
          );
        } catch {
          continue;
        }
      }
      return {
        team,
        teamName: side.team.teamName,
        coach: side.team.primaryCoach.name,
        logo: side.team.logo ?? null,
        owner: side.team.primaryCoach?.auth0Id,
        notes: side.notes,
      };
    };

    const matchup = new ExternalMatchup({
      ruleset,
      format,
      tournamentName: tournament.name,
      stage: roundDoc?.name ?? stageDoc.name,
      aTeam: toSide(matchupDoc.side1),
      bTeam: toSide(matchupDoc.side2),
    });
    return matchup.analyze(sub);
  }

  private async resolveMatchup(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub?: string,
  ) {
    const tournament = await this.hostedTournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const matchupDoc = (await this.matchupRepo.findBySlugPopulated(
      tournament.id,
      matchupSlug,
    )) as unknown as PopulatedStageMatchup;

    const stageDoc = matchupDoc.stage
      ? await this.stageRepo.findByIdOrNull(matchupDoc.stage)
      : null;
    if (!stageDoc || stageDoc.tournamentId.toString() !== tournament.id)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_FOUND, { matchupSlug });
    await this.assertStageVisible(stageDoc, sub);

    if (!hasResolvedSides(matchupDoc))
      throw new PDZError(ErrorCodes.MATCHUP.NOT_FOUND, { matchupSlug });

    return { stageDoc, tournament, matchupDoc };
  }

  private async loadMatchupContext(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub?: string,
  ) {
    const { stageDoc, tournament, matchupDoc } = await this.resolveMatchup(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );

    const isOrganizer = can(tournament, sub, "manageResults");
    const side = !sub
      ? null
      : isCoachedBy(matchupDoc.side1.team, sub, "report")
        ? ("side1" as const)
        : isCoachedBy(matchupDoc.side2.team, sub, "report")
          ? ("side2" as const)
          : null;

    const chatEnabled = tournament.matchSettings?.chat !== false;
    const coachReportingEnabled =
      tournament.matchSettings?.coachReporting !== false;
    const opponentApproval =
      tournament.matchSettings?.opponentApproval === true;
    const report = matchupDoc.report;
    const isOpponent = isReportOpponent(matchupDoc, side);

    const viewer: MatchupViewer = {
      side,
      isOrganizer,
      chatEnabled,
      coachReportingEnabled,
      canChat: chatEnabled && (isOrganizer || side !== null),
      canReport:
        isOrganizer || (coachReportingEnabled && side !== null && !isOpponent),
      canReview: isOrganizer,
      canApprove: !!report && (isOrganizer || (opponentApproval && isOpponent)),
      canDispute: !!report && isOpponent && canDisputeReport(report),
      canSchedule: isOrganizer || side !== null,
      opponentApproval,
      requireReplays: tournament.matchSettings?.requireReplays === true,
    };

    const seated =
      side !== null ||
      (!!sub &&
        !isOrganizer &&
        (await this.teamRepo.isCoachSeatedInTournament(tournament.id, sub)));

    return { stageDoc, tournament, matchupDoc, viewer, seated };
  }

  async getMatchupDetail(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub?: string,
  ) {
    const { stageDoc, tournament, matchupDoc, viewer, seated } =
      await this.loadMatchupContext(
        leagueSlug,
        tournamentSlug,
        matchupSlug,
        sub,
      );

    const { roundIndex, roundDoc } = this.matchupRound(tournament, matchupDoc);
    const reporterId = matchupDoc.report?.submittedBy;
    const reporterName = reporterId
      ? (await this.userService.displayNamesFor([reporterId])).get(reporterId)
      : undefined;

    return toMatchupDetail(matchupDoc, {
      viewerSeated: seated,
      reporterName,
      reviewer: reportReviewer(matchupDoc, roundDoc, viewer.opponentApproval),
      roster: rosterContext(tournament),
      canSeeRoster: await this.rosterVisibility(tournament, sub),
      roundIndex,
      roundDeadline: roundDoc?.matchDeadline,
      forfeitGameDiff: tournament.forfeit.gameDiff,
      stage: {
        id: stageDoc._id.toString(),
        slug: stageDoc.slug,
        name: stageDoc.name,
      },
      round: roundDoc
        ? {
            name: roundDoc.name,
            matchDeadline: roundDoc.matchDeadline,
          }
        : null,
      viewer,
    });
  }

  async setMatchupSchedule(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    dto: SetMatchupScheduleDto,
  ) {
    const { matchupDoc, viewer } = await this.loadMatchupContext(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );
    if (!viewer.canSchedule)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_PARTICIPANT);

    matchupDoc.scheduledDate = dto.scheduledDate
      ? new Date(dto.scheduledDate)
      : undefined;
    await matchupDoc.save();

    return {
      message: dto.scheduledDate ? "Match time set" : "Match time cleared",
      scheduledDate: matchupDoc.scheduledDate?.toISOString() ?? null,
    };
  }

  async setMatchupDeadline(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    dto: SetMatchupDeadlineDto,
  ) {
    const { stageDoc, tournament, matchupDoc } = await this.resolveMatchup(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );
    assertCan(tournament, sub, "manageResults");
    assertWhen(tournament, "manage-schedule");
    if (matchupDoc.winner)
      throw new PDZError(ErrorCodes.MATCHUP.ALREADY_APPROVED, { matchupSlug });

    const { roundDoc } = this.matchupRound(tournament, matchupDoc);
    const before = matchDeadline(matchupDoc, roundDoc);
    matchupDoc.deadline = dto.deadline ? new Date(dto.deadline) : undefined;
    const after = matchDeadline(matchupDoc, roundDoc);

    await this.transactions.run(async () => {
      await matchupDoc.save();
      if (before?.getTime() === after?.getTime()) return;
      const name =
        stageDoc.public === false
          ? "a match in a hidden stage"
          : `${matchupDoc.side1.team.teamName} vs ${matchupDoc.side2.team.teamName}`;
      await this.logWriter.record(tournament, sub, {
        type: "match.deadline",
        summary: dto.deadline
          ? `Set a new deadline for ${name}`
          : `Put ${name} back on its round's deadline`,
        target: { kind: "matchup", id: matchupDoc.slug, name },
        details: {
          changes: [
            {
              field: "deadline",
              label: "Match deadline",
              before: before?.toISOString() ?? null,
              after: after?.toISOString() ?? null,
            },
          ],
        },
        reason: dto.reason?.trim() || undefined,
      });
    });

    return {
      message: dto.deadline ? "Deadline changed" : "Deadline reset",
      deadline: after?.toISOString() ?? null,
    };
  }

  async setMatchupNotes(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    dto: SetMatchupNotesDto,
  ) {
    const { matchupDoc, viewer } = await this.loadMatchupContext(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );
    if (viewer.side === null)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_PARTICIPANT);

    const notes = dto.notes?.trim() || undefined;
    matchupDoc[viewer.side].notes = notes;
    await matchupDoc.save();

    return { message: notes ? "Notes saved" : "Notes cleared" };
  }

  async submitMatchupReport(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    dto: SubmitMatchupReportDto,
  ) {
    const { tournament, matchupDoc, viewer } = await this.loadMatchupContext(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );
    if (!viewer.isOrganizer && viewer.side === null)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_PARTICIPANT);
    if (!viewer.isOrganizer && !viewer.coachReportingEnabled)
      throw new PDZError(ErrorCodes.MATCHUP.REPORTING_DISABLED);
    if (!viewer.isOrganizer)
      await this.assertBothRostersVisible(tournament, matchupDoc, sub);
    const pools = await this.assertMatchPlayable(tournament, matchupDoc);
    const notes = dto.notes?.trim() || undefined;
    if (dto.forfeit && !notes && !viewer.isOrganizer)
      throw new PDZError(ErrorCodes.MATCHUP.FORFEIT_REASON_REQUIRED);

    const results = keepUnchangedKos(
      this.buildMatchResults(dto.matches),
      viewer.isOrganizer
        ? matchupDoc.results
        : (matchupDoc.report?.results ?? matchupDoc.results),
    );
    if (
      !viewer.isOrganizer &&
      viewer.requireReplays &&
      !dto.forfeit &&
      missingReplays(results)
    )
      throw new PDZError(ErrorCodes.MATCHUP.REPLAYS_REQUIRED);
    this.assertKosInGame(results);
    this.assertResultsOnRoster(
      results,
      matchupDoc,
      rosterContext(tournament),
      this.matchupRound(tournament, matchupDoc).roundIndex,
    );
    const score = dto.score ?? this.tallyScore(results);
    const winner = dto.winner ?? this.tallyWinner(score);
    const side1Paste = dto.side1Paste?.trim() || undefined;
    const side2Paste = dto.side2Paste?.trim() || undefined;
    const submittedAt = new Date();

    if (viewer.isOrganizer) {
      const before = this.outcomeOf(matchupDoc);
      matchupDoc.results = results;
      matchupDoc.side1.score = score.team1;
      matchupDoc.side2.score = score.team2;
      matchupDoc.side1.paste = side1Paste;
      matchupDoc.side2.paste = side2Paste;
      matchupDoc.playedAt = playedAtAfter(matchupDoc, submittedAt);
      matchupDoc.winner = winner;
      matchupDoc.forfeit = dto.forfeit ?? false;
      matchupDoc.forfeitReason = dto.forfeit ? notes : undefined;
      matchupDoc.status = "approved";
      matchupDoc.report = undefined;
      await this.saveAndAdvance(matchupDoc, undefined, () =>
        this.draftRepo.markPlaying(pools, submittedAt),
      );
      await this.hostedTournamentRepo.markFirstResult(tournament.id, submittedAt);
      this.announceResult(tournament.id, matchupDoc, before);
      return { message: "Result recorded.", status: "approved" as const };
    }

    if (matchupDoc.status === "approved")
      throw new PDZError(ErrorCodes.MATCHUP.ALREADY_APPROVED, { matchupSlug });
    const previous = matchupDoc.report;
    if (isReportOpponent(matchupDoc, viewer.side))
      throw new PDZError(ErrorCodes.MATCHUP.OPPONENT_REPORTED, { matchupSlug });

    const reportingTeam = matchupDoc[viewer.side!].team;

    matchupDoc.report = {
      team: reportingTeam._id,
      submittedBy: sub,
      submittedAt,
      results,
      side1Score: score.team1,
      side2Score: score.team2,
      winner,
      forfeit: dto.forfeit || undefined,
      notes,
      side1Paste,
      side2Paste,
      dispute: previous?.dispute
        ? { at: previous.dispute.at, reason: previous.dispute.reason }
        : undefined,
    };
    matchupDoc.status = "pending";
    await this.transactions.run(async () => {
      await this.saveIfStill(
        matchupDoc,
        {
          status: { $ne: "approved" },
          "report.submittedAt": previous?.submittedAt ?? null,
          "report.dispute.at": previous?.dispute?.at ?? null,
        },
        previous
          ? ErrorCodes.MATCHUP.REPORT_CHANGED
          : ErrorCodes.MATCHUP.ALREADY_APPROVED,
      );
      await this.draftRepo.markPlaying(pools, submittedAt);
    });
    await this.hostedTournamentRepo.markFirstResult(tournament.id, submittedAt);

    return {
      message: "Result submitted for review.",
      status: "pending" as const,
    };
  }

  async disputeMatchupReport(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    dto: DisputeMatchupReportDto,
  ) {
    const { tournament, matchupDoc, viewer } = await this.loadMatchupContext(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );
    const report = matchupDoc.report;
    if (!report)
      throw new PDZError(ErrorCodes.MATCHUP.NO_REPORT, { matchupSlug });
    if (!isReportOpponent(matchupDoc, viewer.side))
      throw new PDZError(ErrorCodes.MATCHUP.NOT_PARTICIPANT);
    if (!viewer.canDispute)
      throw new PDZError(ErrorCodes.MATCHUP.ALREADY_DISPUTED);
    await this.assertMatchPlayable(tournament, matchupDoc);
    this.assertSameReport(matchupSlug, report, dto);

    report.dispute = { at: new Date(), reason: dto.reason };
    await this.saveIfStill(
      matchupDoc,
      { "report.submittedAt": report.submittedAt },
      ErrorCodes.MATCHUP.REPORT_CHANGED,
    );
    return { message: "Result disputed.", status: "disputed" as const };
  }

  private assertSameReport(
    matchupSlug: string,
    report: MatchupReportEntity,
    seen: ReviewMatchupReportDto,
  ) {
    const resubmitted =
      seen.submittedAt !== undefined &&
      new Date(seen.submittedAt).getTime() !==
        new Date(report.submittedAt).getTime();
    const disputedSince = seen.disputed === false && !!report.dispute;
    if (resubmitted || disputedSince)
      throw new PDZError(ErrorCodes.MATCHUP.REPORT_CHANGED, { matchupSlug });
  }

  async reviewMatchupReport(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    approve: boolean,
    seen: ReviewMatchupReportDto = {},
  ) {
    const { tournament, matchupDoc, viewer } = await this.loadMatchupContext(
      leagueSlug,
      tournamentSlug,
      matchupSlug,
      sub,
    );
    if (!approve || viewer.side === null)
      assertCan(tournament, sub, "manageResults");
    const report = matchupDoc.report;
    if (!report)
      throw new PDZError(ErrorCodes.MATCHUP.NO_REPORT, { matchupSlug });
    if (approve && !viewer.canApprove)
      throw new PDZError(ErrorCodes.MATCHUP.CANNOT_APPROVE);
    const pools = approve
      ? await this.assertMatchPlayable(tournament, matchupDoc)
      : [];
    this.assertSameReport(matchupSlug, report, seen);
    const sameReport = {
      "report.submittedAt": report.submittedAt,
      "report.dispute.at": report.dispute?.at ?? null,
    };

    if (!approve) {
      matchupDoc.report = undefined;
      matchupDoc.status = matchupDoc.winner ? "approved" : undefined;
      await this.saveIfStill(
        matchupDoc,
        sameReport,
        ErrorCodes.MATCHUP.REPORT_CHANGED,
      );
      return { message: "Report rejected.", status: "rejected" as const };
    }

    const before = this.outcomeOf(matchupDoc);
    matchupDoc.results = report.results.map(copyMatchResult);
    matchupDoc.side1.score = report.side1Score ?? 0;
    matchupDoc.side2.score = report.side2Score ?? 0;
    matchupDoc.side1.paste = report.side1Paste ?? matchupDoc.side1.paste;
    matchupDoc.side2.paste = report.side2Paste ?? matchupDoc.side2.paste;
    matchupDoc.playedAt = playedAtAfter(matchupDoc, report.submittedAt);
    matchupDoc.winner =
      report.winner ??
      this.tallyWinner({
        team1: report.side1Score ?? 0,
        team2: report.side2Score ?? 0,
      });
    matchupDoc.forfeit = report.forfeit ?? false;
    matchupDoc.forfeitReason = report.forfeit ? report.notes : undefined;
    matchupDoc.status = "approved";
    matchupDoc.report = undefined;
    await this.saveAndAdvance(matchupDoc, sameReport, () =>
      this.draftRepo.markPlaying(pools, report.submittedAt),
    );
    this.announceResult(tournament.id, matchupDoc, before);

    return { message: "Report approved.", status: "approved" as const };
  }

  private buildMatchResults(matches: MatchResultDto[]): MatchResultEntity[] {
    const toStats = (
      pokemon: Map<string, PokemonResultDto>,
    ): Map<string, PokemonResultStatsEntity> =>
      new Map(
        [...pokemon].map(([id, stats]) => [
          id,
          {
            status: stats.status,
            kills: stats.kills
              ? {
                  direct: stats.kills.direct,
                  indirect: stats.kills.indirect,
                  teammate: stats.kills.teammate,
                }
              : undefined,
          },
        ]),
      );

    return matches.map((match) =>
      withKoCounts({
        replay: match.link,
        winner: match.winner,
        side1: {
          score: match.team1.score,
          pokemon: toStats(match.team1.pokemon),
        },
        side2: {
          score: match.team2.score,
          pokemon: toStats(match.team2.pokemon),
        },
        ...(match.kos ? { kos: copyKos(match.kos) } : {}),
      }),
    );
  }

  private assertKosInGame(results: MatchResultEntity[]) {
    for (const result of results) {
      const ref = koOutsideGame(result);
      if (ref)
        throw new PDZError(ErrorCodes.MATCHUP.KO_NOT_IN_GAME, {
          side: ref.team,
          pokemon: ref.pokemon,
        });
    }
  }

  private matchupRound(
    tournament: AxisTournament,
    matchupDoc: { round?: Types.ObjectId },
  ) {
    const rounds = tournament.rounds ?? [];
    const roundIndex = matchupDoc.round
      ? rounds.findIndex((round) => round._id.equals(matchupDoc.round!))
      : -1;
    return {
      roundIndex,
      roundDoc: roundIndex === -1 ? undefined : rounds[roundIndex],
    };
  }

  private assertResultsOnRoster(
    results: MatchResultEntity[],
    matchupDoc: {
      side1: { team: PopulatedTeam };
      side2: { team: PopulatedTeam };
    },
    rosterCtx: RosterContext,
    roundIndex: number,
  ) {
    for (const side of ["side1", "side2"] as const) {
      const roster = new Set(
        getRosterByRound(matchupDoc[side].team, rosterCtx, roundIndex).map(
          (pokemon) => pokemon.id,
        ),
      );
      for (const result of results)
        for (const pokemon of result[side].pokemon.keys())
          if (!roster.has(pokemon))
            throw new PDZError(ErrorCodes.MATCHUP.NOT_ON_ROSTER, {
              side,
              pokemon,
            });
    }
  }

  private tallyScore(results: MatchResultEntity[]) {
    return results.reduce(
      (totals, result) => ({
        team1: totals.team1 + (result.winner === "side1" ? 1 : 0),
        team2: totals.team2 + (result.winner === "side2" ? 1 : 0),
      }),
      { team1: 0, team2: 0 },
    );
  }

  private tallyWinner(score: { team1: number; team2: number }) {
    if (score.team1 > score.team2) return "side1" as const;
    if (score.team2 > score.team1) return "side2" as const;
    return "draw" as const;
  }

  private async saveIfStill(
    matchup: LeagueMatchupDocument,
    condition: Record<string, unknown>,
    conflict: ErrorDefinition,
  ) {
    matchup.$where = condition;
    try {
      await matchup.save();
    } catch (error) {
      if (error instanceof mongoose.Error.DocumentNotFoundError)
        throw new PDZError(conflict, { matchupSlug: matchup.slug });
      throw error;
    } finally {
      matchup.$where = {};
    }
  }

  private async assertMatchPlayable(
    tournament: HostedTournament,
    matchupDoc: {
      side1: { team?: { draftId?: Types.ObjectId | null } | null };
      side2: { team?: { draftId?: Types.ObjectId | null } | null };
    },
  ): Promise<Types.ObjectId[]> {
    const pools = await this.draftRepo.findPoolsOfTeams([
      matchupDoc.side1.team,
      matchupDoc.side2.team,
    ]);
    assertWhen(tournament, "play-matchups", pools);
    return pools.map((pool) => pool._id);
  }

  private async saveAndAdvance(
    matchup: LeagueMatchupDocument,
    condition?: Record<string, unknown>,
    alongside?: () => Promise<void>,
  ) {
    await this.transactions.run(async () => {
      if (condition)
        await this.saveIfStill(
          matchup,
          condition,
          ErrorCodes.MATCHUP.REPORT_CHANGED,
        );
      else await matchup.save();
      if (alongside) await alongside();
      if (!matchup.stage) return;
      const stageDoc = await this.stageRepo.findByIdOrNull(matchup.stage);
      if (stageDoc)
        await this.advancement.applyToTournament(stageDoc.tournamentId);
    });
  }

  async setMatchupAdvancement(
    leagueSlug: string,
    tournamentSlug: string,
    matchupSlug: string,
    sub: string,
    advances: MatchupAdvancement | null,
  ) {
    const tournament = await this.hostedTournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSchedule");

    const matchup = await this.matchupRepo.findBySlug(tournament.id, matchupSlug);
    const stageDoc = matchup.stage
      ? await this.stageRepo.findByIdOrNull(matchup.stage)
      : null;
    if (!stageDoc || stageDoc.tournamentId.toString() !== tournament.id)
      throw new PDZError(ErrorCodes.MATCHUP.NOT_FOUND, { matchupSlug });

    matchup.advances = advances ?? undefined;
    const changed = await this.transactions.run(async () => {
      await matchup.save();
      return this.advancement.applyToTournament(stageDoc.tournamentId);
    });

    return {
      message:
        advances === null
          ? `Advancement cleared; ${changed} bracket slot(s) updated.`
          : advances === "none"
            ? `No team advances from this match; ${changed} bracket slot(s) updated.`
            : `Advancement set; ${changed} bracket slot(s) updated.`,
      advances: advances ?? null,
    };
  }
}
