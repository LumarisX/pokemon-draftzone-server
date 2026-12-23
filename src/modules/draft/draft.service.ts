import { TransactionRunner } from "@core/database/transaction-runner";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { getName } from "@modules/data/domain/pokedex";
import { DiscordService } from "@modules/discord/discord.service";
import { getTeamCoverage } from "@modules/matchup/domain/coverage";
import { getTeamMoves } from "@modules/matchup/domain/movechart";
import { summarizeTeam } from "@modules/matchup/domain/summary";
import { tierListScorer } from "@modules/tier-list/tier-list.domain";
import { getTeamTypechart } from "@modules/matchup/domain/typechart";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PDZPokemon } from "@modules/pokemon/pokemon.domain";
import { StageRepository } from "@modules/stage/stage.repository";
import { StageDocument } from "@modules/stage/stage.schema";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { canOnTeam } from "@modules/tournament/membership";
import { assertCan, can } from "@modules/tournament/tournament-policy";
import { assertAllowed } from "@modules/tournament/tournament-phase";
import { Injectable } from "@nestjs/common";
import { Types } from "mongoose";
import { getLatestRoster } from "../stage/domain/roster";
import { captainRosterRow } from "../stage/domain/roster-row";
import { rosterContext } from "../stage/domain/stage-axis";
import {
  calculatePokemonStandings,
  calculateTeamStandings,
  PopulatedStageMatchup,
} from "../stage/domain/standings";
import {
  getCurrentPickingTeam,
  getDraftOrder,
  isPreDraftStatus,
  orderHidden,
} from "./domain/pick-order";
import { describeTurnLength } from "./domain/draft-clock";
import { roundOrder } from "./domain/progression";
import { owedPicks } from "./domain/tier-cost";
import { canSeeTeamPicks } from "./domain/pick-visibility";
import { summarizePool } from "./domain/pool-overview";
import {
  describePoolChanges,
  poolChanges,
  PoolSettingChange,
  snapshotPool,
} from "./domain/pool-log";
import {
  draftWindow,
  fixedRulesChanged,
  planPoolRules,
  PoolRules,
  readRules,
  rulesOf,
  sharedPoolRules,
} from "./domain/pool-rules";
import { getDraftDetails, isCoach } from "./domain/team-summary";
import { DraftEngineService } from "./draft-engine.service";
import {
  CreatePoolDto,
  DraftDto,
  SetCurrentPickDto,
  SetDraftOrderDto,
  SetDraftStateDto,
  SetDraftTimerDto,
  SetPicksDto,
  SetBankDto,
  SetClockTimezoneDto,
  SetTimeLeftDto,
  SetRoundPickDto,
  SetSkipCountDto,
  UpdateDraftSettingsDto,
  UpdatePoolRulesDto,
} from "./draft.dto";
import {
  DraftRepository,
  PopulatedDraft,
  PopulatedTeam,
  PopulatedTournament,
} from "./draft.repository";

function settingsDto({
  noTimer: _noTimer,
  draftStart,
  draftEnd,
  ...rules
}: Partial<PoolRules>): UpdateDraftSettingsDto {
  const text = (date: Date | null) => date?.toISOString() ?? null;
  return {
    ...rules,
    ...(draftStart !== undefined && { draftStart: text(draftStart) }),
    ...(draftEnd !== undefined && { draftEnd: text(draftEnd) }),
  };
}

@Injectable()
export class DraftService {
  constructor(
    private readonly draftRepo: DraftRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly stageRepo: StageRepository,
    private readonly teamRepo: TeamRepository,
    private readonly draftEngine: DraftEngineService,
    private readonly discordService: DiscordService,
    private readonly transactions: TransactionRunner,
    private readonly logWriter: TournamentLogWriter,
  ) {}

  private async loadContext(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
  ) {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    const draft = await this.draftRepo.findDraft(tournament, poolSlug);
    return { tournament, draft };
  }

  private async resolveStage(
    tournamentId: Types.ObjectId,
    stageSlug?: string,
  ): Promise<StageDocument | undefined> {
    if (stageSlug) return this.stageRepo.findBySlug(tournamentId, stageSlug);

    const stages = await this.stageRepo.findAllByTournament(tournamentId);
    return stages[0];
  }

