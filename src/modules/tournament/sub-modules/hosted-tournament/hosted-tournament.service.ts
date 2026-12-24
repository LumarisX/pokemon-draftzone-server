import { TransactionRunner } from "@core/database/transaction-runner";
import { nullIfNotFound, PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { generateSlug } from "@core/slug";
import { S3Service } from "@core/storage/s3.service";
import { UploadFolder } from "@modules/upload/upload-folder.enum";
import { UploadsService } from "@modules/upload/upload.service";
import { isOwnedBy } from "@modules/coach/coach.domain";
import { CoachRepository } from "@modules/coach/coach.repository";
import { getName } from "@modules/data/domain/pokedex";
import { DiscordService } from "@modules/discord/discord.service";
import {
  canSeeTeamPicks,
  duplicatesAllowed,
} from "@modules/draft/domain/pick-visibility";
import {
  bankChangeProblem,
  DraftClockChange,
  mergeDraftClock,
} from "@modules/draft/domain/draft-clock";
import { isPreDraftStatus } from "@modules/draft/domain/pick-order";
import { sharedPoolRules } from "@modules/draft/domain/pool-rules";
import { isTeamRosterValid } from "@modules/draft/domain/tier-cost";
import { DraftDocument } from "@modules/draft/draft.schema";
import {
  DraftRepository,
  PopulatedTournament,
} from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { getLatestRoster } from "@modules/stage/domain/roster";
import {
  captainRosterRow,
  pokemonTierLookup,
  rosterRow,
} from "@modules/stage/domain/roster-row";
import { rosterContext } from "@modules/stage/domain/stage-axis";
import {
  calculatePokemonStandings,
  calculateTeamStandings,
  calculateTeamScore,
  PopulatedStageMatchup,
  standingsCuts,
} from "@modules/stage/domain/standings";
import { StageRepository } from "@modules/stage/stage.repository";
import { StageDocument } from "@modules/stage/stage.schema";
import { letterCollisions } from "@modules/team/domain/team-names";
import { isCoachedBy } from "@modules/team/team.domain";
import { PopulatedTeam, TeamRepository } from "@modules/team/team.repository";
import { resolveIdentity } from "@modules/team-identity/domain/catalog";
import { TeamIdentityRepository } from "@modules/team-identity/team-identity.repository";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import {
  TournamentApplicationDocument,
  TournamentApplicationStatus,
} from "@modules/tournament-application/tournament-application.schema";
import { actingCoach, isActiveCoach } from "@modules/tournament/membership";
import { assertCan, can } from "@modules/tournament/tournament-policy";
import { assertPhase, phaseAllows } from "@modules/tournament/tournament-phase";
import { TeamDropRepository } from "@modules/team-drop/team-drop.repository";
import { CoachHistoryService } from "./coach-history.service";
import { SEASON_CHANNEL_KEYS } from "./discord-channels";
import { visibilityProblem } from "./tournament-visibility";
import { Injectable } from "@nestjs/common";
import { UserService } from "@modules/user/user.service";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Types } from "mongoose";
import {
  assertPrizeSplit,
  assertRosterRules,
  HostedTournament,
  TournamentRule,
} from "./hosted-tournament.domain";
import { platformNames } from "./platforms";
import { shuffled, spreadAcrossPools } from "./pool-seating";
import {
  DecideApplicationDto,
  ReplaceCoachDto,
  RuleSectionDto,
  SeatAtRandomDto,
  SignUpDto,
  TeamAssignmentDto,
  TeamIdentityRefDto,
  UpdateCoachDetailsDto,
  UpdateHostedTournamentSettingsDto,
  UpdateTeamDto,
} from "./hosted-tournament.dto";
import { HostedTournamentMapper } from "./hosted-tournament.mapper";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { draftRulesLocked } from "./draft-rules-lock";
import {
  rulesFacts,
  RulesPage,
  RulesShown,
  rulesShownOf,
} from "./rules-page";
import {
  describeAssignment,
  describeChanges,
  mergeMatchSettings,
  provided,
  SECTION_LABELS,
  settingsChanges,
  SIGN_UP_DECISIONS,
} from "./settings-log";
import {
  blockedSections,
  changedSections,
  LockFacts,
  SECTION_LOCKS,
} from "./settings-locks";
import {
  computeTournamentOutcomes,
  findUnresolvedMatchups,
} from "./tournament-outcomes";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { achievementProgress } from "@modules/achievement/domain/achievement";
import { emptySeason } from "@modules/achievement/domain/team-season";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import {
  ACHIEVEMENTS,
  achievementCatalog,
} from "@modules/achievement/domain/catalog";
import {
  StandingsResponse,
  TeamListResponse,
  TeamPageResponse,
  TeamsByPoolResponse,
} from "./hosted-tournament.responses";
import {
  activeQuestions,
  answerBool,
  answerText,
  DROPPED_BEFORE_QUESTION_ID,
  DROPPED_WHY_QUESTION_ID,
  EXPERIENCE_QUESTION_ID,
  validateAnswers,
} from "./signup-questions";
import {
  ApplicationSubmittedEvent,
  CoachSeatedEvent,
  TeamsDroppedEvent,
  TOURNAMENT_EVENTS,
} from "./tournament-events";

const COMPLETED_EDITABLE = new Set(["visibility", "reason"]);

const WITHDRAWABLE: readonly TournamentApplicationStatus[] = [
  "pending",
  "waitlisted",
];

function applicantSeat(
  application: TournamentApplicationDocument,
  teamById: Map<string, PopulatedTeam>,
) {
  const team = application.resultingTeamId
    ? teamById.get(application.resultingTeamId.toString())
    : undefined;
  const coach = application.resultingCoachId
    ? team?.coaches?.find((member) =>
        member._id.equals(application.resultingCoachId),
      )
    : undefined;
  return {
    team,
    coach,
    discordId: coach?.discordId ?? application.discordId,
  };
}