  private async composeStageTeams(
    stage: StageDocument,
  ): Promise<StageDocument & { teams: PopulatedTeam[] }> {
    const teamIds = this.stageRepo.teamIdsInSeedOrder(stage);
    const teams = await this.teamRepo.findManyByIds(teamIds);
    return Object.assign(stage, { teams }) as StageDocument & {
      teams: PopulatedTeam[];
    };
  }

  async getDetails(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string | undefined,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    return getDraftDetails(tournament, draft, sub);
  }

  async getPicks(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string | undefined,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );

    const allPicks = await Promise.all(
      draft.teams.map(async (team: PopulatedTeam) => {
        if (!canSeeTeamPicks(tournament, draft, team, sub))
          return {
            name: team.teamName,
            picks: [],
            id: team._id.toString(),
            picksHidden: true,
            pickCount: team.pickLog.length,
          };

        const picks = await Promise.all(
          team.pickLog.map(async (pickItem) => {
            const tier = tournament.tierList.getPokemonTier(
              pickItem.pokemon.id,
            );
            return {
              pokemon: {
                id: pickItem.pokemon.id,
                name: getName(pickItem.pokemon.id),
                tier,
                capt: { tera: pickItem.addons?.includes("Tera Captain") },
              },
              timestamp: pickItem.timestamp,
            };
          }),
        );

        return {
          name: team.teamName,
          picks,
          id: team._id.toString(),
          picksHidden: false,
          pickCount: team.pickLog.length,
        };
      }),
    );