@Injectable()
export class HostedTournamentService {
  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
    private readonly teamRepo: TeamRepository,
    private readonly coachRepo: CoachRepository,
    private readonly applicationRepo: TournamentApplicationRepository,
    private readonly draftRepo: DraftRepository,
    private readonly stageRepo: StageRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly discordService: DiscordService,
    private readonly s3Service: S3Service,
    private readonly uploads: UploadsService,
    private readonly transactions: TransactionRunner,
    private readonly events: EventEmitter2,
    private readonly logWriter: TournamentLogWriter,
    private readonly identities: TeamIdentityRepository,
    private readonly userService: UserService,
    private readonly preseason: PreseasonService,
    private readonly drops: TeamDropRepository,
    private readonly history: CoachHistoryService,
  ) {}

  async removeParticipant(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    coachId: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");
    if (!Types.ObjectId.isValid(coachId))
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, { coachId });

    const coach = await this.coachRepo.findByIdOrNull(coachId);
    if (!coach || coach.leftAt)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, { coachId });

    const team = await this.teamRepo.findByIdOrNull(coach.teamId);
    if (!team || team.tournamentId.toString() !== tournament.id)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, { coachId });

    const stages = await this.stageRepo.findAllByTournament(tournament.id);
    const played = await this.matchupRepo.findByStages(
      stages.map((stage) => stage._id),
      { teamIds: [team._id] },
    );
    if (played.length > 0)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_HAS_MATCHES, {
        coachId,
        matchups: played.length,
      });

    await this.transactions.run(async () => {
      await this.teamRepo.delete(team._id);
      await this.coachRepo.deleteAllByTeam(team._id);
      await this.applicationRepo.denyAllForTeam(team._id, sub);
      await this.logWriter.record(tournament, sub, {
        type: "team.removed",
        summary: `Removed ${team.teamName} (${coach.name})`,
        target: { kind: "team", name: team.teamName },
      });
    });

    return { message: "Participant removed." };
  }

  async getTeam(
    leagueSlug: string,
    tournamentSlug: string,
    teamSlug: string,
    sub?: string,
  ): Promise<TeamPageResponse> {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    const team = await this.teamRepo.findBySlug(tournament.id, teamSlug);

    const canSeeHidden = can(tournament, sub, "viewHidden");
    const stages = (
      await this.stageRepo.findAllByTournament(tournament.id)
    ).filter((stage) => stage.public !== false || canSeeHidden);
    const coach = team.primaryCoach;

    const viewerIsCoach = isCoachedBy(team, sub, "chat");
    const teamDraft = team.draftId
      ? await this.draftRepo.findById(team.draftId)
      : null;
    const picksHidden =
      !!teamDraft && !canSeeTeamPicks(tournament, teamDraft, team, sub);
    const roster = rosterContext(tournament);
    const canManageTeam =
      !!sub && !tournament.completed && can(tournament, sub, "manageParticipants");
    const canEditTeam =
      !!sub &&
      viewerIsCoach &&
      !tournament.completed &&
      !team.nameLockedBy &&
      !!actingCoach(team, sub, "manageRoster") &&
      (await this.mayChangeIdentity(team.identityId, sub));
    const coachProfileIds = await this.userService.profileIdsFor([coach.auth0Id]);
    const canSeeCoachDiscord =
      !!sub &&
      (viewerIsCoach ||
        can(tournament, sub, "manageParticipants") ||
        (await this.teamRepo.isCoachSeatedInTournament(tournament.id, sub)));
    const identity = {
      id: team._id.toString(),
      slug: team.slug,
      baseName: team.baseName ?? team.teamName,
      coachId: coach._id.toString(),
      coachProfileId: coachProfileIds.get(coach.auth0Id),
      isCoach: viewerIsCoach,
      canEditTeam,
      canManageTeam,
      nameLocked: !!team.nameLockedBy,
      pointTotal: tournament.pointTotal,
      picksHidden,
      pickCount: team.pickLog?.length ?? 0,
      tournamentCompleted: tournament.completed,
      completedForMe:
        viewerIsCoach &&
        (team.coaches ?? []).some(
          (seat) => seat.auth0Id === sub && !!seat.completedAt,
        ),
      dropped: team.status === "dropped",
      canLeave:
        viewerIsCoach &&
        coach.auth0Id === sub &&
        team.status !== "dropped" &&
        phaseAllows(tournament, "leave-tournament"),
      ...(teamDraft
        ? { pool: { poolSlug: teamDraft.slug, name: teamDraft.name } }
        : {}),
      ...(viewerIsCoach
        ? {
            gameName: coach.gameName,
            discordName: coach.discordName,
            discordConnected: Boolean(coach.discordId),
          }
        : {}),
      ...(canSeeCoachDiscord ? { coachDiscordName: coach.discordName } : {}),
    };

    const draftRoster: TeamPageResponse["draft"] = (
      picksHidden ? [] : getLatestRoster(team, roster)
    ).map((pokemon) => rosterRow(pokemon, tournament.tierList));

    if (stages.length === 0)
      return {
        ...identity,
        name: team.teamName,
        timezone: coach.timezone,
        coach: coach.name,
        logo: team.logo,
        draft: draftRoster,
      };

    const teamMatchups = (await this.matchupRepo.findByStages(
      stages.map((s) => s._id),
      { teamIds: [team._id] },
    )) as unknown as PopulatedStageMatchup[];

    const pokemonStandings = await calculatePokemonStandings(
      teamMatchups,
      team._id.toString(),
    );

    pokemonStandings.forEach((pokemon) => {
      const draftPokemonEntry = draftRoster.find((p) => p.id === pokemon.id);
      if (draftPokemonEntry) draftPokemonEntry.record = pokemon.record;
    });

    const teamRecord = await calculateTeamScore(
      teamMatchups,
      roster.rounds,
      team,
      tournament,
    );

    return {
      ...identity,
      name: team.teamName,
      timezone: coach.timezone,
      coach: coach.name,
      logo: team.logo,
      draft: draftRoster,
      record: {
        wins: teamRecord.wins,
        draws: teamRecord.draws,
        losses: teamRecord.losses,
        points: teamRecord.points,
        pokemonDiff: teamRecord.pokemonDiff,
        gameDiff: teamRecord.gameDiff,
      },
    };
  }

  async getStandings(
    leagueSlug: string,
    tournamentSlug: string,
    sub?: string,
  ): Promise<StandingsResponse> {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );

    const canSeeHidden = can(tournament, sub, "viewHidden");
    const visibleStages = (
      await this.stageRepo.findAllByTournament(tournament.id)
    ).filter((stage) => stage.public !== false || canSeeHidden);

    const composedStages = await Promise.all(
      visibleStages.map((stage) => this.composeStageTeams(stage)),
    );

    const filters: StandingsResponse["filters"] = [
      { value: "all", label: "All Stages" },
      ...visibleStages.map((stage) => ({
        value: stage.slug,
        label: stage.name,
        type: stage.type,
        cuts: standingsCuts(stage._id.toString(), visibleStages),
      })),
    ];

    const views: StandingsResponse["views"] = {};

    const allMatchups = (await this.matchupRepo.findByStages(
      visibleStages.map((s) => s._id),
    )) as unknown as PopulatedStageMatchup[];
    const roundIds = new Set(
      tournament.rounds.map((round) => round._id.toString()),
    );
    const tierOf = pokemonTierLookup(tournament.tierList);
    const pokemonStandings = async (matchups: PopulatedStageMatchup[]) =>
      (
        await calculatePokemonStandings(matchups, undefined, tournament.rounds)
      ).map((pokemon) => ({ ...pokemon, ...tierOf(pokemon.id) }));

    const draftPositions = await this.draftRepo.draftPositions(tournament);

    for (const stage of composedStages) {
      const stageId = stage._id.toString();
      const matchups = allMatchups.filter(
        (matchup) =>
          matchup.stage?.toString() === stageId &&
          !!matchup.round &&
          roundIds.has(matchup.round.toString()),
      );

      const { teamStandings, diffMode, rules } =
        await calculateTeamStandings(
          matchups,
          stage,
          tournament,
          draftPositions,
          { movement: true },
        );
      views[stage.slug] = {
        teamStandings: { diffMode, rules, teams: teamStandings },
        pokemonStandings: await pokemonStandings(matchups),
      };
    }

    const allTeamsById = new Map<string, PopulatedTeam>();
    for (const stage of composedStages) {
      for (const team of stage.teams)
        allTeamsById.set(team._id.toString(), team);
    }
    const combinedStage = {
      teams: Array.from(allTeamsById.values()),
    } as unknown as StageDocument & { teams: PopulatedTeam[] };
    const combined = await calculateTeamStandings(
      allMatchups,
      combinedStage,
      tournament,
      draftPositions,
    );
    views.all = {
      teamStandings: {
        diffMode: combined.diffMode,
        rules: combined.rules,
        teams: combined.teamStandings,
      },
      pokemonStandings: await pokemonStandings(allMatchups),
    };

    return {
      filters,
      rounds: tournament.rounds.map((round) => ({ name: round.name })),
      views,
    };
  }

  async setMySeasonCompleted(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    completed: boolean,
  ): Promise<void> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const seats = await this.coachRepo.findByAuth0Id(sub);
    const teams = await this.teamRepo.findManyByIds(
      seats.map((seat) => seat.teamId),
    );
    const team = teams.find(
      (candidate) => candidate.tournamentId.toString() === tournament.id,
    );
    if (!team)
      throw new PDZError(ErrorCodes.TEAM.NOT_FOUND, { tournamentSlug });
    await this.coachRepo.setCompleted(
      sub,
      team._id,
      completed ? new Date() : null,
    );
  }

  private async computeOutcomes(
    tournament: HostedTournament,
    options: { final?: boolean; publicOnly?: boolean } = {},
  ) {
    return computeTournamentOutcomes(
      {
        stageRepo: this.stageRepo,
        teamRepo: this.teamRepo,
        matchupRepo: this.matchupRepo,
        draftRepo: this.draftRepo,
      },
      tournament,
      { ...options, crowd: await this.preseason.crowd(tournament) },
    );
  }

  async getTeamAchievements(
    leagueSlug: string,
    tournamentSlug: string,
    teamSlug: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const team = await this.teamRepo.findBySlug(tournament.id, teamSlug);
    const catalog = achievementCatalog();
    const stored = tournament.completedAt ? team.outcome?.achievements : undefined;

    if (stored) {
      const byId = new Map(stored.map((entry) => [entry.id, entry]));
      return {
        final: true,
        achievements: catalog.map((definition) => {
          const entry = byId.get(definition.id);
          return {
            ...definition,
            rarity: entry?.rarity ?? null,
            tier: entry?.tier ?? -1,
            count: entry?.count ?? 0,
            next: null,
            earnedAt: entry?.earnedAt ?? null,
          };
        }),
      };
    }

    const { seasons } = await this.computeOutcomes(tournament, {
      publicOnly: true,
    });
    const season =
      seasons.get(team._id.toString()) ?? emptySeason(team._id.toString());
    return {
      final: false,
      achievements: ACHIEVEMENTS.map((definition, index) => {
        const progress = achievementProgress(definition, season);
        return {
          ...catalog[index],
          rarity: progress.rarity,
          tier: progress.tier,
          count: progress.count,
          next: progress.next,
          earnedAt: progress.earnedAt,
        };
      }),
    };
  }

  async getFinalResults(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");
    const [{ results, bracketMatchups, pendingReports }, unresolved] =
      await Promise.all([
        this.computeOutcomes(tournament),
        findUnresolvedMatchups(
          { stageRepo: this.stageRepo, matchupRepo: this.matchupRepo },
          tournament,
        ),
      ]);
    return {
      name: tournament.name,
      logo: tournament.logo ?? null,
      completedAt: tournament.completedAt ?? null,
      phase: tournament.phase,
      hasBracket: bracketMatchups > 0,
      unresolved,
      pendingReports,
      results: results.map(({ teamId: _teamId, ...result }) => result),
    };
  }

  private async composeStageTeams(
    stage: StageDocument,
  ): Promise<StageDocument & { teams: PopulatedTeam[] }> {
    const teamIds = this.stageRepo.teamIdsInSeedOrder(stage);
    const teams = await this.teamRepo.findManyByIds(teamIds);
    return Object.assign(stage, { teams });
  }

  async getTournament(leagueSlug: string, tournamentSlug: string) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    return HostedTournamentMapper.toClientPayload(tournament);
  }

  async getInfo(leagueSlug: string, tournamentSlug: string, sub?: string) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );

    const drafts = await this.draftRepo.findAllByTournament(tournament.id);

    return {
      name: tournament.name,
      tournamentSlug: tournament.slug,
      description: tournament.description,
      format: tournament.format?.name ?? null,
      ruleset: tournament.ruleset?.name ?? null,
      platforms: platformNames(tournament.platforms),
      signUpDeadline: tournament.signUpDeadline,
      draftStart: tournament.draftStart,
      draftEnd: tournament.draftEnd,
      seasonStart: tournament.seasonStart,
      seasonEnd: tournament.seasonEnd,
      completedAt: tournament.completedAt ?? null,
      phase: tournament.phase,
      signUpOpen: tournament.publicSignUpsOpen(),
      subSignUpOpen: tournament.publicSubSignUpsOpen(),
      signUpMode: tournament.signUpMode(),
      logo: tournament.logo,
      pools: drafts.map((draft) => ({
        poolSlug: draft.slug,
        name: draft.name,
      })),
      discord: tournament.discord,
      tierListId: tournament.tierListId,
      draftCount: tournament.draftCount,
      pointTotal: tournament.pointTotal,
      signUpAccess: tournament.signUpAccess,
      requireDiscord: tournament.requireDiscord,
      signUpQuestions: activeQuestions(tournament.signUpQuestions).map(
        (question) => ({
          id: question.id,
          label: question.label,
          help: question.help,
          type: question.type,
          options: [...question.options],
          required: question.required,
          maxLength: question.maxLength,
          dependsOn: question.dependsOn
            ? {
                questionId: question.dependsOn.questionId,
                equals: question.dependsOn.equals,
              }
            : undefined,
        }),
      ),
    };
  }

  private picksHiddenFor(
    tournament: HostedTournament,
    drafts: DraftDocument[],
    team: PopulatedTeam,
    sub: string | undefined,
  ): boolean {
    const draft = team.draftId
      ? drafts.find((candidate) => candidate._id.equals(team.draftId))
      : undefined;
    return !!draft && !canSeeTeamPicks(tournament, draft, team, sub);
  }

  async listTeams(
    leagueSlug: string,
    tournamentSlug: string,
    sub?: string,
  ): Promise<TeamListResponse> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const [teams, drafts, tierList] = await Promise.all([
      this.teamRepo.findAllByTournament(tournament.id),
      this.draftRepo.findAllByTournament(tournament.id),
      tournament.tierListId
        ? nullIfNotFound(this.tierListRepo.findForTournament(tournament))
        : null,
    ]);
    const poolById = new Map(
      drafts.map((draft) => [
        draft._id.toString(),
        { poolSlug: draft.slug, name: draft.name },
      ]),
    );

    const context = rosterContext(tournament);
    const coachProfileIds = await this.userService.profileIdsFor(
      teams.map((team) => team.primaryCoach.auth0Id),
    );

    return {
      teams: teams.map((team) => {
        const picksHidden = this.picksHiddenFor(tournament, drafts, team, sub);
        return {
          id: team._id.toString(),
          slug: team.slug,
          teamName: team.teamName,
          coachName: team.primaryCoach.name,
          coachProfileId: coachProfileIds.get(team.primaryCoach.auth0Id),
          logo: team.logo,
          pickCount: team.pickLog?.length ?? 0,
          status: team.status,
          picksHidden,
          pool: team.draftId
            ? (poolById.get(team.draftId.toString()) ?? null)
            : null,
          roster: (picksHidden ? [] : getLatestRoster(team, context)).map(
            (pokemon) => ({
              id: pokemon.id,
              name: getName(pokemon.id),
              cost: tierList?.getPokemonCost(pokemon.id, pokemon.addons),
              tier: tierList?.getPokemonTier(pokemon.id)?.name,
              ...(tierList && !tierList.hasPokemon(pokemon.id)
                ? { missingFromTierList: true as const }
                : {}),
            }),
          ),
        };
      }),
    };
  }

  async listTeamsByPool(
    leagueSlug: string,
    tournamentSlug: string,
    sub?: string,
  ): Promise<TeamsByPoolResponse> {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    const [teams, drafts] = await Promise.all([
      this.teamRepo.findAllByTournament(tournament.id),
      this.draftRepo.findAllByTournament(tournament.id),
    ]);

    const canSeeHidden = can(tournament, sub, "viewHidden");
    const stages = (
      await this.stageRepo.findAllByTournament(tournament.id)
    ).filter((stage) => stage.public !== false || canSeeHidden);
    const hasStages = stages.length > 0;

    const roster = rosterContext(tournament);

    const matchups = hasStages
      ? ((await this.matchupRepo.findByStages(
          stages.map((s) => s._id),
        )) as unknown as PopulatedStageMatchup[])
      : [];
    const pokemonStandings = await calculatePokemonStandings(matchups);
    const rounds = roster.rounds;
    const coachProfileIds = await this.userService.profileIdsFor(
      teams.map((team) => team.primaryCoach.auth0Id),
    );

    const composed = await Promise.all(
      teams
        .filter((team) => team.status === "approved")
        .map(async (team) => {
          const teamId = team._id.toString();
          const score = hasStages
            ? await calculateTeamScore(matchups, rounds, team, tournament)
            : undefined;
          const picksHidden = this.picksHiddenFor(
            tournament,
            drafts,
            team,
            sub,
          );

          return {
            poolId: team.draftId?.toString() ?? null,
            team: {
              id: teamId,
              slug: team.slug,
              name: team.teamName,
              coach: team.primaryCoach.name,
              coachProfileId: coachProfileIds.get(team.primaryCoach.auth0Id),
              logo: team.logo,
              timezone: team.primaryCoach.timezone,
              isCoach: isCoachedBy(team, sub, "chat"),
              picksHidden,
              pickCount: team.pickLog?.length ?? 0,
              draft: (picksHidden ? [] : getLatestRoster(team, roster)).map(
                (pokemon) => ({
                ...captainRosterRow(pokemon, tournament.tierList),
                record: pokemonStandings.find(
                  (p) => p.id === pokemon.id && p.teamId === teamId,
                )?.record,
              }),
              ),
              ...(score
                ? {
                    record: {
                      wins: score.wins,
                      draws: score.draws,
                      losses: score.losses,
                      points: score.points,
                      pokemonDiff: score.pokemonDiff,
                      gameDiff: score.gameDiff,
                    },
                    diffMode: score.diffMode,
                  }
                : {}),
            },
          };
        }),
    );

    const poolIds = new Set(drafts.map((draft) => draft._id.toString()));
    const groups: TeamsByPoolResponse["pools"] = drafts.map((draft) => ({
      poolSlug: draft.slug,
      name: draft.name,
      allowDuplicates: duplicatesAllowed(draft),
      teams: composed
        .filter((entry) => entry.poolId === draft._id.toString())
        .map((entry) => entry.team),
    }));

    const unassigned = composed
      .filter((entry) => !entry.poolId || !poolIds.has(entry.poolId))
      .map((entry) => entry.team);
    if (unassigned.length)
      groups.push({
        poolSlug: null,
        name: "Unassigned",
        allowDuplicates: false,
        teams: unassigned,
      });

    return { pools: groups };
  }

  async getRoles(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    return tournament.getRoles(sub);
  }

  private async findSignupForTournament(sub: string, tournamentId: string) {
    const coaches = (await this.coachRepo.findByAuth0Id(sub)).filter(
      isActiveCoach,
    );
    if (coaches.length === 0) return null;

    const teams = await this.teamRepo.findManyByIds(
      coaches.map((coach) => coach.teamId),
    );
    const team = teams.find(
      (candidate) => candidate.tournamentId.toString() === tournamentId,
    );
    if (!team) return null;

    const teamId = team._id.toString();
    const coach = coaches.find(
      (candidate) => candidate.teamId.toString() === teamId,
    );
    if (!coach) return null;

    return { coach, team };
  }

  private async undecidedSignup(
    tournament: HostedTournament,
    application: TournamentApplicationDocument,
  ) {
    const guildId = tournament.discordSettings?.guildId;
    const member = guildId
      ? await this.discordService.findMember(guildId, application.discordId)
      : null;

    return {
      name: application.name,
      gameName: application.gameName,
      discordName: application.discordName,
      timezone: application.timezone,
      teamName: application.preferredTeamName,
      status: application.status,
      logo: application.preferredLogo,
      signedUpAt: application.submittedAt,
      teamId: undefined,
      teamSlug: undefined,
      pool: null,
      inDiscordServer: Boolean(member),
    };
  }

  async getSignup(leagueSlug: string, tournamentSlug: string, sub: string) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );

    const signup = await this.findSignupForTournament(sub, tournament.id);
    if (!signup) {
      const undecided = await this.applicationRepo.findBlockingApplication(
        tournament.id,
        sub,
      );
      if (undecided) return this.undecidedSignup(tournament, undecided);

      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, {
        tournamentId: tournament.id,
      });
    }
    const { coach, team } = signup;

    let pool: { poolSlug: string; name: string } | null = null;
    if (team.draftId) {
      const d = await this.draftRepo.findById(team.draftId);
      if (d) pool = { poolSlug: d.slug, name: d.name };
    }

    const guildId = tournament.discordSettings?.guildId;
    const member = guildId
      ? await this.discordService.findMember(guildId, coach.discordId)
      : null;
    const inDiscordServer = Boolean(member);

    let status: string = team.status ?? "approved";
    let canRejoin = false;
    if (team.status === "dropped") {
      const application = await this.applicationRepo.findBlockingApplication(
        tournament.id,
        sub,
      );
      if (application && WITHDRAWABLE.includes(application.status))
        status = application.status;
      else if (application?.status === "approved")
        canRejoin = await this.canRejoin(tournament, team);
    }

    return {
      name: coach.name,
      gameName: coach.gameName,
      discordName: coach.discordName,
      timezone: coach.timezone,
      teamName: team.teamName,
      status,
      canRejoin,
      isPrimaryCoach: !!team.primaryCoach?._id.equals(coach._id),
      logo: team.logo,
      signedUpAt: coach.signedUpAt,
      teamId: team._id.toString(),
      teamSlug: team.slug,
      pool,
      inDiscordServer,
    };
  }

  async createSignup(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: SignUpDto,
    invite?: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );

    if (!dto.confirm) {
      throw new PDZError(ErrorCodes.VALIDATION.MISSING_FIELD, {
        field: "confirm",
      });
    }

    const mode = this.assertSignUpsOpen(tournament, invite);
    const intent = mode === "sub" ? "sub" : (dto.intent ?? "team");

    const blocking = await this.applicationRepo.findBlockingApplication(
      tournament.id,
      sub,
    );
    if (blocking)
      throw new PDZError(ErrorCodes.TOURNAMENT.ALREADY_SIGNED_UP, {
        tournamentId: tournament.id,
      });

    const existing = await this.findSignupForTournament(sub, tournament.id);
    if (existing)
      throw new PDZError(ErrorCodes.TOURNAMENT.ALREADY_SIGNED_UP, {
        tournamentId: tournament.id,
      });

    const { discordName, discordId } =
      await this.userService.claimSignUpDiscord(sub, tournament.requireDiscord);
    const name =
      dto.name ?? (await this.userService.displayNameOf(sub)) ?? "Coach";

    const identity = dto.identity
      ? await this.identityFor(dto.identity, sub)
      : null;
    const teamName = identity?.name ?? dto.teamName?.trim();
    if (!teamName)
      throw new PDZError(ErrorCodes.VALIDATION.MISSING_FIELD, {
        field: "teamName",
      });
    const logo = identity ? identity.logo : dto.logo;

    if (dto.logo && !identity)
      await this.uploads.claimUpload(dto.logo, {
        uploadedBy: sub,
        folder: UploadFolder.TEAM_LOGOS,
        relatedEntityId: tournament.id,
      });

    const answers = validateAnswers(
      tournament.signUpQuestions,
      dto.answers ?? [],
    );

    const preferredIdentityId = await this.identities.record(
      sub,
      teamName,
      logo,
    );

    const application = await this.applicationRepo.create({
      tournamentId: tournament.id,
      auth0Id: sub,
      name,
      gameName: dto.gameName,
      discordName,
      discordId,
      timezone: dto.timezone,
      experience: answerText(answers, EXPERIENCE_QUESTION_ID),
      droppedBefore: answerBool(answers, DROPPED_BEFORE_QUESTION_ID),
      droppedWhy: answerText(answers, DROPPED_WHY_QUESTION_ID),
      confirmed: dto.confirm,
      preferredTeamName: teamName,
      preferredLogo: logo,
      preferredIdentityId,
      intent,
      status: "pending",
      answers,
    });

    this.events.emit(TOURNAMENT_EVENTS.applicationSubmitted, {
      tournament,
      signUp: { ...dto, intent, name, discordName, discordId, teamName, logo },
      answers,
    } satisfies ApplicationSubmittedEvent);

    return {
      message: "Sign up successful.",
      applicationId: application._id.toString(),
      tournamentId: tournament.id,
      status: application.status,
    };
  }

  async withdrawSignup(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertPhase(tournament, "withdraw-application");

    const application = await this.applicationRepo.findBlockingApplication(
      tournament.id,
      sub,
    );
    if (!application)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, {
        tournamentId: tournament.id,
      });
    const rejoining = await this.rejoiningTeam(application);
    if (
      (application.resultingTeamId && !rejoining) ||
      !WITHDRAWABLE.includes(application.status)
    )
      throw new PDZError(ErrorCodes.TOURNAMENT.APPLICATION_NOT_WITHDRAWABLE, {
        status: application.status,
      });

    await this.transactions.run(async () => {
      if (rejoining)
        await this.applicationRepo.decide(application._id, {
          status: "approved",
        });
      else await this.applicationRepo.delete(application._id);
      await this.logWriter.record(tournament, sub, {
        type: "signup.withdrawn",
        summary: `${application.name} withdrew their sign-up`,
        target: { kind: "applicant", name: application.name },
      });
    });

    return { message: "Sign-up withdrawn." };
  }

  async leaveTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    reason: string,
  ) {
    const note = reason?.trim();
    if (!note) throw new PDZError(ErrorCodes.TOURNAMENT.LEAVE_REASON_REQUIRED);
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertPhase(tournament, "leave-tournament");

    const signup = await this.findSignupForTournament(sub, tournament.id);
    if (!signup)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, {
        tournamentId: tournament.id,
      });
    const { coach, team } = signup;
    if (team.status === "dropped")
      throw new PDZError(ErrorCodes.TOURNAMENT.TEAM_ALREADY_LEFT);
    if (!team.primaryCoach?._id.equals(coach._id))
      throw new PDZError(ErrorCodes.TOURNAMENT.PRIMARY_COACH_ONLY);

    await this.transactions.run(async () => {
      await this.teamRepo.update(team._id, { status: "dropped" });
      await this.drops.record({
        tournamentId: tournament.id,
        leagueId: tournament.leagueId,
        teamId: team._id,
        coach: sub,
        teamName: team.teamName,
        source: "coach",
        droppedBy: sub,
        phase: tournament.phase,
        reason: note,
      });
      await this.logWriter.record(tournament, sub, {
        type: "team.left",
        summary: `${team.teamName} (${coach.name}) left the tournament`,
        target: { kind: "team", id: team.slug, name: team.teamName },
      });
    });

    this.announceDrops(tournament, [team.draftId]);
    return { message: "You left the tournament." };
  }

  async requestRejoin(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const signup = await this.findSignupForTournament(sub, tournament.id);
    const application = await this.applicationRepo.findBlockingApplication(
      tournament.id,
      sub,
    );
    if (
      !signup ||
      !application ||
      application.status !== "approved" ||
      !(await this.canRejoin(tournament, signup.team))
    )
      throw new PDZError(ErrorCodes.TOURNAMENT.REJOIN_NOT_ALLOWED);

    await this.transactions.run(async () => {
      await this.applicationRepo.decide(application._id, {
        status: "pending",
      });
      await this.logWriter.record(tournament, sub, {
        type: "signup.rejoin-requested",
        summary: `${application.name} asked to rejoin with ${signup.team.teamName}`,
        target: { kind: "applicant", name: application.name },
      });
    });

    return { message: "Rejoin requested.", status: "pending" };
  }

  private async canRejoin(
    tournament: HostedTournament,
    team: { _id: Types.ObjectId; status?: string },
  ): Promise<boolean> {
    if (team.status !== "dropped") return false;
    if (tournament.phase !== "signups") return false;
    if (tournament.signUpMode() !== "team") return false;
    const drop = await this.drops.latestOpen(team._id);
    return drop?.source === "coach";
  }

  private async rejoiningTeam(application: TournamentApplicationDocument) {
    if (!application.resultingTeamId) return null;
    if (!WITHDRAWABLE.includes(application.status)) return null;
    const team = await this.teamRepo.findByIdOrNull(
      application.resultingTeamId,
    );
    return team?.status === "dropped" ? team : null;
  }

  private announceDrops(
    tournament: HostedTournament,
    poolIds: (Types.ObjectId | null | undefined)[],
  ) {
    const ids = poolIds.filter((id): id is Types.ObjectId => !!id);
    if (!ids.length) return;
    this.events.emit(TOURNAMENT_EVENTS.teamsDropped, {
      leagueSlug: tournament.leagueSlug,
      tournamentSlug: tournament.slug,
      poolIds: ids.map(String),
    } satisfies TeamsDroppedEvent);
  }

  async decideApplication(
    leagueSlug: string,
    tournamentSlug: string,
    applicationId: string,
    sub: string,
    dto: DecideApplicationDto,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");

    const application = await this.applicationRepo.findInTournament(
      tournament.id,
      applicationId,
    );

    const rejoining = await this.rejoiningTeam(application);
    if (dto.status !== "approved" && application.resultingTeamId && !rejoining)
      throw new PDZError(ErrorCodes.TOURNAMENT.APPLICATION_HAS_TEAM, {
        applicationId,
      });

    if (dto.status !== "approved") {
      const status = dto.status;
      return this.transactions.run(async () => {
        const decided = await this.applicationRepo.decide(applicationId, {
          status,
          decidedBy: sub,
        });
        if (application.status !== status)
          await this.logWriter.record(
            tournament,
            sub,
            SIGN_UP_DECISIONS[status](application.name),
          );
        return decided;
      });
    }

    if (rejoining) {
      return this.transactions.run(async () => {
        await this.reserveRosterRoom(tournament);
        await this.teamRepo.update(rejoining._id, { status: "approved" });
        await this.drops.markRestored(rejoining._id, sub);
        return this.approveWithoutSeat(
          tournament,
          application,
          sub,
          `Approved ${application.name}'s return with ${rejoining.teamName}`,
        );
      });
    }

    if (application.resultingTeamId) {
      return this.transactions.run(() =>
        this.approveWithoutSeat(
          tournament,
          application,
          sub,
          `Approved ${application.name}'s sign-up`,
        ),
      );
    }

    assertPhase(tournament, "seat-team");
    const pool = await this.seatingPool(tournament, dto.poolSlug);

    const outcome = await this.transactions.run(async () => {
      const fresh = await this.applicationRepo.findInTournament(
        tournament.id,
        applicationId,
      );
      if (fresh.resultingTeamId)
        return {
          seated: false as const,
          decided: await this.approveWithoutSeat(
            tournament,
            fresh,
            sub,
            `Approved ${fresh.name}'s sign-up`,
          ),
        };
      await this.reserveRosterRoom(tournament);
      return {
        seated: true as const,
        decided: await this.seatTeam(
          tournament,
          fresh,
          sub,
          pool,
          dto.teamName,
        ),
      };
    });

    if (outcome.seated) this.announceCoachSeated(tournament, application);

    return outcome.decided;
  }

  async seatAtRandom(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: SeatAtRandomDto,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");
    assertPhase(tournament, "seat-team");

    const applicationIds = [...new Set(dto.applicationIds)];
    const applications = await Promise.all(
      applicationIds.map((id) =>
        this.applicationRepo.findInTournament(tournament.id, id),
      ),
    );
    const seated = applications.filter(
      (application) => application.resultingTeamId,
    );
    if (seated.length)
      throw new PDZError(ErrorCodes.TOURNAMENT.APPLICATION_HAS_TEAM, {
        applicationIds: seated.map((application) => application._id.toString()),
      });

    const pools = await Promise.all(
      [...new Set(dto.poolSlugs)].map(
        async (poolSlug) =>
          (await this.seatingPool(tournament, poolSlug)) as DraftDocument,
      ),
    );
    const teams = await this.teamRepo.findAllByTournament(tournament.id);
    const placements = spreadAcrossPools(
      shuffled(applications),
      shuffled(pools).map((pool) => ({
        pool,
        size: teams.filter(
          (team) =>
            team.status === "approved" &&
            team.draftId?.toString() === pool._id.toString(),
        ).length,
      })),
    );

    await this.transactions.run(async () => {
      const fresh = await Promise.all(
        placements.map(({ item }) =>
          this.applicationRepo.findInTournament(
            tournament.id,
            item._id.toString(),
          ),
        ),
      );
      const alreadySeated = fresh.filter(
        (application) => application.resultingTeamId,
      );
      if (alreadySeated.length)
        throw new PDZError(ErrorCodes.TOURNAMENT.APPLICATION_HAS_TEAM, {
          applicationIds: alreadySeated.map((application) =>
            application._id.toString(),
          ),
        });
      await this.reserveRosterRoom(tournament, placements.length);
      for (const [index, { pool }] of placements.entries())
        await this.seatTeam(tournament, fresh[index], sub, pool, undefined, true);
    });

    for (const { item } of placements)
      this.announceCoachSeated(tournament, item);

    return {
      seated: placements.map(({ item, pool }) => ({
        applicationId: item._id.toString(),
        poolSlug: pool.slug,
      })),
    };
  }

  private async approveWithoutSeat(
    tournament: HostedTournament,
    application: TournamentApplicationDocument,
    sub: string,
    summary: string,
  ) {
    const decided = await this.applicationRepo.decide(
      application._id.toString(),
      { status: "approved", decidedBy: sub },
    );
    if (application.status !== "approved")
      await this.logWriter.record(tournament, sub, {
        type: "signup.approved",
        summary,
      });
    return decided;
  }

  private async seatInDrawnOrders(
    tournament: HostedTournament,
    sub: string,
    poolIds: Types.ObjectId[],
  ) {
    const unique = [...new Set(poolIds.map(String))];
    const placed = await this.draftRepo.seatLateTeams(unique);
    for (const { pool, team, position } of placed)
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: `Drew pick ${position + 1} of ${pool.name} for ${team.teamName} at random`,
        target: { kind: "pool", id: pool.slug, name: pool.name },
      });
  }

  private async seatTeam(
    tournament: HostedTournament,
    application: TournamentApplicationDocument,
    sub: string,
    pool: DraftDocument | null,
    teamName?: string,
    random = false,
  ) {
    const coachId = new Types.ObjectId();
    const teamId = new Types.ObjectId();
    const preferredName = application.preferredTeamName?.trim();
    const seatedName =
      teamName?.trim() || preferredName || `${application.name}'s Team`;

    const team = await this.teamRepo.create({
      _id: teamId,
      tournamentId: tournament.id,
      draftId: pool?._id,
      coach: coachId,
      teamName: seatedName,
      logo: application.preferredLogo,
      ...(seatedName === preferredName && application.preferredIdentityId
        ? { identityId: application.preferredIdentityId }
        : {}),
      status: "approved",
    });
    const shownName =
      (await this.letterTeamNames(tournament.id, team._id)) ?? team.teamName;
    const placement = pool
      ? ` in ${pool.name}${random ? " at random" : ""}`
      : "";
    await this.logWriter.record(tournament, sub, {
      type: "signup.approved",
      summary: `Approved ${application.name}'s sign-up as ${shownName}${placement}`,
      target: { kind: "team", id: team.slug, name: shownName },
    });
    if (pool) await this.seatInDrawnOrders(tournament, sub, [pool._id]);

    const coach = await this.coachRepo.create({
      _id: coachId,
      auth0Id: application.auth0Id,
      name: application.name,
      gameName: application.gameName,
      discordName: application.discordName,
      discordId: application.discordId,
      timezone: application.timezone,
      teamId,
      experience: application.experience,
      droppedBefore: application.droppedBefore,
      droppedWhy: application.droppedWhy,
      confirmed: application.confirmed,
    });

    return this.applicationRepo.decide(application._id.toString(), {
      status: "approved",
      decidedBy: sub,
      resultingTeamId: team._id,
      resultingCoachId: coach._id,
    });
  }

  async replaceCoach(
    leagueSlug: string,
    tournamentSlug: string,
    teamSlug: string,
    sub: string,
    dto: ReplaceCoachDto,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");

    const team = await this.teamRepo.findBySlug(tournament.id, teamSlug);

    const application = await this.applicationRepo.findInTournament(
      tournament.id,
      dto.applicationId,
    );
    if (application.resultingCoachId)
      throw new PDZError(ErrorCodes.TOURNAMENT.ALREADY_SIGNED_UP, {
        tournamentId: tournament.id,
      });

    const roster = await this.coachRepo.findAllByTeam(team._id);
    const active = roster.filter(isActiveCoach);
    const outgoing = dto.outgoingCoachId
      ? active.find(
          (candidate) => candidate._id.toString() === dto.outgoingCoachId,
        )
      : (active.find(
          (candidate) =>
            candidate._id.toString() === team.primaryCoach?._id.toString(),
        ) ?? active[0]);

    const previousName = team.teamName;
    const nextName = dto.teamName?.trim() || application.preferredTeamName;
    const renamed = this.isRename(team, nextName);

    const { incoming, updated, teamName } = await this.transactions.run(async () => {
      if (outgoing) {
        await this.coachRepo.update(outgoing._id, { leftAt: new Date() });
      }

      const incoming = await this.coachRepo.create({
        auth0Id: application.auth0Id,
        name: application.name,
        gameName: application.gameName,
        discordName: application.discordName,
        discordId: application.discordId,
        timezone: application.timezone,
        teamId: team._id,
        experience: application.experience,
        droppedBefore: application.droppedBefore,
        droppedWhy: application.droppedWhy,
        confirmed: application.confirmed,
      });

      const updated = await this.teamRepo.replaceCoach(team._id, {
        primaryCoach: incoming._id,
        logo: application.preferredLogo ?? team.logo,
        ...(renamed
          ? {
              teamName: nextName,
              identityId:
                nextName === application.preferredTeamName
                  ? (application.preferredIdentityId ?? null)
                  : null,
              nameChange: {
                from: previousName,
                to: nextName,
                roundId: tournament.rounds[tournament.currentRoundIndex]?._id,
                reason: dto.reason?.trim() || "Coach replacement",
                changedBy: sub,
              },
            }
          : {}),
      });
      const teamName = renamed
        ? ((await this.letterTeamNames(tournament.id, team._id)) ??
          updated.teamName)
        : updated.teamName;

      await this.applicationRepo.decide(application._id, {
        status: "approved",
        decidedBy: sub,
        resultingTeamId: team._id,
        resultingCoachId: incoming._id,
      });

      await this.logWriter.record(tournament, sub, {
        type: "team.coach-replaced",
        summary: outgoing
          ? `Replaced ${outgoing.name} with ${application.name} on ${teamName}`
          : `Added ${application.name} as the coach of ${teamName}`,
        target: { kind: "team", id: updated.slug, name: teamName },
        ...(renamed && {
          before: { teamName: previousName },
          after: { teamName },
        }),
        reason: dto.reason?.trim() || undefined,
      });

      return { incoming, updated, teamName };
    });

    this.announceCoachSeated(tournament, application);

    return {
      teamId: updated._id.toString(),
      teamSlug: updated.slug,
      teamName,
      outgoingCoachId: outgoing?._id.toString() ?? null,
      incomingCoachId: incoming._id.toString(),
      renamedFrom: renamed ? previousName : null,
    };
  }

  private assertSignUpsOpen(
    tournament: HostedTournament,
    invite: string | undefined,
  ): "team" | "sub" {
    const invited =
      !!tournament.signUpToken && invite === tournament.signUpToken;

    if (tournament.signUpAccess === "invite" && !invited)
      throw new PDZError(ErrorCodes.TOURNAMENT.INVITE_REQUIRED, {
        tournamentId: tournament.id,
      });

    const mode = tournament.signUpMode(Date.now(), invited);
    if (mode === "closed")
      throw new PDZError(ErrorCodes.TOURNAMENT.SIGNUP_CLOSED, {
        tournamentId: tournament.id,
      });
    return mode;
  }

  async rotateSignUpToken(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    const signUpToken = generateSlug(22);
    await this.tournamentRepo.updateSettings(tournament.id, {
      signUpToken,
      signUpTokenRotatedAt: new Date(),
    });

    return { signUpToken, signUpTokenRotatedAt: new Date() };
  }

  async grantAccess(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    token: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    if (tournament.visibility === "private") {
      if (!tournament.signUpToken || token !== tournament.signUpToken)
        throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_INVITE);
      await this.tournamentRepo.addViewer(tournament.id, sub);
    }
    return { leagueSlug, tournamentSlug };
  }

  private async seatingPool(
    tournament: HostedTournament,
    poolSlug: string | undefined,
  ): Promise<DraftDocument | null> {
    if (!poolSlug) return null;
    const pools = await this.draftRepo.findAllByTournament(tournament.id);
    const pool = pools.find((entry) => entry.slug === poolSlug);
    if (!pool)
      throw new PDZError(ErrorCodes.TOURNAMENT.POOL_NOT_FOUND, {
        poolSlug,
        tournamentSlug: tournament.slug,
      });
    if (pool.sequentialTurns && !isPreDraftStatus(pool.status))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: `${pool.name} is already drafting in turns. Waitlist the coach, or add them to another pool.`,
      });
    return pool;
  }

  private async reserveRosterRoom(
    tournament: HostedTournament,
    incoming = 1,
  ) {
    if (tournament.maxTeams === undefined) return;
    await this.tournamentRepo.bumpRosterVersion(tournament.id);
    const approved = await this.teamRepo.countApprovedByTournament(
      tournament.id,
    );
    if (approved + incoming > tournament.maxTeams)
      throw new PDZError(ErrorCodes.TOURNAMENT.FULL, {
        tournamentId: tournament.id,
        maxTeams: tournament.maxTeams,
      });
  }

  async getCoaches(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const teams = await this.teamRepo.findAllByTournament(tournament.id);

    if (!can(tournament, sub, "manageParticipants")) {
      const approved = teams.filter((team) => team.status === "approved");
      const coachProfileIds = await this.userService.profileIdsFor(
        approved.map((team) => team.primaryCoach?.auth0Id),
      );
      return approved.map((team) => ({
        id: team.primaryCoach?._id.toString(),
        teamId: team._id.toString(),
        teamSlug: team.slug,
        teamName: team.teamName,
        coachName: team.primaryCoach.name,
        coachProfileId: coachProfileIds.get(team.primaryCoach.auth0Id),
        logo: team.logo,
        status: team.status,
      }));
    }

    const drafts = await this.draftRepo.findAllByTournament(tournament.id);
    const poolSlugsById = new Map(drafts.map((d) => [d._id.toString(), d.slug]));

    const tierList = await this.tierListRepo.findForTournament(tournament);
    const populatedTournament = Object.assign(tournament, {
      tierList,
    }) as PopulatedTournament;

    const applications = await this.applicationRepo.findAllByTournament(
      tournament.id,
    );
    const teamById = new Map(teams.map((team) => [team._id.toString(), team]));
    const dropsByTeam = await this.drops.openDrops(
      teams.filter((team) => team.status === "dropped").map((team) => team._id),
    );
    const [applicantProfileIds, backgrounds] = await Promise.all([
      this.userService.profileIdsFor(
        applications.map((application) => application.auth0Id),
      ),
      this.history.backgrounds(
        applications.map((application) => application.auth0Id),
        { tournamentId: tournament.id, leagueId: tournament.leagueId },
        sub,
      ),
    ]);
    const questionLabels = new Map(
      tournament.signUpQuestions.map((question) => [
        question.id,
        question.label,
      ]),
    );

    const signups = await Promise.all(
      applications.map(async (application) => {
        const { team, coach, discordId } = applicantSeat(application, teamById);
        const discordName = coach?.discordName ?? application.discordName;
        const poolSlug = team?.draftId
          ? poolSlugsById.get(team.draftId.toString())
          : undefined;
        const hasValidTeam = team
          ? await isTeamRosterValid(populatedTournament, team)
          : false;
        const logoKey = team?.logo ?? application.preferredLogo;
        return {
          id: application.resultingCoachId?.toString(),
          applicationId: application._id.toString(),
          teamId: team?._id.toString(),
          teamSlug: team?.slug,
          name: coach?.name ?? application.name,
          profileId: applicantProfileIds.get(application.auth0Id),
          background: backgrounds.get(application.auth0Id) ?? null,
          gameName: coach?.gameName ?? application.gameName,
          discordName,
          discordConnected: Boolean(discordId),
          timezone: coach?.timezone ?? application.timezone,
          experience: application.experience,
          dropped: application.droppedBefore
            ? application.droppedWhy
            : undefined,
          answers: application.answers.map((answer) => ({
            questionId: answer.questionId,
            label: questionLabels.get(answer.questionId) ?? answer.questionId,
            values: [...answer.values],
          })),
          status:
            team?.status === "dropped" &&
            !WITHDRAWABLE.includes(application.status)
              ? "dropped"
              : application.status,
          drop: team ? dropsByTeam.get(team._id.toString()) : undefined,
          departed: Boolean(coach?.leftAt),
          intent: application.intent,
          teamName: team?.teamName ?? application.preferredTeamName,
          signedUpAt: application.submittedAt,
          logo:
            logoKey && this.s3Service.isEnabled()
              ? this.s3Service.getPublicUrl(logoKey)
              : undefined,
          poolSlug,
          hasValidTeam,
        };
      }),
    );

    return {
      signups,
      pools: drafts.map((d) => ({
        poolSlug: d.slug,
        name: d.name,
      })),
    };
  }

  async getCoachesDiscord(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");

    const { guildId, coachRoleId } = tournament.discordSettings ?? {};
    if (!guildId) return { members: null };

    const [teams, applications] = await Promise.all([
      this.teamRepo.findAllByTournament(tournament.id),
      this.applicationRepo.findAllByTournament(tournament.id),
    ]);
    const teamById = new Map(teams.map((team) => [team._id.toString(), team]));
    const applicants = applications.map((application) => ({
      applicationId: application._id.toString(),
      discordId: applicantSeat(application, teamById).discordId,
    }));
    const found = await this.discordService.findMembers(
      guildId,
      applicants.map(({ discordId }) => discordId),
    );
    if (!found) return { members: null };

    return {
      members: applicants.flatMap(({ applicationId, discordId }) => {
        const member = discordId ? found.get(discordId) : undefined;
        return member
          ? [
              {
                applicationId,
                hasRole: !!coachRoleId && member.roleIds.includes(coachRoleId),
              },
            ]
          : [];
      }),
    };
  }

  async assignTeams(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    assignments: TeamAssignmentDto[],
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");

    const drafts = await this.draftRepo.findAllByTournament(tournament.id);
    const poolsBySlug = new Map(drafts.map((d) => [d.slug, d]));
    const poolsById = new Map(drafts.map((d) => [d._id.toString(), d]));
    const draftingInTurns = (draftId: Types.ObjectId | null | undefined) => {
      const pool = draftId ? poolsById.get(draftId.toString()) : undefined;
      return pool?.sequentialTurns && !isPreDraftStatus(pool.status)
        ? pool
        : undefined;
    };
    const teams = await this.teamRepo.findAllByTournament(tournament.id);
    const teamsBySlug = new Map(teams.map((team) => [team.slug, team]));

    const planned: {
      team: PopulatedTeam;
      draftId: Types.ObjectId | null;
      status?: TeamAssignmentDto["status"];
      reason?: string;
    }[] = [];
    const missingReasons: string[] = [];
    const unresolvedTeamSlugs: string[] = [];

    for (const assignment of assignments) {
      const team = teamsBySlug.get(assignment.teamSlug);
      if (!team) {
        unresolvedTeamSlugs.push(assignment.teamSlug);
        continue;
      }

      const targetPool = assignment.poolSlug
        ? poolsBySlug.get(assignment.poolSlug)
        : null;
      if (assignment.poolSlug && !targetPool)
        throw new PDZError(ErrorCodes.TOURNAMENT.POOL_NOT_FOUND, {
          poolSlug: assignment.poolSlug,
          tournamentSlug: tournament.slug,
        });

      const draftId = targetPool?._id ?? null;
      if ((team.draftId?.toString() ?? null) !== (draftId?.toString() ?? null)) {
        const locked =
          draftingInTurns(team.draftId) ?? draftingInTurns(draftId);
        if (locked)
          throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
            reason: `${locked.name} is already drafting in turns, so ${team.teamName} cannot move in or out of it. Drop the team instead.`,
          });
      }

      const reason = assignment.reason?.trim() || undefined;
      if (
        assignment.status === "dropped" &&
        team.status !== "dropped" &&
        !reason
      )
        missingReasons.push(team.slug);

      planned.push({
        team,
        draftId,
        status: assignment.status,
        reason,
      });
    }

    if (unresolvedTeamSlugs.length)
      throw new PDZError(ErrorCodes.TOURNAMENT.ASSIGNMENT_TEAMS_NOT_FOUND, {
        teamSlugs: unresolvedTeamSlugs,
      });
    if (missingReasons.length)
      throw new PDZError(ErrorCodes.TOURNAMENT.DROP_REASON_REQUIRED, {
        teamSlugs: missingReasons,
      });

    const reinstated = planned.filter(
      ({ team, status }) => status === "approved" && team.status !== "approved",
    ).length;
    const placement = (
      draftId: Types.ObjectId | null | undefined,
      status: string | undefined,
    ) => {
      const pool = draftId ? poolsById.get(draftId.toString())?.name : undefined;
      return status === "dropped"
        ? `${pool ?? "No pool"} · Dropped`
        : (pool ?? "No pool");
    };
    const changes = planned.flatMap(({ team, draftId, status }) => {
      const before = placement(team.draftId, team.status);
      const after = placement(draftId, status ?? team.status);
      return before === after
        ? []
        : [{ field: team.slug, label: team.teamName, before, after }];
    });
    await this.transactions.run(async () => {
      if (reinstated) await this.reserveRosterRoom(tournament, reinstated);

      for (const { team, draftId, status, reason } of planned) {
        await this.teamRepo.update(team._id, { draftId, status });
        const coach = team.primaryCoach?.auth0Id;
        if (status === "dropped" && team.status !== "dropped" && coach)
          await this.drops.record({
            tournamentId: tournament.id,
            leagueId: tournament.leagueId,
            teamId: team._id,
            coach,
            teamName: team.teamName,
            source: "organizer",
            droppedBy: sub,
            phase: tournament.phase,
            reason,
          });
        if (status === "approved" && team.status === "dropped") {
          await this.drops.markRestored(team._id, sub);
          await this.applicationRepo.approvePendingForTeam(team._id, sub);
        }
      }
      await this.seatInDrawnOrders(
        tournament,
        sub,
        planned.flatMap(({ team, draftId }) =>
          [team.draftId, draftId].filter((id): id is Types.ObjectId => !!id),
        ),
      );
      if (changes.length)
        await this.logWriter.record(tournament, sub, {
          type: "teams.assigned",
          summary:
            changes.length === 1
              ? describeAssignment(changes[0])
              : `Changed the pool or status of ${changes.length} teams`,
          details: { changes },
        });
    });

    this.announceDrops(
      tournament,
      planned
        .filter(
          ({ team, status }) => status === "dropped" && team.status !== "dropped",
        )
        .map(({ team }) => team.draftId),
    );
    return { message: "Update successful." };
  }

  async getCoach(leagueSlug: string, tournamentSlug: string, coachId: string) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    if (!Types.ObjectId.isValid(coachId))
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, { coachId });

    const coach = await this.coachRepo.findByIdOrNull(coachId);
    if (!coach)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, { coachId });

    const team = await this.teamRepo.findByIdOrNull(coach.teamId);
    if (!team || team.tournamentId.toString() !== tournament.id)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, { coachId });

    const coachProfileIds = await this.userService.profileIdsFor([coach.auth0Id]);
    return {
      id: coach._id.toString(),
      teamName: team.teamName,
      coachName: coach.name,
      coachProfileId: coachProfileIds.get(coach.auth0Id),
      logo: team.logo,
      status: team.status,
    };
  }

  async updateCoachDetails(
    leagueSlug: string,
    tournamentSlug: string,
    coachId: string,
    sub: string,
    dto: UpdateCoachDetailsDto,
  ) {
    const { coach } = await this.loadCoachForEdit(
      leagueSlug,
      tournamentSlug,
      coachId,
      sub,
    );

    const changes: Record<string, unknown> = Object.fromEntries(
      Object.entries(dto).filter(([, value]) => value !== undefined),
    );
    if (changes["name"] === "") {
      const displayName = await this.userService.displayNameOf(coach.auth0Id);
      if (displayName) changes["name"] = displayName;
      else delete changes["name"];
    }
    const saved = Object.keys(changes).length
      ? await this.coachRepo.update(coach._id, changes)
      : coach;

    return { message: "Details updated.", name: saved.name };
  }

  private async loadCoachForEdit(
    leagueSlug: string,
    tournamentSlug: string,
    coachId: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    if (!Types.ObjectId.isValid(coachId))
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, { coachId });

    const coach = await this.coachRepo.findByIdOrNull(coachId);
    if (!coach)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, { coachId });

    const team = await this.teamRepo.findByIdOrNull(coach.teamId);
    if (!team || team.tournamentId.toString() !== tournament.id)
      throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, { coachId });

    const isActiveSelf = isOwnedBy(coach, sub) && isActiveCoach(coach);
    if (!can(tournament, sub, "manageParticipants") && !isActiveSelf)
      throw new PDZError(ErrorCodes.AUTH.FORBIDDEN);

    return { tournament, coach, team };
  }

  async updateTeam(
    leagueSlug: string,
    tournamentSlug: string,
    teamSlug: string,
    sub: string,
    dto: UpdateTeamDto,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const team = await this.teamRepo.findBySlug(tournament.id, teamSlug);
    const organizer = can(tournament, sub, "manageParticipants");
    const coaching = !!actingCoach(team, sub, "manageRoster");
    if (!organizer && !coaching) throw new PDZError(ErrorCodes.AUTH.FORBIDDEN);
    if (tournament.completed)
      throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED, {
        tournamentSlug,
      });
    const ownsIdentity =
      coaching &&
      !team.nameLockedBy &&
      (await this.mayChangeIdentity(team.identityId, sub));
    if (!organizer && !ownsIdentity)
      throw new PDZError(ErrorCodes.AUTH.FORBIDDEN, {
        reason: team.nameLockedBy
          ? "An organizer set this team's name and logo."
          : "Only the coach whose team name and logo this is can change them.",
      });

    const identity = dto.identity
      ? await this.identityFor(dto.identity, sub)
      : null;
    const nextName = identity?.name ?? dto.teamName;
    const nextLogo = identity ? identity.logo : dto.logo;
    const renamed = nextName !== undefined && this.isRename(team, nextName);
    const relogo = nextLogo !== undefined && nextLogo !== team.logo;
    if (!renamed && !relogo) return this.teamNaming(team);

    if (relogo && !identity)
      await this.uploads.claimUpload(nextLogo!, {
        uploadedBy: sub,
        folder: UploadFolder.TEAM_LOGOS,
        relatedEntityId: team._id.toString(),
      });

    const identityId = ownsIdentity
      ? await this.identities.record(
          sub,
          renamed ? nextName! : (team.baseName ?? team.teamName),
          relogo ? nextLogo : team.logo || undefined,
        )
      : null;

    const updated = await this.transactions.run(async () => {
      await this.teamRepo.update(team._id, {
        identityId,
        ...(ownsIdentity ? {} : { nameLockedBy: sub }),
        ...(renamed
          ? {
              teamName: nextName,
              nameChange: {
                from: team.teamName,
                to: nextName!,
                roundId: tournament.rounds[tournament.currentRoundIndex]?._id,
                reason: "Renamed",
                changedBy: sub,
              },
            }
          : {}),
        ...(relogo ? { logo: nextLogo } : {}),
      });
      if (renamed) await this.letterTeamNames(tournament.id, team._id);
      return this.teamRepo.findById(team._id);
    });

    return this.teamNaming(updated);
  }

  async unlockTeamName(
    leagueSlug: string,
    tournamentSlug: string,
    teamSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageParticipants");
    if (tournament.completed)
      throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED, { tournamentSlug });
    const team = await this.teamRepo.findBySlug(tournament.id, teamSlug);
    if (!team.nameLockedBy) return this.teamNaming(team);
    return this.teamNaming(
      await this.teamRepo.update(team._id, { nameLockedBy: null }),
    );
  }

  private teamNaming(team: PopulatedTeam) {
    return {
      nameLocked: !!team.nameLockedBy,
      teamName: team.teamName,
      baseName: team.baseName ?? team.teamName,
      logo: team.logo ?? null,
    };
  }

  private async identityFor(
    ref: TeamIdentityRefDto,
    sub: string,
  ): Promise<{ name: string; logo: string | undefined }> {
    if (ref.saved) {
      const saved = await this.identities.findOwned(ref.saved, sub);
      if (!saved)
        throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
          reason: "You can only reuse a team from your own list.",
          identity: ref,
        });
      return { name: saved.name, logo: saved.logo };
    }
    const identity = resolveIdentity(ref.pack ?? "", ref.id ?? "");
    if (!identity)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "That team identity does not exist.",
        identity: ref,
      });
    return identity;
  }

  private isRename(team: PopulatedTeam, nextName: string) {
    return nextName !== (team.baseName ?? team.teamName) && nextName !== team.teamName;
  }

  private async letterTeamNames(
    tournamentId: string,
    teamId: Types.ObjectId,
  ): Promise<string | undefined> {
    const assignments = letterCollisions(
      await this.teamRepo.findNamesByTournament(tournamentId),
      teamId.toString(),
    );
    await this.teamRepo.setNameVariants(assignments);
    return assignments.find((assignment) => assignment.id === teamId.toString())
      ?.teamName;
  }

  private async mayChangeIdentity(
    identityId: Types.ObjectId | undefined,
    sub: string,
  ): Promise<boolean> {
    if (!identityId) return true;
    const owner = await this.identities.ownerOf(identityId);
    return owner === null || owner === sub;
  }

  private async activeLinkedTeams(identityId: string) {
    const teams = await this.teamRepo.findLinkedToIdentity(identityId);
    const tournaments = new Map<string, HostedTournament>();
    for (const team of teams) {
      const key = team.tournamentId.toString();
      if (!tournaments.has(key))
        tournaments.set(key, await this.tournamentRepo.findById(key));
    }
    return teams.flatMap((team) => {
      const tournament = tournaments.get(team.tournamentId.toString())!;
      return tournament.completed ? [] : [{ ...team, tournament }];
    });
  }

  async renameIdentity(sub: string, identityId: string, name: string) {
    const renamed = await this.identities.rename(identityId, sub, name);
    const teams = (await this.activeLinkedTeams(identityId)).filter(
      (team) => team.baseName !== renamed.name,
    );
    await this.transactions.run(async () => {
      for (const team of teams) {
        await this.teamRepo.update(team.id, {
          teamName: renamed.name,
          nameChange: {
            from: team.teamName,
            to: renamed.name,
            roundId:
              team.tournament.rounds[team.tournament.currentRoundIndex]?._id,
            reason: "Renamed",
            changedBy: sub,
          },
        });
        await this.letterTeamNames(team.tournament.id, team.id);
      }
    });
    return renamed;
  }

  async removeIdentity(sub: string, identityId: string): Promise<void> {
    await this.identities.remove(identityId, sub);
    const teams = await this.activeLinkedTeams(identityId);
    for (const team of teams)
      await this.teamRepo.update(team.id, { identityId: null });
  }

  async getRules(leagueSlug: string, tournamentSlug: string) {
    return this.tournamentRepo.findRulesBySlug(leagueSlug, tournamentSlug);
  }

  async getRulesPage(
    leagueSlug: string,
    tournamentSlug: string,
  ): Promise<RulesPage> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const [pools, tierList] = await Promise.all([
      this.draftRepo.findAllByTournament(tournament.id),
      tournament.hasTierList
        ? nullIfNotFound(this.tierListRepo.findForTournament(tournament))
        : null,
    ]);
    return {
      sections: tournament.rules,
      shown: tournament.rulesShown,
      facts: rulesFacts(tournament, pools, tierList),
    };
  }

  async updateRules(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    ruleSections: RuleSectionDto[],
    shown?: RulesShown,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    const rules = ruleSections.map(
      ({ title, body, topic }) => new TournamentRule({ title, body, topic }),
    );
    const rulesShown = shown && rulesShownOf(shown);
    const content = (list: TournamentRule[], toggles: RulesShown) =>
      JSON.stringify([
        list.map(({ title, body, topic }) => ({ title, body, topic })),
        rulesShownOf(toggles),
      ]);
    const changed =
      content(tournament.rules, tournament.rulesShown) !==
      content(rules, rulesShown ?? tournament.rulesShown);
    await this.transactions.run(async () => {
      await this.tournamentRepo.updateRules(tournament.id, rules, rulesShown);
      if (changed)
        await this.logWriter.record(tournament, sub, {
          type: "settings.changed",
          summary: describeChanges([{ field: "rules", label: "Rules" }]),
          target: { kind: "settings", id: "rules", name: "Rules" },
          details: { changes: [{ field: "rules", label: "Rules" }] },
        });
    });
    return { message: "Rules updated successfully" };
  }

  async getSettings(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");
    const pools = await this.draftRepo.findAllByTournament(tournament.id);
    return {
      ...HostedTournamentMapper.toSettingsPayload(tournament),
      poolRules: sharedPoolRules(tournament.poolRules, pools),
    };
  }

  async updateSettings(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: UpdateHostedTournamentSettingsDto,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");

    if (tournament.completed) {
      const others = Object.entries(dto).filter(
        ([field, value]) =>
          value !== undefined && !COMPLETED_EDITABLE.has(field),
      );
      if (others.length)
        throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED, {
          tournamentSlug,
        });
    }

    const problem = visibilityProblem({
      visibility: dto.visibility ?? tournament.visibility,
      signUpAccess: dto.signUpAccess ?? tournament.signUpAccess,
      advertising: dto.advertised === true && !tournament.advertised,
    });
    if (problem)
      throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
        reason: problem,
      });

    if (
      dto.tierListId !== undefined &&
      dto.tierListId !== tournament.tierListId
    )
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Replace the tier list from the Tier List section.",
      });

    const touchesRoster =
      dto.tierRequirements !== undefined || dto.draftCount !== undefined;
    const tierList =
      touchesRoster && tournament.tierListId
        ? await this.tierListRepo.findForTournament(tournament)
        : null;
    if (touchesRoster) {
      assertRosterRules({
        tierIds: tierList ? new Set(tierList.tiers.map((tier) => tier.id)) : null,
        draftCount: dto.draftCount ?? tournament.draftCount,
        tierRequirements: dto.tierRequirements ?? tournament.tierRequirements,
      });
    }

    if (dto.prizeSplit !== undefined) assertPrizeSplit(dto.prizeSplit);
    if (dto.draftClock !== undefined)
      await this.assertDraftClockChange(tournament, dto.draftClock);

    const changes = settingsChanges(
      tournament,
      dto,
      (tierId) => tierList?.getTierById(tierId)?.name ?? "Removed tier",
    );
    const touched = changedSections(changes);
    const facts = touched.length
      ? await this.lockFacts(tournament)
      : { draftStarted: false, resultsIn: false };
    const blocked = blockedSections(changes, facts, dto.unlocked ?? []);
    if (blocked.length)
      throw new PDZError(ErrorCodes.TOURNAMENT.SETTINGS_LOCKED, {
        sections: blocked.map((section) => SECTION_LABELS[section]),
      });
    const unlockedUsed = touched.filter(
      (section) =>
        facts[SECTION_LOCKS[section].when] &&
        (dto.unlocked ?? []).includes(section),
    );

    const update: Record<string, unknown> = {};
    if (dto.name !== undefined) update["name"] = dto.name;
    if (dto.description !== undefined) update["description"] = dto.description;
    if (dto.signUpDeadline !== undefined)
      update["signUpDeadline"] = dto.signUpDeadline;
    if (dto.draftStart !== undefined) update["draftStart"] = dto.draftStart;
    if (dto.draftEnd !== undefined) update["draftEnd"] = dto.draftEnd;
    if (dto.seasonStart !== undefined) update["seasonStart"] = dto.seasonStart;
    if (dto.seasonEnd !== undefined) update["seasonEnd"] = dto.seasonEnd;
    if (dto.discord !== undefined) update["discord"] = dto.discord;
    if (dto.platforms !== undefined) update["platforms"] = dto.platforms;
    if (dto.logo !== undefined) {
      if (dto.logo && dto.logo !== tournament.logo)
        await this.uploads.claimUpload(dto.logo, {
          uploadedBy: sub,
          folder: UploadFolder.TOURNAMENT_LOGOS,
          relatedEntityId: tournament.id,
        });
      update["logo"] = dto.logo;
    }
    if (dto.discordSettings !== undefined) {
      const { coachRoleId, signUpChannelId, autoGrantCoachRole } =
        dto.discordSettings;
      const moved = SEASON_CHANNEL_KEYS.filter(
        (key) =>
          dto.discordSettings![key] !== undefined &&
          (dto.discordSettings![key] ?? null) !==
            (tournament.discordSettings?.[key] ?? null),
      );
      const problems = await this.discordService.findTargetProblems({
        guildId: tournament.discordSettings?.guildId,
        roleId: coachRoleId,
        channelIds: [
          signUpChannelId,
          ...moved.map((key) => dto.discordSettings![key] ?? undefined),
        ],
      });
      if (problems.length)
        throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
          reason: problems.join(" "),
        });
      update["discordSettings.coachRoleId"] = coachRoleId ?? null;
      update["discordSettings.signUpChannelId"] = signUpChannelId ?? null;
      for (const key of moved)
        update[`discordSettings.${key}`] = dto.discordSettings[key] ?? null;
      if (autoGrantCoachRole !== undefined)
        update["discordSettings.autoGrantCoachRole"] = autoGrantCoachRole;
    }
    if (dto.forfeit !== undefined) update["forfeit"] = dto.forfeit;
    if (dto.diffMode !== undefined) update["diffMode"] = dto.diffMode;
    if (dto.standingsRules?.points !== undefined) {
      const { win, draw, loss } = dto.standingsRules.points;
      if (!(loss <= draw && draw <= win))
        throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
          reason: "Points must not rank a loss above a draw or a draw above a win.",
        });
      update["standingsRules.points"] = { win, draw, loss };
    }
    if (dto.standingsRules?.tiebreakers !== undefined)
      update["standingsRules.tiebreakers"] = dto.standingsRules.tiebreakers;
    if (dto.draftCount !== undefined) update["draftCount"] = dto.draftCount;
    if (dto.pointTotal !== undefined) update["pointTotal"] = dto.pointTotal;
    if (dto.enforceBudget !== undefined)
      update["enforceBudget"] = dto.enforceBudget;
    if (dto.enforceTierLimits !== undefined)
      update["enforceTierLimits"] = dto.enforceTierLimits;
    if (dto.maxTeams !== undefined) update["maxTeams"] = dto.maxTeams;
    if (dto.signUpQuestions !== undefined)
      update["signUpQuestions"] = dto.signUpQuestions.map((question) => ({
        ...question,
        options: question.options ?? [],
        archived: question.archived ?? false,
      }));
    if (dto.signUpAccess !== undefined)
      update["signUpAccess"] = dto.signUpAccess;
    if (dto.visibility !== undefined) update["visibility"] = dto.visibility;
    if (dto.advertised !== undefined) update["advertised"] = dto.advertised;
    if (dto.visibility === "private") update["advertised"] = false;
    const needsLink =
      dto.signUpAccess === "invite" || dto.visibility === "private";
    if (needsLink && !tournament.signUpToken) {
      update["signUpToken"] = generateSlug(22);
      update["signUpTokenRotatedAt"] = new Date();
    }
    if (dto.requireDiscord !== undefined)
      update["requireDiscord"] = dto.requireDiscord;
    if (dto.tradePointLimit !== undefined)
      update["tradePointLimit"] = dto.tradePointLimit;
    if (dto.tierRequirements !== undefined)
      update["tierRequirements"] = dto.tierRequirements.map((req) => ({
        tierId: req.tierId,
        required: req.required,
        ...(req.max == null ? {} : { max: req.max }),
      }));
    if (dto.prizeSplit !== undefined) update["prizeSplit"] = dto.prizeSplit;
    if (dto.adSettings !== undefined) update["adSettings"] = dto.adSettings;
    if (dto.matchSettings !== undefined)
      update["matchSettings"] = mergeMatchSettings(
        tournament.matchSettings,
        dto.matchSettings,
      );
    if (dto.tradeSettings !== undefined)
      update["tradeSettings"] = {
        ...tournament.tradeSettings,
        ...provided(dto.tradeSettings),
      };
    if (dto.autoStart !== undefined)
      update["autoStart"] = { ...tournament.autoStart, ...dto.autoStart };
    if (dto.draftClock !== undefined)
      update["draftClock"] = mergeDraftClock(
        tournament.draftClock,
        dto.draftClock,
      );

    await this.transactions.run(async () => {
      await this.tournamentRepo.updateSettings(tournament.id, update);
      for (const section of unlockedUsed)
        await this.logWriter.record(tournament, sub, {
          type: "settings.unlocked",
          summary: `Unlocked ${SECTION_LABELS[section]} to change it`,
          target: { kind: "settings", id: section, name: SECTION_LABELS[section] },
          reason: dto.reason,
        });
      if (changes.length)
        await this.logWriter.record(tournament, sub, {
          type: "settings.changed",
          summary: describeChanges(changes),
          target: { kind: "settings" },
          details: { changes },
          reason: dto.reason,
        });
    });
    return { message: "Settings saved." };
  }

  private async assertDraftClockChange(
    tournament: HostedTournament,
    change: DraftClockChange,
  ) {
    const current = tournament.draftClock;
    const problem = bankChangeProblem(current.bank, change.bank);
    if (problem)
      throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
        reason: problem,
      });
    const modeChanges =
      change.mode !== undefined && change.mode !== current.mode;
    const startChanges =
      change.bank?.start !== undefined && change.bank.start !== current.bank.start;
    if (!modeChanges && !startChanges) return;
    const { draftStarted } = await this.lockFacts(tournament);
    if (draftStarted)
      throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
        reason:
          "The clock type and starting bank can't change once a pool has started drafting.",
      });
  }

  private async lockFacts(tournament: HostedTournament): Promise<LockFacts> {
    const [pools, resultsIn] = await Promise.all([
      this.draftRepo.findAllByTournament(tournament.id),
      this.matchupRepo.hasResultInTournament(tournament.id),
    ]);
    return {
      draftStarted: draftRulesLocked(
        { completed: false },
        pools.map((pool) => pool.status),
      ),
      resultsIn,
    };
  }

  private announceCoachSeated(
    tournament: HostedTournament,
    seated: { discordId?: string },
  ) {
    this.events.emit(TOURNAMENT_EVENTS.coachSeated, {
      tournament,
      discordId: seated.discordId,
    } satisfies CoachSeatedEvent);
  }
}