    return allPicks;
  }

  async getOrder(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string | undefined,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );

    const numberOfRounds = tournament.draftCount.max;
    const initialTeamOrder = getDraftOrder(draft);
    const hidden = orderHidden(draft);
    const nameOf = (team: PopulatedTeam) =>
      hidden ? `Team ${initialTeamOrder.indexOf(team) + 1}` : team.teamName;

    type DraftPick = {
      teamName: string;
      pokemon?: { id: string; name: string };
      hidden?: true;
      skipTime?: Date;
    };
    type DraftRound = DraftPick[];
    const draftRounds: DraftRound[] = [];

    for (let round = 0; round < numberOfRounds; round++) {
      const currentRound: DraftPick[] = [];
      const pickingOrder = roundOrder(
        initialTeamOrder,
        round,
        draft.orderProgression,
      );

      for (const [index, team] of pickingOrder.entries()) {
        const draftPick: DraftPick = { teamName: nameOf(team) };
        if (team.pickLog[round]) {
          if (canSeeTeamPicks(tournament, draft, team, sub)) {
            const pokemonId = team.pickLog[round].pokemon.id;
            draftPick.pokemon = { id: pokemonId, name: getName(pokemonId) };
          } else {
            draftPick.hidden = true;
          }
        }
        if (draft.counter === round * pickingOrder.length + index) {
          const now = new Date();
          const thirtyMinutes = 30 * 60 * 1000;
          const randomOffsetMinutes = Math.random() * 20 - 10;
          const randomOffsetMilliseconds = randomOffsetMinutes * 60 * 1000;
          draftPick.skipTime = new Date(
            now.getTime() + thirtyMinutes + randomOffsetMilliseconds,
          );
        }
        currentRound.push(draftPick);
      }
      draftRounds.push(currentRound);
    }

    return draftRounds;
  }

  async getPowerRankings(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string | undefined,
  ): Promise<unknown[]> {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );

    const ruleset = tournament.tierList.ruleset;
    const scoreOf = tierListScorer(tournament.tierList);
    const roster = rosterContext(tournament);
    const visible = draft.teams
      .map((team: PopulatedTeam, index) => ({ team, index }))
      .filter(({ team }) => canSeeTeamPicks(tournament, draft, team, sub));
    const teams = await Promise.all(
      visible.map(async ({ team, index }) => {
        const draftTeam = getLatestRoster(team, roster).map(
          (pokemon) =>
            new PDZPokemon(
              {
                id: pokemon.id,
                bannedAbilities: tournament.tierList.bannedAbilitiesFor(pokemon.id),
              },
              ruleset,
            ),
        );
        const typechart = getTeamTypechart(draftTeam);
        const summary = summarizeTeam(
          draftTeam,
          undefined,
          undefined,
          scoreOf,
        );
        return {
          info: { name: team.teamName, index, id: team._id.toString() },
          typechart,
          summary,
          movechart: await getTeamMoves(draftTeam),
          coverage: await getTeamCoverage(draftTeam),
        };
      }),
    );
    return teams;
  }

  async draftPick(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    sub: string,
    dto: DraftDto,
  ) {
    if (!dto.add?.length && !dto.remove?.length && dto.picks === undefined)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Must include at least one add, remove, or picks update.",
      });

    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    const isOrganizerOverride = can(tournament, sub, "manageDrafts");
    if (!isOrganizerOverride && !(await isCoach(team, sub)))
      throw new PDZError(ErrorCodes.AUTH.FORBIDDEN, {
        reason: "User is not a coach on this team or a tournament organizer",
      });

    if (dto.add?.length || dto.remove?.length)
      await this.draftEngine.batchDraftPokemon(
        tournament,
        draft,
        team,
        dto,
        isOrganizerOverride,
        sub,
      );

    if (dto.picks !== undefined) {
      await this.teamRepo.updatePicks(team._id, dto.picks);
      await this.autoDraftFromQueueIfOnClock(
        tournament,
        draft,
        team,
        dto.picks,
      );
    }

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  private async autoDraftFromQueueIfOnClock(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    picks: PopulatedTeam["picks"],
  ) {
    const teamIndex = draft.teams.findIndex((t) => t._id.equals(team._id));
    const engineTeam = teamIndex !== -1 ? draft.teams[teamIndex] : team;
    engineTeam.picks = picks;
    await this.draftEngine.autoDraftFromQueueIfOnClock(
      tournament,
      draft,
      engineTeam,
    );
  }

  async setRoundPick(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    round: number,
    sub: string,
    dto: SetRoundPickDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    await this.draftEngine.setPickAtRound(tournament, draft, team, round, {
      pokemonId: dto.pokemonId,
      addons: dto.addons,
    });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async setPicks(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    sub: string,
    dto: SetPicksDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    if (!can(tournament, sub, "manageDrafts") && !(await isCoach(team, sub)))
      throw new PDZError(ErrorCodes.AUTH.FORBIDDEN, {
        reason: "User is not a coach on this team or a tournament organizer",
      });

    await this.teamRepo.updatePicks(team._id, dto.picks);
    await this.autoDraftFromQueueIfOnClock(tournament, draft, team, dto.picks);
    return { message: "Draft pick set successfully." };
  }

  async setState(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
    dto: SetDraftStateDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    const before = draft.status;
    const owed =
      dto.state === "finish" ? owedPicks(tournament, draft) : [];
    await this.draftEngine.setDraftState(tournament, draft, dto.state, sub);
    const after = draft.status;
    if (before !== after && after === "COMPLETED")
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: `Finished the draft in ${draft.name}${
          owed.length
            ? ` with picks still owed by ${owed
                .map(({ team, count }) => `${team.teamName} (${count})`)
                .join(", ")}`
            : ""
        }`,
        target: { kind: "pool", id: draft.slug, name: draft.name },
        details: {
          changes: [
            { field: "status", label: "Draft", before, after },
          ],
        },
      });
    return { message: "Timer set successfully." };
  }

  async setTimerMode(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
    dto: SetDraftTimerDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    const wasOn = !draft.noTimer;
    await this.draftEngine.setNoTimer(tournament, draft, dto.noTimer);
    if (wasOn === dto.noTimer)
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: `Turned the pick timer ${dto.noTimer ? "off" : "on"} in ${draft.name}`,
        target: { kind: "pool", id: draft.slug, name: draft.name },
        details: {
          changes: [
            { field: "noTimer", label: "Pick timer", before: wasOn, after: !dto.noTimer },
          ],
        },
      });
    return { message: "Timer mode updated successfully." };
  }

  async updateSettings(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
    dto: UpdateDraftSettingsDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    await this.assertChannels(tournament, [dto.channelId]);

    const before = snapshotPool(draft);
    const changes = poolChanges(before, dto);
    await this.draftEngine.updateSettings(tournament, draft, dto);
    if (changes.length)
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: describePoolChanges(`in ${before.name}`, changes),
        target: { kind: "pool", id: draft.slug, name: dto.name ?? before.name },
        details: { changes },
      });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async updatePoolRules(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: UpdatePoolRulesDto,
  ) {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageDrafts");
    if (tournament.completed)
      throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED, { tournamentSlug });

    const drafts = await this.populatedPools(tournament.id);
    const sent = new Map((dto.pools ?? []).map((pool) => [pool.poolSlug, pool]));
    for (const poolSlug of sent.keys())
      if (!drafts.some((draft) => draft.slug === poolSlug))
        throw new PDZError(ErrorCodes.TOURNAMENT.POOL_NOT_FOUND, {
          poolSlug,
          tournamentSlug,
        });

    const plan = planPoolRules(
      tournament.poolRules,
      drafts,
      readRules(dto.shared),
      drafts.map((draft) => readRules(sent.get(draft.slug)?.rules)),
    );
    if (
      drafts.length &&
      drafts.every((draft) => !isPreDraftStatus(draft.status)) &&
      fixedRulesChanged(plan.sharedChanges)
    )
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason:
          "Turn order, duplicates and the pick timer can only be changed before the draft starts.",
      });
    await this.assertChannels(tournament, [
      plan.sharedChanges.channelId,
      ...plan.pools.map(({ own }) => own.channelId),
    ]);

    const alone = drafts.length === 1;
    const sharedLog = poolChanges(
      snapshotPool({
        ...sharedPoolRules(tournament.poolRules, drafts),
        name: "",
      }),
      plan.sharedChanges,
    );
    const work = drafts.map((draft, index) => {
      const { own, followed } = plan.pools[index];
      const { name, orderRevealAt } = sent.get(draft.slug) ?? {};
      const rules = { ...followed, ...own };
      const settings = {
        ...settingsDto(rules),
        ...(name != null && name !== draft.name && { name }),
        ...(orderRevealAt !== undefined && { orderRevealAt }),
      };
      const before = snapshotPool(draft);
      const log = poolChanges(before, {
        ...(alone ? rules : own),
        ...(settings.name !== undefined && { name: settings.name }),
        ...(orderRevealAt !== undefined && { orderRevealAt }),
      });
      const live = draft.status === "IN_PROGRESS";
      return { draft, rules, settings, before, log, live };
    });

    for (const { draft, rules, settings, before, live } of work) {
      try {
        this.draftEngine.applySettings(draft, settings);
      } catch (error) {
        if (alone || !(error instanceof PDZError)) throw error;
        throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
          reason: `${before.name}: ${error.message}`,
        });
      }
      if (rules.noTimer !== undefined && !live) draft.noTimer = rules.noTimer;
    }

    const datesChanged = work.some(
      ({ rules }) =>
        rules.draftStart !== undefined || rules.draftEnd !== undefined,
    );
    await this.transactions.run(async () => {
      await this.draftRepo.savePoolRules(
        tournament.id,
        plan.shared,
        datesChanged ? draftWindow(drafts.map(rulesOf)) : {},
      );
      for (const { draft } of work) await draft.save();
      if (sharedLog.length && !alone)
        await this.recordPoolChange(tournament, sub, {
          where: "for every pool",
          changes: sharedLog,
          reason: dto.reason,
        });
      for (const { draft, before, log } of work)
        if (log.length)
          await this.recordPoolChange(tournament, sub, {
            where: `in ${before.name}`,
            changes: log,
            pool: draft,
            reason: dto.reason,
          });
    });

    for (const { draft, rules, settings, live } of work) {
      await this.draftEngine.afterSettings(tournament, draft, settings);
      if (rules.noTimer !== undefined && live)
        await this.draftEngine.setNoTimer(tournament, draft, rules.noTimer);
    }
    return { message: "Pool settings saved." };
  }

  private recordPoolChange(
    tournament: PopulatedTournament,
    sub: string,
    entry: {
      where: string;
      changes: PoolSettingChange[];
      pool?: PopulatedDraft;
      reason?: string;
    },
  ) {
    const { where, changes, pool, reason } = entry;
    return this.logWriter.record(tournament, sub, {
      type: "pool.changed",
      summary: describePoolChanges(where, changes),
      target: pool
        ? { kind: "pool", id: pool.slug, name: pool.name }
        : { kind: "settings", id: "pools", name: "Every Pool" },
      details: { changes },
      reason,
    });
  }

  private async assertChannels(
    tournament: PopulatedTournament,
    channels: (string | null | undefined)[],
  ) {
    const channelIds = [
      ...new Set(channels.filter((channel): channel is string => !!channel)),
    ];
    if (!channelIds.length) return;
    const problems = await this.discordService.findTargetProblems({
      guildId: tournament.discordSettings?.guildId,
      channelIds,
    });
    if (problems.length)
      throw new PDZError(ErrorCodes.TOURNAMENT.INVALID_SETTINGS, {
        reason: problems.join(" "),
      });
  }

  private async populatedPools(tournamentId: string): Promise<PopulatedDraft[]> {
    const drafts = await this.draftRepo.findAllByTournament(tournamentId);
    return Promise.all(
      drafts.map(async (draft) =>
        Object.assign(draft, {
          teams: await this.teamRepo.findAllByDraft(draft._id),
        }) as PopulatedDraft,
      ),
    );
  }

  async getOverview(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    const populated = await this.populatedPools(tournament.id);
    return {
      pools: populated.map((draft) => summarizePool(tournament, draft, sub)),
    };
  }

  async listPools(leagueSlug: string, tournamentSlug: string, sub: string) {
    const tournament = await this.draftRepo.findTournamentOnly(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    const drafts = await this.draftRepo.findAllByTournament(tournament.id);
    return {
      pools: drafts.map((draft) => ({
        poolSlug: draft.slug,
        name: draft.name,
        status: draft.status,
      })),
    };
  }

  async createPool(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: CreatePoolDto,
  ) {
    const tournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    const start = dto.draftStart ? new Date(dto.draftStart) : undefined;
    const end = dto.draftEnd ? new Date(dto.draftEnd) : undefined;
    if (start && end && end < start)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "This pool closes before it opens.",
      });

    const existing = await this.draftRepo.findAllByTournament(tournament.id);
    const name = dto.name.trim();
    if (existing.some((draft) => draft.name.trim() === name))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: `This tournament already has a pool called "${name}".`,
      });

    const shared = sharedPoolRules(tournament.poolRules, existing);
    const draft = await this.transactions.run(async () => {
      if (existing.length)
        await this.draftRepo.savePoolRules(tournament.id, shared);
      const created = await this.draftRepo.create({
        tournamentId: tournament.id,
        name,
        rules: {
          ...shared,
          ...(start && { draftStart: start }),
          ...(end && { draftEnd: end }),
        },
      });
      await this.logWriter.record(tournament, sub, {
        type: "pool.created",
        summary: `Created the pool ${created.name}`,
        target: { kind: "pool", id: created.slug, name: created.name },
      });
      return created;
    });

    return { poolSlug: draft.slug, name: draft.name };
  }

  async deletePool(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    if (!isPreDraftStatus(draft.status))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason:
          "A pool can only be deleted before its draft starts. Pause and reset it first.",
      });

    const drafted = draft.teams.filter((team) => team.pickLog.length > 0);
    if (drafted.length)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: `${drafted.length} team${drafted.length === 1 ? " has" : "s have"} already made picks in this pool.`,
      });

    await this.draftEngine.cancelScheduledJobs(draft);
    await this.transactions.run(async () => {
      for (const team of draft.teams) {
        await this.teamRepo.update(team._id, { draftId: null });
      }
      await this.draftRepo.delete(draft._id);
      await this.logWriter.record(tournament, sub, {
        type: "pool.deleted",
        summary: `Deleted the pool ${draft.name}`,
        target: { kind: "pool", name: draft.name },
      });
    });

    return { message: "Draft pool deleted.", unassigned: draft.teams.length };
  }

  async sendTestMessage(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    if (!draft.channelId)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "No channel ID is set for this draft.",
      });

    const delivered = await this.draftEngine.sendTestMessage(tournament, draft);
    return { delivered };
  }

  async setOrder(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
    dto: SetDraftOrderDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertAllowed(tournament, sub, "draft-order", [draft]);

    const changed = await this.draftEngine.setDraftOrder(tournament, draft, dto);
    if (changed)
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: dto.useRandomSeeding
          ? `Set the draft order in ${draft.name} to random`
          : draft.orderDrawnAt
            ? `Edited the drawn draft order in ${draft.name}`
            : `Set the draft order in ${draft.name}`,
        target: { kind: "pool", id: draft.slug, name: draft.name },
      });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async drawOrder(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertAllowed(tournament, sub, "draw-order", [draft]);

    await this.draftEngine.drawOrder(tournament, draft, "organizer", sub);

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async setCurrentPick(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
    dto: SetCurrentPickDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    await this.draftEngine.setCurrentPick(
      tournament,
      draft,
      dto.round,
      dto.position,
    );

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async setSkipCount(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    sub: string,
    dto: SetSkipCountDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");
    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    const before = team.skipCount || 0;
    await this.draftEngine.setSkipCount(tournament, draft, team, dto.skipCount);
    if (before !== dto.skipCount)
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: `Set ${team.teamName}'s skips to ${dto.skipCount} in ${draft.name}`,
        target: { kind: "pool", id: draft.slug, name: draft.name },
        details: {
          changes: [
            {
              field: "skipCount",
              label: `${team.teamName} skips`,
              before,
              after: dto.skipCount,
            },
          ],
        },
      });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async setClockTimezone(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    sub: string,
    dto: SetClockTimezoneDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");
    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    const before = team.clockTimezone ?? null;
    await this.draftEngine.setClockTimezone(
      tournament,
      draft,
      team,
      dto.timezone,
    );
    if (before !== dto.timezone)
      await this.logWriter.record(tournament, sub, {
        type: "pool.changed",
        summary: `Set ${team.teamName}'s clock timezone to ${dto.timezone} in ${draft.name}`,
        target: { kind: "pool", id: draft.slug, name: draft.name },
        details: {
          changes: [
            {
              field: "clockTimezone",
              label: `${team.teamName} timezone`,
              before,
              after: dto.timezone,
            },
          ],
        },
      });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async setBank(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    sub: string,
    dto: SetBankDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");
    if (tournament.draftClock.mode !== "bank")
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "This tournament uses a turn timer, not a time bank.",
      });
    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    const before = this.draftEngine.liveBankSeconds(tournament, draft, team);
    await this.draftEngine.setBankSeconds(
      tournament,
      draft,
      team,
      dto.bankSeconds,
    );
    await this.logWriter.record(tournament, sub, {
      type: "pool.changed",
      summary: `Set ${team.teamName}'s bank to ${describeTurnLength(dto.bankSeconds)} in ${draft.name}`,
      target: { kind: "pool", id: draft.slug, name: draft.name },
      details: {
        changes: [
          {
            field: "bankSeconds",
            label: `${team.teamName} bank`,
            before,
            after: dto.bankSeconds,
          },
        ],
      },
      reason: dto.reason,
    });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async setTimeLeft(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
    dto: SetTimeLeftDto,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");
    const team = getCurrentPickingTeam(draft, tournament.draftCount.max);

    const before = this.draftEngine.timeLeftSeconds(draft) ?? null;
    await this.draftEngine.setTimeLeft(tournament, draft, dto.seconds);
    const name = team?.teamName ?? "the team on the clock";
    await this.logWriter.record(tournament, sub, {
      type: "pool.changed",
      summary: `Set ${name}'s time left to ${describeTurnLength(dto.seconds)} in ${draft.name}`,
      target: { kind: "pool", id: draft.slug, name: draft.name },
      details: {
        changes: [
          {
            field: "timeLeft",
            label: `${name} time left`,
            before,
            after: dto.seconds,
          },
        ],
      },
      reason: dto.reason,
    });

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async removeDraftPick(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    teamId: string,
    sub: string,
    pokemonId: string,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    const team = await this.draftRepo.findTeamInDraftOrThrow(draft, teamId);

    const isOrganizerOverride = can(tournament, sub, "manageDrafts");
    if (!isOrganizerOverride && !(await isCoach(team, sub)))
      throw new PDZError(ErrorCodes.AUTH.FORBIDDEN, {
        reason: "User is not a coach on this team or a tournament organizer",
      });

    await this.draftEngine.undraftPokemon(
      tournament,
      draft,
      team,
      pokemonId,
      isOrganizerOverride,
    );

    const { tournament: freshTournament, draft: freshDraft } =
      await this.loadContext(leagueSlug, tournamentSlug, poolSlug);
    return getDraftDetails(freshTournament, freshDraft, sub);
  }

  async skipPick(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );
    assertCan(tournament, sub, "manageDrafts");

    const onClock = draft.sequentialTurns
      ? getCurrentPickingTeam(draft, tournament.draftCount.max)?.teamName
      : undefined;
    const outcome = await this.draftEngine.skipCurrentPick(
      tournament,
      draft,
      "organizer",
    );
    if (outcome === "busy") throw new PDZError(ErrorCodes.DRAFT.CHANGED);
    if (outcome === "stale")
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "There is no turn to skip.",
      });
    await this.logWriter.record(tournament, sub, {
      type: "pool.changed",
      summary: onClock
        ? `Skipped ${onClock}'s pick in ${draft.name}`
        : `Skipped a pick in ${draft.name}`,
      target: { kind: "pool", id: draft.slug, name: draft.name },
    });
    return { message: "Skip successful." };
  }

  async getTeams(
    leagueSlug: string,
    tournamentSlug: string,
    poolSlug: string,
    sub: string | undefined,
    stageSlug?: string,
  ) {
    const { tournament, draft } = await this.loadContext(
      leagueSlug,
      tournamentSlug,
      poolSlug,
    );

    const stageDoc = await this.resolveStage(draft.tournamentId, stageSlug);

    const approvedTeams = getDraftOrder(draft).filter(
      (team) => team.status === "approved",
    );

    const roster = rosterContext(tournament);

    const picksHidden = (team: PopulatedTeam) =>
      !canSeeTeamPicks(tournament, draft, team, sub);
    const visibleRoster = (team: PopulatedTeam) =>
      picksHidden(team) ? [] : getLatestRoster(team, roster);

    if (!stageDoc) {
      const teams = approvedTeams.map((team) => ({
        id: team._id.toString(),
        coach: team.primaryCoach.name,
        logo: team.logo,
        picksHidden: picksHidden(team),
        draft: visibleRoster(team).map((pokemon) =>
          captainRosterRow(pokemon, tournament.tierList),
        ),
        name: team.teamName,
        isCoach: canOnTeam(team, sub, "draft"),
        timezone: team.primaryCoach.timezone,
      }));
      return { teams };
    }

    const stage = await this.composeStageTeams(stageDoc);

    const canSeeHidden = can(tournament, sub, "viewHidden");
    const stages = (
      await this.stageRepo.findAllByTournament(draft.tournamentId)
    ).filter((stage) => stage.public !== false || canSeeHidden);
    const allMatchups = (await this.matchupRepo.findByStages(
      stages.map((s) => s._id),
    )) as unknown as PopulatedStageMatchup[];

    const pokemonStandings =
      await calculatePokemonStandings(allMatchups);
    const { teamStandings, diffMode } = await calculateTeamStandings(
      allMatchups,
      stage,
      tournament,
      await this.draftRepo.draftPositions(tournament),
    );

    const teams = approvedTeams.map((team) => {
      const standings = teamStandings.find((c) => c.id === team._id.toString());
      const record = standings
        ? {
            wins: standings.wins,
            draws: standings.draws,
            losses: standings.losses,
            points: standings.points,
            pokemonDiff: standings.pokemonDiff,
            gameDiff: standings.gameDiff,
          }
        : undefined;
      return {
        id: team._id.toString(),
        coach: team.primaryCoach.name,
        logo: team.logo,
        picksHidden: picksHidden(team),
        draft: visibleRoster(team).map((pokemon) => ({
          ...captainRosterRow(pokemon, tournament.tierList),
          record: pokemonStandings.find(
            (p) => p.id === pokemon.id && p.teamId === team._id.toString(),
          )?.record,
        })),
        name: team.teamName,
        isCoach: canOnTeam(team, sub, "draft"),
        timezone: team.primaryCoach.timezone,
        record,
        diffMode,
      };
    });

    return { teams };
  }
}
