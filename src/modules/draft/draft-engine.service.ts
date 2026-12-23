import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { CoachDocument } from "@modules/coach/coach.schema";
import { DiscordService } from "@modules/discord/discord.service";
import { getName, getSpecies, getSpriteId } from "@modules/data/domain/pokedex";
import {
  PopulatedDraft,
  PopulatedTeam,
  PopulatedTournament,
} from "@modules/draft/draft.repository";
import { TeamPickEntity } from "@modules/team/team.schema";
import { TeamRepository } from "@modules/team/team.repository";
import { AgendaService } from "@modules/agenda/agenda.service";
import { forwardRef, Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectConnection } from "@nestjs/mongoose";
import { toID, TypeName } from "@pkmn/data";
import { EmbedBuilder, EmbedField } from "discord.js";
import { ClientSession, Connection, Types } from "mongoose";
import { actingCoach, activeCoaches } from "@modules/tournament/membership";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { assertWhen, phaseForPools } from "@modules/tournament/tournament-phase";
import {
  DraftDto,
  DraftStateAction,
  isDraftStateAction,
  SetDraftOrderDto,
  UpdateDraftSettingsDto,
} from "./draft.dto";
import { DraftDocument, DraftEntity, OrderDrawTrigger } from "./draft.schema";
import { SYSTEM_ACTOR } from "@modules/tournament-log/tournament-log.schema";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { DiscordTagService } from "@modules/user/discord-tag.service";
import { SiteStatusService } from "@modules/site-status/site-status.service";
import { draftAudience, DraftEventsService } from "./draft-events.service";
import { duplicatesAllowed, picksAreBlind } from "./domain/pick-visibility";
import type { DraftPickUpdatedEvent } from "./draft-events.service";
import {
  activeSecondsBetween,
  addActive,
  isTimeZone,
  pausedUntil,
} from "./domain/clock";
import {
  bankTurnSeconds,
  clockIsOff,
  describeTurnLength,
  isTurnHeld,
  settleBank,
  SkipCause,
  teamBankSeconds,
  teamPauseWindow,
  teamTurnSeconds,
} from "./domain/draft-clock";
import {
  cancelSkipTime,
  canTeamDraft,
  drawTeamOrder,
  getCurrentPickingTeam,
  getCurrentRound,
  getDocumentId,
  getDraftOrder,
  getPokemonIdFromDraft,
  getTeamPickSlot,
  isPreDraftStatus,
  orderHidden,
} from "./domain/pick-order";
import { autoStartWait, rosterProblem } from "./domain/auto-start";
import {
  canBeDrafted,
  canBeDraftedWithReason,
  createPokemonTierMap,
  getPickCost,
  isDraftComplete,
  isTeamDoneDrafting,
  makeupPicksOwed,
  owedPicks,
  stuckTeams,
  teamDraftState,
} from "./domain/tier-cost";
import { turnState } from "./domain/turn-state";

type DeferredSideEffect = () => void | Promise<void>;
const sessionSideEffects = new WeakMap<ClientSession, DeferredSideEffect[]>();

const typeColorMap = new Map<TypeName, number>([
  ["Bug", 0x91a119],
  ["Dark", 0x50413f],
  ["Dragon", 0x5060e1],
  ["Electric", 0xfac000],
  ["Fairy", 0xef70ef],
  ["Fighting", 0xff8000],
  ["Fire", 0xe62829],
  ["Flying", 0x81b9ef],
  ["Ghost", 0x704170],
  ["Grass", 0x3fa129],
  ["Ground", 0x915121],
  ["Ice", 0x3fd8ff],
  ["Normal", 0x9fa19f],
  ["Poison", 0x9141cb],
  ["Psychic", 0xef4179],
  ["Rock", 0xafa981],
  ["Steel", 0x60a1b8],
  ["Water", 0x2980ef],
]);

const DEFAULT_CLIENT_URL = "https://pokemondraftzone.com";

const DRAW_SUMMARY: Record<OrderDrawTrigger, string> = {
  organizer: "Revealed the draft order for",
  scheduled: "Revealed the draft order at the scheduled time for",
  start: "Drew the draft order when the draft started in",
  legacy: "Recorded the draft order for",
};

const WRITE_CONFLICT = 112;

function isTransactionConflict(error: unknown): boolean {
  const mongoError = error as {
    code?: number;
    hasErrorLabel?: (label: string) => boolean;
  };
  return (
    mongoError?.code === WRITE_CONFLICT ||
    mongoError?.hasErrorLabel?.("TransientTransactionError") === true
  );
}

function queueSideEffect(
  session: ClientSession | undefined,
  effect: DeferredSideEffect,
) {
  if (!session) {
    void Promise.resolve(effect()).catch((error) =>
      console.error("Error executing side effect:", error),
    );
    return;
  }

  const existingEffects = sessionSideEffects.get(session) || [];
  existingEffects.push(effect);
  sessionSideEffects.set(session, existingEffects);
}

const sideEffectLogger = new Logger("DraftSideEffects");

async function flushSideEffects(session: ClientSession) {
  const effects = sessionSideEffects.get(session) || [];
  sessionSideEffects.delete(session);
  for (const effect of effects) {
    try {
      await effect();
    } catch (error) {
      sideEffectLogger.error(
        "A draft side effect failed after its change was saved",
        error instanceof Error ? error.stack : error,
      );
    }
  }
}

export type SkipOutcome = "skipped" | "waiting" | "stale" | "busy";

export type ExpectedTurn = { counter: number; skipTime?: Date };

const SKIP_TIME_TOLERANCE_MS = 1000;

function clearSideEffects(session: ClientSession) {
  sessionSideEffects.delete(session);
}

function pickerFor(team: PopulatedTeam, actor?: string): Types.ObjectId {
  const picker =
    actingCoach(team, actor, "draft")?._id ??
    team.primaryCoach?._id ??
    activeCoaches(team)[0]?._id;
  if (!picker)
    throw new PDZError(ErrorCodes.TOURNAMENT.COACH_NOT_FOUND, {
      teamId: team._id.toString(),
    });
  return picker;
}

@Injectable()
export class DraftEngineService {
  private readonly logger = new Logger(DraftEngineService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly teamRepo: TeamRepository,
    private readonly discordService: DiscordService,
    private readonly draftEvents: DraftEventsService,
    @Inject(forwardRef(() => AgendaService))
    private readonly agendaService: AgendaService,
    private readonly configService: ConfigService,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly logWriter: TournamentLogWriter,
    private readonly discordTags: DiscordTagService,
    private readonly siteStatus: SiteStatusService,
  ) {}

  private coachTag(team: PopulatedTeam | null | undefined) {
    return this.discordTags.tagOf(team?.primaryCoach?.auth0Id);
  }

  private turnCall(team: PopulatedTeam, tag: string | null | undefined) {
    return tag ? `**${team.teamName}** (${tag})` : `**${team.teamName}**`;
  }

  private async advanceTournamentPhase(
    tournament: PopulatedTournament,
    session: ClientSession,
  ) {
    const pools = await this.connection
      .model<DraftDocument>(DraftEntity.name)
      .find({ tournamentId: tournament.id }, { status: 1 })
      .session(session)
      .lean()
      .exec();
    const target = phaseForPools(pools.map((pool) => pool.status));
    if (target)
      await this.tournamentRepo.advancePhase(tournament.id, target, session);
  }

  private draftUrl(tournament: PopulatedTournament, draft: PopulatedDraft) {
    const baseUrl = (
      this.configService.get<string>("CLIENT_URL") ?? DEFAULT_CLIENT_URL
    ).replace(/\/+$/, "");
    return `${baseUrl}/leagues/${tournament.leagueSlug}/tournaments/${tournament.slug}/pools/${draft.slug}/draft`;
  }

  private pickSummary(
    tournament: PopulatedTournament,
    pick: { pokemonId: string; addons?: string[] },
  ) {
    return {
      id: pick.pokemonId,
      name: getName(pick.pokemonId),
      tier: tournament.tierList.getPokemonTier(pick.pokemonId)?.name,
      cost: getPickCost(tournament.tierList, pick),
    };
  }

  private rosterSummary(tournament: PopulatedTournament, team: PopulatedTeam) {
    return team.pickLog.map((entry) =>
      this.pickSummary(tournament, {
        pokemonId: getPokemonIdFromDraft(entry),
        addons: entry.addons,
      }),
    );
  }

  private emitPickUpdated(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    detail: Pick<DraftPickUpdatedEvent, "round" | "pokemon" | "previous">,
  ) {
    this.draftEvents.emitDraftPickUpdated({
      tournamentSlug: tournament.slug,
      poolSlug: draft.slug,
      audience: draftAudience(draft, team._id.toString()),
      ...detail,
      team: {
        id: team._id.toString(),
        name: team.teamName,
        draft: this.rosterSummary(tournament, team),
      },
      ...turnState(tournament, draft),
    });
  }

  private onClockTeam(tournament: PopulatedTournament, draft: PopulatedDraft) {
    if (!draft.sequentialTurns) return null;
    return getCurrentPickingTeam(draft, tournament.draftCount.max);
  }

  private clockScale(): number {
    if (this.configService.get<string>("NODE_ENV") !== "development") return 1;
    const scale = Number(this.configService.get<string>("DRAFT_CLOCK_SCALE"));
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }

  private turnSeconds(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: { skipCount?: number; bankSeconds?: number | null },
  ): number {
    return (
      teamTurnSeconds(tournament.draftClock, draft.timerLength, team) *
      this.clockScale()
    );
  }

  private isBankClock(tournament: PopulatedTournament, draft: PopulatedDraft) {
    return (
      tournament.draftClock.mode === "bank" &&
      draft.sequentialTurns &&
      !draft.noTimer
    );
  }

  private turnSecondsUsed(draft: PopulatedDraft, ranOut = false): number {
    const length = draft.turnLength;
    if (length === undefined) return 0;
    const left = ranOut
      ? 0
      : draft.skipTime
        ? (this.remainingActiveSeconds(draft) ?? 0)
        : (draft.remainingTime ?? length);
    return Math.max(0, length - left) / this.clockScale();
  }

  private isOnClock(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
  ) {
    if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED")
      return false;
    const onClock = this.onClockTeam(tournament, draft);
    return !!onClock && onClock._id.equals(team._id);
  }

  liveBankSeconds(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
  ): number {
    const bank = teamBankSeconds(tournament.draftClock, team);
    if (!this.isOnClock(tournament, draft, team)) return bank;
    return settleBank(
      bank,
      this.turnSecondsUsed(draft),
      tournament.draftClock.bank,
      false,
    );
  }

  timeLeftSeconds(draft: PopulatedDraft): number | undefined {
    const left = draft.skipTime
      ? this.remainingActiveSeconds(draft)
      : draft.remainingTime;
    return left === undefined
      ? undefined
      : Math.round(left / this.clockScale());
  }

  private async chargeBank(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam | null,
    options: { topUp: boolean; ranOut?: boolean },
    session?: ClientSession,
  ): Promise<{ before: number; after: number } | null> {
    if (!team || !this.isBankClock(tournament, draft)) return null;
    if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED")
      return null;
    const before = teamBankSeconds(tournament.draftClock, team);
    const after = settleBank(
      before,
      this.turnSecondsUsed(draft, options.ranOut),
      tournament.draftClock.bank,
      options.topUp,
    );
    team.bankSeconds = after;
    await this.teamRepo.setBankSeconds(team._id, after, session);
    return { before, after };
  }

  private bankText(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
  ): string {
    if (!this.isBankClock(tournament, draft)) return "";
    const bank = teamBankSeconds(tournament.draftClock, team);
    if (bank <= 0) return "";
    const turn = bankTurnSeconds(bank, tournament.draftClock.bank);
    return turn < bank
      ? ` You have ${describeTurnLength(turn)} this turn, ${describeTurnLength(bank)} in your bank.`
      : ` You have ${describeTurnLength(bank)}.`;
  }

  private setTurnClock(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam | null,
    seconds?: number,
  ) {
    if (
      !team ||
      !draft.sequentialTurns ||
      clockIsOff(tournament.draftClock, draft) ||
      teamDraftState(tournament, draft, team).state === "stuck"
    ) {
      draft.skipTime = undefined;
      draft.remainingTime = undefined;
      draft.turnLength = undefined;
      draft.turnPauses = [];
      return;
    }
    const fullLength = this.turnSeconds(tournament, draft, team);
    const length = seconds ?? fullLength;
    if (seconds === undefined || draft.turnLength === undefined)
      draft.turnLength = fullLength;
    if (draft.status === "IN_PROGRESS") {
      const { deadline, pauses } = addActive(
        new Date(),
        length,
        this.pauseWindowFor(tournament, team),
        this.siteStatus.pauses(),
      );
      draft.skipTime = deadline;
      if (seconds === 0 && tournament.draftClock.onTimeout === "wait")
        draft.timeUpFor = deadline;
      draft.turnPauses = pauses;
      draft.remainingTime = undefined;
    } else {
      draft.skipTime = undefined;
      draft.turnPauses = [];
      draft.remainingTime = length;
    }
  }

  private pauseWindowFor(tournament: PopulatedTournament, team: PopulatedTeam) {
    return teamPauseWindow(
      tournament.draftClock.pauseHours,
      team.clockTimezone ?? team.primaryCoach?.timezone,
    );
  }

  private async lockTeamClocks(
    tournament: PopulatedTournament,
    teams: PopulatedTeam[],
    session?: ClientSession,
  ) {
    for (const team of teams) {
      if (tournament.draftClock.mode === "bank" && team.bankSeconds == null) {
        team.bankSeconds = tournament.draftClock.bank.start;
        await this.teamRepo.setBankSeconds(team._id, team.bankSeconds, session);
      }
      const zone = team.primaryCoach?.timezone;
      if (team.clockTimezone || !isTimeZone(zone)) continue;
      team.clockTimezone = zone;
      await this.teamRepo.setClockTimezone(team._id, zone, session);
    }
  }

  private remainingActiveSeconds(draft: PopulatedDraft): number | undefined {
    if (!draft.skipTime) return undefined;
    return activeSecondsBetween(new Date(), draft.skipTime, draft.turnPauses ?? []);
  }

  private clockStartText(draft: PopulatedDraft): string {
    const until = pausedUntil(new Date(), draft.turnPauses ?? []);
    if (!until) return "";
    return ` Your clock starts <t:${Math.floor(until.getTime() / 1000)}:t>.`;
  }

  private async sendDiscordPickUpdate(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    detail: Pick<DraftPickUpdatedEvent, "round" | "pokemon" | "previous">,
  ): Promise<void> {
    if (!draft.channelId || picksAreBlind(draft)) return;

    const channelId = draft.channelId;
    const { round, pokemon, previous } = detail;

    const title = pokemon
      ? previous
        ? `${team.teamName}: ${previous.name} changed to ${pokemon.name}`
        : `${team.teamName} was given ${pokemon.name}`
      : `${team.teamName} lost ${previous?.name ?? "a pick"}`;

    const fields: EmbedField[] = [];
    if (round !== undefined)
      fields.push({ name: "Round", value: `${round + 1}`, inline: true });
    if (previous)
      fields.push({ name: "Previous", value: previous.name, inline: true });
    if (pokemon) {
      fields.push({
        name: "Tier",
        value: pokemon.tier ?? "Banned",
        inline: true,
      });
      if (pokemon.cost)
        fields.push({
          name: "Cost",
          value: pokemon.cost.toString(),
          inline: true,
        });
    }

    const spriteId = pokemon?.id ?? previous?.id;
    const specie = spriteId ? getSpecies(spriteId) : undefined;
    const color = specie?.types[0]
      ? typeColorMap.get(specie.types[0])
      : undefined;

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(color ?? 0xffde00)
      .setURL(this.draftUrl(tournament, draft))
      .addFields(fields)
      .setTimestamp();
    if (spriteId)
      embed.setImage(
        `https://play.pokemonshowdown.com/sprites/gen5/${getSpriteId(spriteId)}.png`,
      );

    await this.discordService.sendMessage(channelId, {
      content: `An organizer updated ${team.teamName}'s roster.`,
      embeds: [embed],
    });
  }

  private async currentTeamPicks(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    session?: ClientSession,
  ): Promise<TeamPickEntity[] | null> {
    if (!team.picks.length || !team.picks[0].length) return null;

    const validationResults = await Promise.all(
      team.picks[0].map(async (pick) => ({
        pick,
        isValid: await canBeDrafted(tournament, draft, team, {
          pokemonId: pick.pokemonId,
          addons: pick.addons,
        }),
      })),
    );

    const picks = validationResults
      .filter((result) => result.isValid)
      .map((result) => result.pick);

    if (picks.length !== team.picks[0].length) {
      team.picks[0] = picks;
      await team.save({ session });
    }
    if (!picks.length) return null;
    return picks;
  }

  async autoDraftFromQueueIfOnClock(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    session?: ClientSession,
  ): Promise<void> {
    if (!draft.sequentialTurns) return;
    if (!(await canTeamDraft(draft, team, tournament.draftCount.max))) return;

    const queuedPicks = await this.currentTeamPicks(
      tournament,
      draft,
      team,
      session,
    );
    if (!queuedPicks?.length) return;

    await this.draftPokemon(tournament, draft, team, queuedPicks[0], session);
  }

  async draftPokemon(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    pick: TeamPickEntity,
    session?: ClientSession,
    isOrganizerOverride = false,
    actor?: string,
  ) {
    let newSession = false;
    if (!session) {
      session = await this.connection.startSession();
      session.startTransaction();
      newSession = true;
    }

    let currentDraft = draft;
    let currentTeam = team;

    try {
      const dbTeam = currentDraft.teams.find((t: PopulatedTeam) =>
        t._id.equals(team._id),
      );
      if (!dbTeam) {
        throw new PDZError(ErrorCodes.DRAFT.TEAM_ID_NOT_FOUND);
      }
      currentTeam = dbTeam;

      const makeup = !isOrganizerOverride && currentDraft.status === "COMPLETED";
      if (makeup) this.assertMakeupPick(tournament, currentDraft, currentTeam);
      else if (!isOrganizerOverride) {
        assertWhen(tournament, "draft-picks", [currentDraft]);
        if (currentDraft.status !== "IN_PROGRESS")
          throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
            reason: `Draft is currently ${currentDraft.status.toLowerCase().replace("_", " ")}.`,
          });
        if (
          !(await canTeamDraft(
            currentDraft,
            currentTeam,
            tournament.draftCount.max,
          ))
        )
          throw new PDZError(ErrorCodes.DRAFT.NOT_YOUR_TURN);
      }

      const draftCheck = await canBeDraftedWithReason(
        tournament,
        currentDraft,
        currentTeam,
        pick,
      );
      if (!draftCheck.canDraft)
        throw new PDZError(ErrorCodes.DRAFT.INVALID_POKEMON, {
          reason: draftCheck.reason,
        });

      const stuckBefore = makeup
        ? new Set<string>()
        : this.stuckTeamIds(tournament, currentDraft);

      await this.claimPick(
        currentDraft,
        pick.pokemonId,
        session,
        !isOrganizerOverride,
      );

      if (this.wearsOffSkip(tournament, currentDraft, currentTeam, makeup, actor))
        currentTeam.skipCount -= 1;
      const earnsTopUp =
        !makeup && !(actor && !actingCoach(currentTeam, actor, "draft"));

      const picker = pickerFor(currentTeam, actor);
      const snipeCount = this.countSnipes(
        currentDraft,
        pick.pokemonId,
        currentTeam._id.toString(),
      );

      currentTeam.pickLog.push({
        pokemon: { id: toID(pick.pokemonId) },
        picker,
        addons: pick.addons,
        timestamp: new Date(),
        snipes: snipeCount || undefined,
      });

      if (currentTeam.picks.length > 0) {
        currentTeam.picks.shift();
      }

      currentTeam.picks = currentTeam.picks.map((round) =>
        round.filter((p) => p.pokemonId !== pick.pokemonId),
      );

      await currentTeam.save({ session });

      currentTeam = (await currentTeam.populate<{
        primaryCoach: CoachDocument;
        coaches: CoachDocument[];
      }>(["primaryCoach", "coaches"])) as unknown as PopulatedTeam;

      const currentTeamId = currentTeam._id.toString();

      const teamIndex = currentDraft.teams.findIndex(
        (t) => getDocumentId(t) === currentTeamId,
      );
      if (teamIndex !== -1) {
        currentDraft.teams[teamIndex] = currentTeam;
      }

      const tier = tournament.tierList.getPokemonTier(pick.pokemonId);

      await this.recordSnipes(currentDraft, snipeCount, session);

      const pokemonTierMap = createPokemonTierMap(tournament);
      const draftPicks = await Promise.all(
        currentTeam.pickLog.map(async (p) => ({
          id: getPokemonIdFromDraft(p),
          name: getName(getPokemonIdFromDraft(p)),
          tier: pokemonTierMap.get(getPokemonIdFromDraft(p)),
          cost: getPickCost(tournament.tierList, {
            pokemonId: getPokemonIdFromDraft(p),
            addons: p.addons,
          }),
          snipes: p.snipes || undefined,
        })),
      );

      queueSideEffect(session, () => {
        this.draftEvents.emitDraftAdded({
          tournamentSlug: tournament.slug,
          poolSlug: currentDraft.slug,
          audience: draftAudience(currentDraft, currentTeamId),
          pick: {
            pokemon: {
              id: pick.pokemonId,
              name: getName(pick.pokemonId),
              tier: tier?.name,
              cost: tier?.cost,
            },
            team: { id: currentTeamId, name: currentTeam.teamName },
            pool: currentDraft.name,
          },
          team: {
            id: currentTeamId,
            name: currentTeam.teamName,
            draft: draftPicks,
            skipCount: currentTeam.skipCount || 0,
            turnLength: teamTurnSeconds(
              tournament.draftClock,
              currentDraft.timerLength,
              currentTeam,
            ),
            ...(tournament.draftClock.mode === "bank"
              ? {
                  bankSeconds: teamBankSeconds(
                    tournament.draftClock,
                    currentTeam,
                  ),
                }
              : {}),
          },
          ...turnState(tournament, currentDraft),
        });
      });

      await this.queueDiscordDraftPick(
        tournament,
        currentDraft,
        currentTeam,
        pick,
        tier,
        snipeCount,
        makeup,
        session,
      );

      this.flagNewlyStuck(tournament, currentDraft, stuckBefore, session);

      await this.handlePostPickState(
        tournament,
        currentDraft,
        currentTeam,
        earnsTopUp,
        session,
      );

      Object.assign(draft, currentDraft.toObject());
      Object.assign(team, currentTeam.toObject());

      if (newSession) await session.commitTransaction();
    } catch (error) {
      if (newSession) {
        await session.abortTransaction().catch(() => undefined);
        clearSideEffects(session);
        session.endSession();
      }
      if (isTransactionConflict(error))
        throw new PDZError(ErrorCodes.DRAFT.CHANGED);
      throw error;
    }

    if (newSession) {
      session.endSession();
      await flushSideEffects(session);
    }
  }

  private wearsOffSkip(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    makeup: boolean,
    actor: string | undefined,
  ): boolean {
    if (tournament.draftClock.mode === "bank") return false;
    if (!tournament.draftClock.penaltyWearsOff || !(team.skipCount > 0))
      return false;
    if (
      makeup ||
      draft.status !== "IN_PROGRESS" ||
      clockIsOff(tournament.draftClock, draft) ||
      isTurnHeld(draft)
    )
      return false;
    if (actor && !actingCoach(team, actor, "draft")) return false;
    const onClock = this.onClockTeam(tournament, draft);
    return !!onClock && onClock._id.equals(team._id);
  }

  private async lockDraft(draft: PopulatedDraft, session: ClientSession) {
    const fresh = await this.connection
      .model<DraftDocument>(DraftEntity.name)
      .findOneAndUpdate(
        { _id: draft._id },
        { $inc: { pickVersion: 1 } },
        {
          session,
          projection: {
            counter: 1,
            status: 1,
            skipTime: 1,
            timeUpFor: 1,
            orderDrawnAt: 1,
          },
        },
      )
      .lean()
      .exec();
    if (!fresh) throw new PDZError(ErrorCodes.DRAFT.NOT_FOUND);
    return fresh;
  }

  private async inDraftTransaction<T>(
    draft: PopulatedDraft,
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    session.startTransaction();
    let result: T;
    try {
      const fresh = await this.lockDraft(draft, session);
      if (
        fresh.counter !== draft.counter ||
        fresh.status !== draft.status ||
        (fresh.orderDrawnAt?.getTime() ?? 0) !==
          (draft.orderDrawnAt?.getTime() ?? 0)
      )
        throw new PDZError(ErrorCodes.DRAFT.CHANGED);
      result = await work(session);
      await session.commitTransaction();
    } catch (error) {
      await session.abortTransaction().catch(() => undefined);
      clearSideEffects(session);
      session.endSession();
      if (isTransactionConflict(error))
        throw new PDZError(ErrorCodes.DRAFT.CHANGED);
      throw error;
    }
    session.endSession();
    await flushSideEffects(session);
    return result;
  }

  private assertMakeupPick(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
  ) {
    assertWhen(tournament, "makeup-picks", [draft]);
    if (!makeupPicksOwed(tournament, draft, team))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: `This draft is complete and ${team.teamName} has no picks to make up.`,
      });
  }

  private async claimPick(
    draft: PopulatedDraft,
    pokemonId: string,
    session: ClientSession,
    checkTurn: boolean,
  ) {
    const fresh = await this.lockDraft(draft, session);

    if (
      checkTurn &&
      (fresh.counter !== draft.counter || fresh.status !== draft.status)
    )
      throw new PDZError(ErrorCodes.DRAFT.CHANGED);

    if (
      !duplicatesAllowed(draft) &&
      (await this.teamRepo.isPokemonTakenInDraft(
        draft._id,
        toID(pokemonId),
        session,
      ))
    )
      throw new PDZError(ErrorCodes.DRAFT.ALREADY_DRAFTED, { pokemonId });
  }

  private async recordSnipes(
    draft: PopulatedDraft,
    snipeCount: number,
    session: ClientSession,
  ) {
    if (duplicatesAllowed(draft)) return;
    await this.connection
      .model<DraftDocument>(DraftEntity.name)
      .updateOne(
        { _id: draft._id },
        { $inc: { snipeCount } },
        { session },
      )
      .exec();
  }

  private countSnipes(
    draft: PopulatedDraft,
    pokemonId: string,
    pickerId: string,
  ): number {
    if (duplicatesAllowed(draft)) return 0;
    return draft.teams.filter(
      (team: PopulatedTeam) =>
        team._id.toString() !== pickerId &&
        team.picks.some((round) =>
          round.some((pick) => pick.pokemonId === pokemonId),
        ),
    ).length;
  }

  private async queueDiscordDraftPick(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    pick: TeamPickEntity,
    tier: { cost?: number; name?: string } | undefined,
    snipeCount: number,
    makeup: boolean,
    session: ClientSession | undefined,
  ): Promise<void> {
    if (!draft.channelId || picksAreBlind(draft)) return;

    const channelId = draft.channelId;
    const pokemonName = getName(pick.pokemonId);
    const pokemonSpecie = getSpecies(pick.pokemonId);


    const messageContent = makeup
      ? `${pokemonName} was drafted by ${team.teamName} as a make-up pick.`
      : `${pokemonName} was drafted by ${team.teamName}.`;

    const color = pokemonSpecie?.types[0]
      ? typeColorMap.get(pokemonSpecie.types[0])
      : undefined;

    const pickSlot = getTeamPickSlot(draft, team, team.pickLog.length - 1);
    const fields: EmbedField[] = [
      { name: "Round", value: `${pickSlot.round + 1}`, inline: true },
      {
        name: "Position",
        value: `${pickSlot.position + 1}`,
        inline: true,
      },
      {
        name: "Tier",
        value: tier?.name ?? "Banned",
        inline: true,
      },
    ];
    if (tier?.cost)
      fields.push({ name: "Cost", value: tier.cost.toString(), inline: true });
    if (pick.addons?.length)
      fields.push({ name: "Captain", value: "Tera", inline: true });
    if (snipeCount)
      fields.push({
        name: "Sniped Teams",
        value: snipeCount.toString(),
        inline: true,
      });

    queueSideEffect(session, () => {
      const embed = new EmbedBuilder()
        .setTitle(
          makeup
            ? `${team.teamName} made up a pick: ${pokemonName}!`
            : `${team.teamName} drafted ${pokemonName}!`,
        )
        .setColor(color ?? 0xffde00)
        .setURL(this.draftUrl(tournament, draft))
        .addFields(fields)
        .setImage(
          `https://play.pokemonshowdown.com/sprites/gen5/${getSpriteId(pick.pokemonId)}.png`,
        )
        .setTimestamp();
      this.discordService.sendMessage(channelId, {
        content: messageContent,
        embeds: [embed],
      });
    });
  }

  private async handlePostPickState(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    topUp: boolean,
    session?: ClientSession,
  ) {
    if (!tournament.draftCount.max) return;
    if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED") return;

    if (isDraftComplete(tournament, draft)) {
      await this.completeDraft(tournament, draft, session);
      return;
    }

    const onClock = this.onClockTeam(tournament, draft);
    if (!onClock || !onClock._id.equals(team._id)) return;

    const filledTurn = onClock.pickLog.length >= getCurrentRound(draft) + 1;
    if (filledTurn || isTeamDoneDrafting(tournament, draft, onClock)) {
      await this.chargeBank(tournament, draft, onClock, { topUp }, session);
      await this.advanceSequentialCounter(tournament, draft, session);
      return;
    }

    await this.chargeBank(tournament, draft, onClock, { topUp: false }, session);
    this.setTurnClock(tournament, draft, onClock);
    await draft.save({ session });
    const status = teamDraftState(tournament, draft, onClock);
    queueSideEffect(session, async () => {
      await this.agendaService.resumeSkipPick(tournament, draft);
      this.emitCounter(tournament, draft, onClock);
      if (status.state === "stuck")
        await this.announceStuck(draft, onClock, status.reason);
    });
  }

  private async announceStuck(
    draft: PopulatedDraft,
    team: PopulatedTeam,
    reason: string,
  ) {
    if (!draft.channelId || draft.status !== "IN_PROGRESS") return;
    await this.discordService.sendMessage(draft.channelId, {
      content: `${team.teamName} can't finish a legal roster with what's left (${reason}). The draft is waiting for an organizer.`,
    });
  }

  private stuckTeamIds(tournament: PopulatedTournament, draft: PopulatedDraft) {
    if (!draft.sequentialTurns) return new Set<string>();
    return new Set(
      stuckTeams(tournament, draft).map(({ team }) => team._id.toString()),
    );
  }

  private flagNewlyStuck(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    before: Set<string>,
    session: ClientSession,
  ) {
    if (!draft.sequentialTurns || !draft.channelId) return;
    if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED") return;
    const onClockId = this.onClockTeam(tournament, draft)?._id.toString();
    const fresh = stuckTeams(tournament, draft).filter(({ team }) => {
      const id = team._id.toString();
      return !before.has(id) && id !== onClockId;
    });
    if (!fresh.length) return;
    const channelId = draft.channelId;
    queueSideEffect(session, async () => {
      for (const { team, reason } of fresh)
        await this.discordService.sendMessage(channelId, {
          content: `Heads up: ${team.teamName} can no longer finish a legal roster (${reason}). An organizer should fix it before their turn.`,
        });
    });
  }

  private skipToNextActiveTeam(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
  ): PopulatedTeam | null {
    let nextTeam = this.onClockTeam(tournament, draft);
    while (nextTeam && isTeamDoneDrafting(tournament, draft, nextTeam)) {
      draft.counter++;
      nextTeam = this.onClockTeam(tournament, draft);
    }
    return nextTeam;
  }

  private async advanceSequentialCounter(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    session?: ClientSession,
  ) {
    if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED") return;
    draft.counter++;
    await this.openNextTurn(tournament, draft, session, { announce: true });
  }

  private async openNextTurn(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    session: ClientSession | undefined,
    options: { announce: boolean; resumeSeconds?: number },
  ) {
    const counterBefore = draft.counter;
    const nextTeam = this.skipToNextActiveTeam(tournament, draft);
    if (!nextTeam) {
      await this.completeDraft(tournament, draft, session);
      return;
    }

    const moved = draft.counter !== counterBefore;
    await nextTeam.populate<{
      primaryCoach: CoachDocument;
      coaches: CoachDocument[];
    }>(["primaryCoach", "coaches"]);
    await this.lockTeamClocks(tournament, [nextTeam], session);
    this.setTurnClock(
      tournament,
      draft,
      nextTeam,
      moved ? undefined : options.resumeSeconds,
    );
    queueSideEffect(session, () =>
      this.agendaService.resumeSkipPick(tournament, draft),
    );

    const status = teamDraftState(tournament, draft, nextTeam);
    if (status.state === "stuck") {
      queueSideEffect(session, async () => {
        this.emitCounter(tournament, draft, nextTeam);
        await this.announceStuck(draft, nextTeam, status.reason);
      });
      await draft.save({ session });
      return;
    }

    if (draft.status === "IN_PROGRESS") {
      const queued = await this.currentTeamPicks(
        tournament,
        draft,
        nextTeam,
        session,
      );
      if (queued) {
        await draft.save({ session });
        await this.draftPokemon(tournament, draft, nextTeam, queued[0], session);
        return;
      }
    }

    const announce =
      draft.status === "IN_PROGRESS" && (options.announce || moved);
    queueSideEffect(session, async () => {
      this.emitCounter(tournament, draft, nextTeam);
      if (announce) await this.announceTurn(tournament, draft, nextTeam);
    });
    await draft.save({ session });
  }

  private async announceTurn(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
  ) {
    if (!draft.channelId) return;
    const tag = await this.coachTag(team);
    await this.discordService.sendMessage(draft.channelId, {
      content: `${this.turnCall(team, tag)}, it is now your turn!${this.bankText(tournament, draft, team)}${this.clockStartText(draft)}`,
    });
  }

  private async completeDraft(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    session?: ClientSession,
  ) {
    if (draft.status === "COMPLETED") return;

    const owed = owedPicks(tournament, draft);
    const stuck = stuckTeams(tournament, draft).map(
      ({ team, reason }) =>
        `${team.teamName} can't finish a legal roster (${reason}). An organizer needs to fix it.`,
    );
    draft.status = "COMPLETED";
    queueSideEffect(session, async () => {
      await this.agendaService.cancelSkipPick(draft);
    });
    draft.skipTime = undefined;
    draft.remainingTime = undefined;
    draft.turnPauses = [];

    await draft.save({ session });
    if (session) await this.advanceTournamentPhase(tournament, session);

    queueSideEffect(session, async () => {
      this.draftEvents.emitDraftCompleted({
        tournamentSlug: tournament.slug,
        poolSlug: draft.slug,
        audience: draftAudience(draft),
        poolName: draft.name,
        ...turnState(tournament, draft),
      });

      if (draft.channelId) {
        const tags = await this.discordTags.tagsFor(
          owed.map(({ team }) => team.primaryCoach?.auth0Id),
        );
        const leftovers = [
          ...owed.map(({ team, count }) => {
            const tag = tags.get(team.primaryCoach?.auth0Id ?? "");
            return `${team.teamName}${tag ? ` (${tag})` : ""} can make up ${count} ${count === 1 ? "pick" : "picks"} any time.`;
          }),
          ...stuck,
        ];
        const embed = new EmbedBuilder()
          .setTitle(`${draft.name} Draft Complete`)
          .setURL(this.draftUrl(tournament, draft))
          .setDescription(
            leftovers.length
              ? leftovers.join("\n")
              : "All teams have finished drafting. Good luck in your matches!",
          )
          .setColor(0x00ff00)
          .setTimestamp();
        this.discordService.sendMessage(draft.channelId, {
          content: `🎉 The draft for ${draft.name} has been completed!`,
          embeds: [embed],
        });
      }
    });
  }

  private sameDeadline(a: Date | undefined, b: Date | undefined) {
    if (!a || !b) return !a && !b;
    return (
      Math.abs(new Date(a).getTime() - new Date(b).getTime()) <=
      SKIP_TIME_TOLERANCE_MS
    );
  }

  private skipMessage(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    teamName: string,
    tag: string | null | undefined,
    cause: SkipCause,
    skips: { before: number; after: number },
    bank: { before: number; after: number } | null,
  ): string {
    if (cause === "organizer")
      return `An organizer skipped ${tag ?? teamName}'s turn.`;
    const skipped = `${teamName} (${tag ?? "coach"}) was skipped!`;
    if (bank) {
      if (bank.after > 0)
        return `${skipped} They have ${describeTurnLength(bank.after)} left in their bank.`;
      return bank.before > 0
        ? `${skipped} Their bank is empty, so their turns are now 1 minute.`
        : skipped;
    }
    const before = teamTurnSeconds(tournament.draftClock, draft.timerLength, {
      skipCount: skips.before,
    });
    const after = teamTurnSeconds(tournament.draftClock, draft.timerLength, {
      skipCount: skips.after,
    });
    return after < before
      ? `${skipped} Their turns are now ${describeTurnLength(after)}.`
      : skipped;
  }

  async skipCurrentPick(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    cause: SkipCause,
    expected: ExpectedTurn = { counter: draft.counter },
  ): Promise<SkipOutcome> {
    if (draft.status !== "IN_PROGRESS" || draft.counter !== expected.counter)
      return "stale";

    const team = this.onClockTeam(tournament, draft);
    if (!team) return "stale";

    const session = await this.connection.startSession();
    session.startTransaction();
    try {
      const fresh = await this.lockDraft(draft, session);
      const onExpectedTurn =
        fresh.status === "IN_PROGRESS" &&
        fresh.counter === expected.counter &&
        (expected.skipTime === undefined ||
          this.sameDeadline(fresh.skipTime, expected.skipTime));
      if (!onExpectedTurn) {
        await session.abortTransaction();
        session.endSession();
        return "stale";
      }

      if (cause === "clock" && tournament.draftClock.onTimeout === "wait")
        return await this.holdTurn(draft, team, fresh, session);

      const fullTeam = await this.teamRepo.findByIdOrNull(team._id);
      const teamName = fullTeam?.teamName || "Unknown Team";
      const skipsBefore = fullTeam?.skipCount || 0;
      const bankMode = this.isBankClock(tournament, draft);
      const skipsAfter =
        cause === "clock" && !bankMode ? skipsBefore + 1 : skipsBefore;

      if (fullTeam && skipsAfter !== skipsBefore) {
        fullTeam.skipCount = skipsAfter;
        await fullTeam.save({ session });
        const teamIndex = draft.teams.findIndex((t) =>
          t._id.equals(fullTeam._id),
        );
        if (teamIndex !== -1) draft.teams[teamIndex] = fullTeam;
      }

      const bank = await this.chargeBank(
        tournament,
        draft,
        team,
        { topUp: false, ranOut: cause === "clock" },
        session,
      );
      const newTimerLength = this.turnSeconds(tournament, draft, {
        skipCount: skipsAfter,
        bankSeconds: bank?.after,
      });

      queueSideEffect(session, async () => {
        this.draftEvents.emitDraftSkip({
          tournamentSlug: tournament.slug,
          poolSlug: draft.slug,
          audience: draftAudience(draft),
          teamId: team._id.toString(),
          teamName,
          skipCount: skipsAfter,
          newTimerLength,
          ...(bank ? { bankSeconds: bank.after } : {}),
        });

        if (draft.channelId) {
          const coachMention = await this.coachTag(fullTeam);
          await this.discordService.sendMessage(draft.channelId, {
            content: this.skipMessage(
              tournament,
              draft,
              teamName,
              coachMention,
              cause,
              { before: skipsBefore, after: skipsAfter },
              bank,
            ),
          });
        }
      });

      await draft.save({ session });
      await this.advanceSequentialCounter(tournament, draft, session);
      await session.commitTransaction();
    } catch (error) {
      await session.abortTransaction().catch(() => undefined);
      clearSideEffects(session);
      session.endSession();
      if (isTransactionConflict(error)) return "busy";
      throw error;
    }

    session.endSession();
    await flushSideEffects(session);
    return "skipped";
  }

  private async holdTurn(
    draft: PopulatedDraft,
    team: PopulatedTeam,
    fresh: Pick<DraftEntity, "skipTime" | "timeUpFor">,
    session: ClientSession,
  ): Promise<SkipOutcome> {
    if (!fresh.skipTime || isTurnHeld(fresh)) {
      await session.abortTransaction();
      session.endSession();
      return "stale";
    }
    draft.timeUpFor = fresh.skipTime;
    await draft.save({ session });
    await session.commitTransaction();
    session.endSession();

    if (draft.channelId) {
      const tag = await this.coachTag(team);
      await this.discordService.sendMessage(draft.channelId, {
        content: `${team.teamName} (${tag ?? "coach"}) is out of time. The draft is waiting for their pick.`,
      });
    }
    return "waiting";
  }

  async undraftPokemon(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    pokemonId: string,
    isOrganizerOverride = false,
  ) {
    if (!isOrganizerOverride && draft.sequentialTurns && !draft.allowRemovals)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "Draft does not allow removals.",
      });

    const currentTeam =
      draft.teams.find((t: PopulatedTeam) => t._id.equals(team._id)) ?? team;

    const pickIndex = currentTeam.pickLog.findIndex(
      (p) => getPokemonIdFromDraft(p) === pokemonId,
    );
    if (pickIndex === -1)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_POKEMON, {
        reason: "Pokemon not found in pick log.",
      });

    const [removed] = currentTeam.pickLog.splice(pickIndex, 1);
    await currentTeam.save();

    const previous = this.pickSummary(tournament, {
      pokemonId,
      addons: removed?.addons,
    });
    const detail = { round: pickIndex, previous };

    this.emitPickUpdated(tournament, draft, currentTeam, detail);
    if (isOrganizerOverride)
      await this.sendDiscordPickUpdate(tournament, draft, currentTeam, detail);
    await this.reconcileTurn(tournament, draft);
  }

  async setPickAtRound(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    round: number,
    pick: TeamPickEntity,
  ) {
    if (!Number.isInteger(round) || round < 0)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Round must be a non-negative integer.",
      });

    if (round >= tournament.draftCount.max)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: `Draft only has ${tournament.draftCount.max} rounds.`,
      });

    const currentTeam =
      draft.teams.find((t: PopulatedTeam) => t._id.equals(team._id)) ?? team;

    if (round > currentTeam.pickLog.length)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: `Cannot set round ${round + 1} before round ${currentTeam.pickLog.length + 1} is filled.`,
      });

    const [replaced] =
      round < currentTeam.pickLog.length
        ? currentTeam.pickLog.splice(round, 1)
        : [];

    const check = await canBeDraftedWithReason(
      tournament,
      draft,
      currentTeam,
      pick,
      { ignoreLimits: true },
    );
    if (!check.canDraft) {
      if (replaced) currentTeam.pickLog.splice(round, 0, replaced);
      throw new PDZError(ErrorCodes.DRAFT.INVALID_POKEMON, {
        reason: check.reason,
      });
    }

    await this.inDraftTransaction(draft, async (session) => {
      currentTeam.pickLog.splice(round, 0, {
        pokemon: { id: toID(pick.pokemonId) },
        picker: replaced?.picker ?? pickerFor(currentTeam),
        addons: pick.addons,
        timestamp: replaced?.timestamp ?? new Date(),
      });
      currentTeam.picks = currentTeam.picks.map((queued) =>
        queued.filter((p) => p.pokemonId !== pick.pokemonId),
      );

      await currentTeam.save({ session });

      const detail = {
        round,
        pokemon: this.pickSummary(tournament, pick),
        previous: replaced
          ? this.pickSummary(tournament, {
              pokemonId: getPokemonIdFromDraft(replaced),
              addons: replaced.addons,
            })
          : undefined,
      };
      queueSideEffect(session, async () => {
        this.emitPickUpdated(tournament, draft, currentTeam, detail);
        await this.sendDiscordPickUpdate(
          tournament,
          draft,
          currentTeam,
          detail,
        );
      });

      if (!replaced)
        await this.handlePostPickState(
          tournament,
          draft,
          currentTeam,
          false,
          session,
        );
    });
    await this.reconcileTurn(tournament, draft);
  }

  private emitCounter(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    currentTeam: PopulatedTeam | null | undefined,
  ) {
    this.draftEvents.emitDraftCounter({
      tournamentSlug: tournament.slug,
      poolSlug: draft.slug,
      audience: draftAudience(draft),
      nextTeam: currentTeam?._id.toString() ?? "",
      ...turnState(tournament, draft),
    });
  }

  async restartClock(tournament: PopulatedTournament, draft: PopulatedDraft) {
    if (
      draft.status !== "IN_PROGRESS" ||
      clockIsOff(tournament.draftClock, draft) ||
      isTurnHeld(draft)
    )
      return;
    const currentTeam = this.onClockTeam(tournament, draft);
    if (!currentTeam) return;

    await this.inDraftTransaction(draft, async (session) => {
      this.setTurnClock(tournament, draft, currentTeam);
      await draft.save({ session });
      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, currentTeam);
      });
    });
  }

  async setSkipCount(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    skipCount: number,
  ) {
    const currentTeam =
      draft.teams.find((t: PopulatedTeam) => t._id.equals(team._id)) ?? team;
    if ((currentTeam.skipCount || 0) === skipCount) return;

    await this.inDraftTransaction(draft, async (session) => {
      currentTeam.skipCount = skipCount;
      await currentTeam.save({ session });

      const onClock = this.onClockTeam(tournament, draft);
      if (!onClock || !onClock._id.equals(currentTeam._id)) return;
      if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED") return;

      this.setTurnClock(tournament, draft, currentTeam);
      await draft.save({ session });
      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, currentTeam);
      });
    });
  }

  async setBankSeconds(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    bankSeconds: number,
  ) {
    const currentTeam =
      draft.teams.find((t: PopulatedTeam) => t._id.equals(team._id)) ?? team;

    await this.inDraftTransaction(draft, async (session) => {
      currentTeam.bankSeconds = bankSeconds;
      await this.teamRepo.setBankSeconds(currentTeam._id, bankSeconds, session);
      if (!this.isOnClock(tournament, draft, currentTeam)) return;

      this.setTurnClock(tournament, draft, currentTeam);
      await draft.save({ session });
      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, currentTeam);
      });
    });
  }

  async setTimeLeft(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    seconds: number,
  ) {
    if (draft.status !== "IN_PROGRESS" && draft.status !== "PAUSED")
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "Only a draft that is running or paused has a turn clock.",
      });
    if (!draft.sequentialTurns || clockIsOff(tournament.draftClock, draft))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "This pool has no pick timer.",
      });
    const team = this.onClockTeam(tournament, draft);
    if (!team || teamDraftState(tournament, draft, team).state !== "picking")
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "No team is on the clock.",
      });

    await this.inDraftTransaction(draft, async (session) => {
      await this.chargeBank(tournament, draft, team, { topUp: false }, session);
      const length = seconds * this.clockScale();
      this.setTurnClock(tournament, draft, team, length);
      draft.turnLength = length;
      await draft.save({ session });
      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, team);
      });
    });
  }

  async setClockTimezone(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    timezone: string,
  ) {
    const currentTeam =
      draft.teams.find((t: PopulatedTeam) => t._id.equals(team._id)) ?? team;
    if (currentTeam.clockTimezone === timezone) return;

    await this.inDraftTransaction(draft, async (session) => {
      currentTeam.clockTimezone = timezone;
      await this.teamRepo.setClockTimezone(currentTeam._id, timezone, session);

      const onClock = this.onClockTeam(tournament, draft);
      if (!onClock || !onClock._id.equals(currentTeam._id)) return;
      if (draft.status !== "IN_PROGRESS" || !draft.skipTime) return;

      this.setTurnClock(
        tournament,
        draft,
        currentTeam,
        this.remainingActiveSeconds(draft),
      );
      await draft.save({ session });
      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, currentTeam);
      });
    });
  }

  async retimeTurn(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
  ): Promise<boolean> {
    if (
      draft.status !== "IN_PROGRESS" ||
      clockIsOff(tournament.draftClock, draft) ||
      !draft.skipTime ||
      isTurnHeld(draft)
    )
      return false;
    const team = this.onClockTeam(tournament, draft);
    if (!team) return false;

    let moved = false;
    await this.inDraftTransaction(draft, async (session) => {
      const before = draft.skipTime?.getTime();
      this.setTurnClock(tournament, draft, team, this.remainingActiveSeconds(draft));
      moved = Math.abs((draft.skipTime?.getTime() ?? 0) - (before ?? 0)) >= 1000;
      if (!moved) return;
      await draft.save({ session });
      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, team);
      });
    });
    return moved;
  }

  async setCurrentPick(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    round: number,
    position: number,
  ) {
    if (draft.status === "COMPLETED")
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "This draft is complete.",
      });

    const teamCount = draft.teams.length;
    if (!teamCount)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "Draft has no teams.",
      });

    if (
      !Number.isInteger(round) ||
      round < 0 ||
      round >= tournament.draftCount.max
    )
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: `Round must be between 1 and ${tournament.draftCount.max}.`,
      });

    if (!Number.isInteger(position) || position < 0 || position >= teamCount)
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: `Position must be between 1 and ${teamCount}.`,
      });

    await this.inDraftTransaction(draft, async (session) => {
      await this.chargeBank(
        tournament,
        draft,
        this.onClockTeam(tournament, draft),
        { topUp: false },
        session,
      );
      const previousCounter = draft.counter;
      draft.counter = round * teamCount + position;
      const movedForward = draft.counter > previousCounter;

      const currentTeam = this.onClockTeam(tournament, draft);
      this.setTurnClock(tournament, draft, currentTeam);

      await draft.save({ session });

      queueSideEffect(session, async () => {
        await this.agendaService.resumeSkipPick(tournament, draft);
        this.emitCounter(tournament, draft, currentTeam);
        if (draft.channelId && currentTeam)
          await this.announceMovedTurn(
            tournament,
            draft,
            currentTeam,
            { round, position },
            movedForward,
          );
      });
    });
  }

  private async announceMovedTurn(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    currentTeam: PopulatedTeam,
    slot: { round: number; position: number },
    movedForward: boolean,
  ) {
    if (!draft.channelId) return;
    const channelId = draft.channelId;
    await currentTeam.populate<{
      primaryCoach: CoachDocument;
      coaches: CoachDocument[];
    }>(["primaryCoach", "coaches"]);
    const coachMention = await this.coachTag(currentTeam);
    const embed = new EmbedBuilder()
      .setTitle(
        movedForward
          ? `The draft was skipped ahead to ${currentTeam.teamName}`
          : `The draft is back on ${currentTeam.teamName}`,
      )
      .setColor(0xffde00)
      .setURL(this.draftUrl(tournament, draft))
      .addFields([
        { name: "Round", value: `${slot.round + 1}`, inline: true },
        { name: "Position", value: `${slot.position + 1}`, inline: true },
      ])
      .setTimestamp();
    const verb = movedForward
      ? "skipped the draft ahead"
      : "moved the draft back";
    await this.discordService.sendMessage(channelId, {
      content:
        draft.status === "IN_PROGRESS"
          ? `An organizer ${verb} — ${this.turnCall(currentTeam, coachMention)}, it is now your turn!`
          : `An organizer ${verb} to ${currentTeam.teamName}'s turn.`,
      embeds: [embed],
    });
  }

  async batchDraftPokemon(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    team: PopulatedTeam,
    dto: DraftDto,
    isOrganizerOverride = false,
    actor?: string,
  ) {
    const session = await this.connection.startSession();
    session.startTransaction();
    try {
      const teamIndex = draft.teams.findIndex((t) => t._id.equals(team._id));
      let currentTeam: PopulatedTeam =
        teamIndex !== -1 ? (draft.teams[teamIndex] as PopulatedTeam) : team;

      if (dto.remove?.length) {
        if (!isOrganizerOverride && draft.status === "COMPLETED")
          throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
            reason: "This draft is complete. Ask an organizer to change picks.",
          });
        if (draft.sequentialTurns && !draft.allowRemovals)
          throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
            reason: "Draft does not allow removals.",
          });

        for (const pokemonId of dto.remove) {
          const pickIndex = currentTeam.pickLog.findIndex(
            (p) => getPokemonIdFromDraft(p) === pokemonId,
          );
          if (pickIndex === -1)
            throw new PDZError(ErrorCodes.DRAFT.INVALID_POKEMON, {
              reason: `Pokemon ${pokemonId} not found in pick log.`,
            });
          currentTeam.pickLog.splice(pickIndex, 1);
        }
        await currentTeam.save({ session });
        if (teamIndex !== -1) draft.teams[teamIndex] = currentTeam;
      }

      if (dto.add?.length) {
        for (const pick of dto.add) {
          await this.draftPokemon(
            tournament,
            draft,
            currentTeam,
            pick,
            session,
            isOrganizerOverride,
            actor,
          );
          if (teamIndex !== -1)
            currentTeam = draft.teams[teamIndex] as PopulatedTeam;
        }
      }

      await session.commitTransaction();
      await flushSideEffects(session);
    } catch (err) {
      await session.abortTransaction();
      clearSideEffects(session);
      throw err;
    } finally {
      session.endSession();
    }
    await this.reconcileTurn(tournament, draft);
  }

  async reconcileTurn(tournament: PopulatedTournament, draft: PopulatedDraft) {
    try {
      await this.syncTurnWithRoster(tournament, draft);
    } catch (error) {
      this.logger.warn(
        `Could not re-check the turn for draft ${draft._id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async syncTurnWithRoster(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
  ) {
    if (draft.status !== "IN_PROGRESS" || !draft.sequentialTurns) return;
    if (!tournament.draftCount.max) return;
    const team = this.onClockTeam(tournament, draft);
    if (!team) return;
    const status = teamDraftState(tournament, draft, team);
    const clockRunning = !!draft.skipTime;

    if (status.state === "done") {
      await this.inDraftTransaction(draft, async (session) => {
        await this.chargeBank(tournament, draft, team, { topUp: false }, session);
        await this.advanceSequentialCounter(tournament, draft, session);
      });
      return;
    }
    if (status.state === "stuck" && clockRunning) {
      await this.inDraftTransaction(draft, async (session) => {
        await this.chargeBank(tournament, draft, team, { topUp: false }, session);
        this.setTurnClock(tournament, draft, team);
        await draft.save({ session });
        queueSideEffect(session, async () => {
          await this.agendaService.resumeSkipPick(tournament, draft);
          this.emitCounter(tournament, draft, team);
          await this.announceStuck(draft, team, status.reason);
        });
      });
      return;
    }
    if (
      status.state === "picking" &&
      !clockRunning &&
      !clockIsOff(tournament.draftClock, draft)
    ) {
      await team.populate<{
        primaryCoach: CoachDocument;
        coaches: CoachDocument[];
      }>(["primaryCoach", "coaches"]);
      await this.inDraftTransaction(draft, async (session) => {
        this.setTurnClock(tournament, draft, team);
        await draft.save({ session });
        queueSideEffect(session, async () => {
          await this.agendaService.resumeSkipPick(tournament, draft);
          this.emitCounter(tournament, draft, team);
          await this.announceTurn(tournament, draft, team);
        });
      });
    }
  }

  async setDraftState(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    state: string,
    actor = SYSTEM_ACTOR,
  ) {
    if (!isDraftStateAction(state)) return;
    if (!this.assertTransition(draft, state)) return;
    if (state === "play") this.assertRostersPossible(tournament);

    const counterBeforeAction = draft.counter;

    await this.inDraftTransaction(draft, async (session) => {
      if (state === "play" && draft.sequentialTurns && orderHidden(draft))
        this.applyDraw(tournament, draft, "start", actor, session);
      if (state === "play") await this.play(tournament, draft, session);
      else if (state === "pause") this.pause(draft, session);
      else await this.completeDraft(tournament, draft, session);

      await draft.save({ session });
      if (state === "play") await this.advanceTournamentPhase(tournament, session);

      queueSideEffect(session, async () => {
        this.draftEvents.emitDraftStatus({
          tournamentSlug: tournament.slug,
          poolSlug: draft.slug,
          audience: draftAudience(draft),
          status: draft.status,
          noTimer: clockIsOff(tournament.draftClock, draft),
          currentPick: turnState(tournament, draft).currentPick,
        });

        if (!draft.channelId || state === "finish") return;
        const statusLabel =
          draft.status === "IN_PROGRESS"
            ? "started"
            : draft.status === "PAUSED"
              ? "paused"
              : draft.status.toLowerCase();
        const turnText = await this.openingTurnText(
          tournament,
          draft,
          state,
          counterBeforeAction,
        );
        await this.discordService.sendMessage(draft.channelId, {
          content: `The draft is now ${statusLabel}.${turnText}`,
        });
      });
    });
  }

  async startScheduled(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
  ): Promise<boolean> {
    if (!isPreDraftStatus(draft.status) || autoStartWait(tournament, draft))
      return false;
    await this.setDraftState(tournament, draft, "play");
    await this.logWriter.record(tournament, SYSTEM_ACTOR, {
      type: "pool.changed",
      summary: `Started the draft in ${draft.name} at its opening time`,
      target: { kind: "pool", id: draft.slug, name: draft.name },
      details: {
        changes: [
          {
            field: "status",
            label: "Draft",
            before: "PRE_DRAFT",
            after: draft.status,
          },
        ],
      },
    });
    return true;
  }

  private async play(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    session: ClientSession,
  ) {
    const resumeSeconds = draft.remainingTime;
    draft.status = "IN_PROGRESS";
    await this.lockTeamClocks(tournament, draft.teams, session);

    if (!draft.sequentialTurns) {
      this.setTurnClock(tournament, draft, null);
      queueSideEffect(session, async () => {
        await this.agendaService.cancelSkipPick(draft);
      });
      return;
    }

    await this.openNextTurn(tournament, draft, session, {
      announce: false,
      resumeSeconds,
    });
  }

  private pause(draft: PopulatedDraft, session: ClientSession) {
    draft.status = "PAUSED";
    cancelSkipTime(draft);
    draft.skipTime = undefined;
    queueSideEffect(session, async () => {
      await this.agendaService.cancelSkipPick(draft);
    });
  }

  private assertRostersPossible(tournament: PopulatedTournament) {
    const problem = rosterProblem(tournament);
    if (problem)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: `${problem}. Change the budget or the tier list before starting.`,
      });
  }

  private assertTransition(draft: PopulatedDraft, state: DraftStateAction) {
    const status = draft.status;
    if (state === "play") {
      if (status === "IN_PROGRESS") return false;
      if (status === "COMPLETED")
        throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
          reason: "This draft is complete.",
        });
      return true;
    }
    if (state === "pause") {
      if (status === "PAUSED") return false;
      if (status !== "IN_PROGRESS")
        throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
          reason: "Only a running draft can be paused.",
        });
      return true;
    }
    if (status === "COMPLETED") return false;
    if (status !== "IN_PROGRESS" && status !== "PAUSED")
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "Only a draft that has started can be finished.",
      });
    return true;
  }

  private async openingTurnText(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    state: DraftStateAction,
    counterBeforeAction: number,
  ): Promise<string> {
    if (state !== "play") return "";
    if (draft.status !== "IN_PROGRESS") return "";
    if (draft.counter !== counterBeforeAction) return "";

    const currentTeam = this.onClockTeam(tournament, draft);
    if (!currentTeam || !draft.channelId) return "";

    await currentTeam.populate<{ primaryCoach: CoachDocument; coaches: CoachDocument[] }>([
      "primaryCoach",
      "coaches",
    ]);
    const tag = await this.coachTag(currentTeam);
    return ` ${this.turnCall(currentTeam, tag)}, it is now your turn!${this.bankText(tournament, draft, currentTeam)}${this.clockStartText(draft)}`;
  }

  async updateSettings(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    dto: UpdateDraftSettingsDto,
  ) {
    this.applySettings(draft, dto);
    await draft.save();
    await this.afterSettings(tournament, draft, dto);
  }

  async afterSettings(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    dto: UpdateDraftSettingsDto,
  ) {
    if (dto.orderRevealAt !== undefined)
      await this.agendaService.syncOrderReveal(tournament, draft);
  }

  applySettings(draft: PopulatedDraft, dto: UpdateDraftSettingsDto) {
    const changesDraftRules =
      dto.orderProgression !== undefined ||
      dto.sequentialTurns !== undefined ||
      dto.allowDuplicates !== undefined;
    if (changesDraftRules && !isPreDraftStatus(draft.status))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason:
          "Turn order and duplicate settings can only be changed before the draft starts.",
      });

    if (dto.timerLength !== undefined && !isPreDraftStatus(draft.status))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "The pick timer can only be changed before the draft starts.",
      });

    if (dto.name !== undefined) draft.name = dto.name;
    if (dto.channelId === null) draft.channelId = undefined;
    else if (dto.channelId !== undefined) draft.channelId = dto.channelId;
    if (dto.orderProgression !== undefined)
      draft.orderProgression = dto.orderProgression;
    if (dto.sequentialTurns !== undefined)
      draft.sequentialTurns = dto.sequentialTurns;
    if (dto.picksVisibleTo !== undefined)
      draft.picksVisibleTo = dto.picksVisibleTo;
    if (dto.allowDuplicates !== undefined)
      draft.allowDuplicates = dto.allowDuplicates;
    if (dto.allowRemovals !== undefined)
      draft.allowRemovals = dto.allowRemovals;
    if (dto.timerLength !== undefined) draft.timerLength = dto.timerLength;
    if (dto.draftStart !== undefined)
      draft.draftStart = dto.draftStart ? new Date(dto.draftStart) : undefined;
    if (dto.draftEnd !== undefined)
      draft.draftEnd = dto.draftEnd ? new Date(dto.draftEnd) : undefined;
    if (dto.orderRevealAt !== undefined) this.setRevealTime(draft, dto.orderRevealAt);

    if (
      draft.draftStart &&
      draft.draftEnd &&
      draft.draftEnd < draft.draftStart
    ) {
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "This pool closes before it opens.",
      });
    }

    if (
      (dto.orderRevealAt !== undefined || dto.draftStart !== undefined) &&
      draft.orderRevealAt &&
      draft.draftStart &&
      draft.orderRevealAt > draft.draftStart
    )
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "The order would be revealed after drafting opens. Move one of them.",
      });
  }

  private setRevealTime(draft: PopulatedDraft, value: string | null) {
    const at = value ? new Date(value) : null;
    if (at && at.getTime() !== draft.orderRevealAt?.getTime()) {
      if (!draft.sequentialTurns || !orderHidden(draft))
        throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
          reason: "Only a random order that hasn't been drawn can be revealed later.",
        });
      if (at.getTime() <= Date.now())
        throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
          reason: "Pick a reveal time in the future.",
        });
    }
    draft.orderRevealAt = at;
  }

  async drawOrder(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    trigger: "organizer" | "scheduled",
    actor: string,
  ) {
    assertWhen(tournament, "draw-order", [draft]);
    if (!draft.sequentialTurns)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "Teams in this pool don't take turns, so there's no order to draw.",
      });
    if (!draft.useRandomSeeding)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "An organizer sets this pool's order.",
      });
    if (draft.orderDrawnAt)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "This pool's order was already drawn.",
      });
    if (draft.teams.length < 2)
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "A pool needs two teams before its order is drawn.",
      });

    await this.inDraftTransaction(draft, async (session) => {
      this.applyDraw(tournament, draft, trigger, actor, session);
      await draft.save({ session });
    });
  }

  private applyDraw(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    trigger: OrderDrawTrigger,
    actor: string,
    session: ClientSession,
  ) {
    const order = drawTeamOrder(draft.teams.map((team) => getDocumentId(team)));
    draft.teamOrder = order.map((id) => new Types.ObjectId(id));
    draft.orderDrawnAt = new Date();
    draft.orderDrawTrigger = trigger;
    draft.orderRevealAt = null;

    const teams = getDraftOrder(draft);
    const names = teams.map((team, index) => `${index + 1}. ${team.teamName}`);
    queueSideEffect(session, async () => {
      await this.agendaService.cancelOrderReveal(draft);
      this.draftEvents.emitDraftOrder({
        tournamentSlug: tournament.slug,
        poolSlug: draft.slug,
        audience: {},
        teamOrder: order,
        orderDrawnAt: draft.orderDrawnAt!,
      });
      await this.logWriter.record(tournament, actor, {
        type: "pool.changed",
        summary: `${DRAW_SUMMARY[trigger]} ${draft.name}`,
        target: { kind: "pool", id: draft.slug, name: draft.name },
        details: {
          changes: [
            { field: "teamOrder", label: "Draft order", after: names.join(", ") },
          ],
        },
      });
      if (!draft.channelId) return;
      const tags = await this.discordTags.tagsFor(
        teams.map((team) => team.primaryCoach?.auth0Id),
      );
      const lines = teams.map((team, index) => {
        const tag = tags.get(team.primaryCoach?.auth0Id ?? "");
        return `${index + 1}. ${team.teamName}${tag ? ` (${tag})` : ""}`;
      });
      await this.discordService.sendMessage(draft.channelId, {
        content: `**Draft order for ${draft.name}**, drawn at random:\n${lines.join("\n")}`,
      });
    });
  }

  async cancelScheduledJobs(draft: PopulatedDraft): Promise<void> {
    await this.agendaService.cancelSkipPick(draft);
  }

  async sendTestMessage(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
  ): Promise<boolean> {
    if (!draft.channelId) return false;
    return this.discordService.sendMessage(draft.channelId, {
      content: `This is a test message for **${draft.name}**. If you can see this, picks will post here.`,
    });
  }

  async setDraftOrder(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    dto: SetDraftOrderDto,
  ): Promise<boolean> {
    if (!isPreDraftStatus(draft.status))
      throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
        reason: "Team order can only be changed before the draft starts.",
      });

    if (dto.useRandomSeeding) {
      if (draft.useRandomSeeding) return false;
      if (draft.orderDrawnAt)
        throw new PDZError(ErrorCodes.DRAFT.INVALID_STATE, {
          reason: "This order was already drawn, so it can't be drawn again.",
        });
      draft.useRandomSeeding = true;
    } else {
      const validIds = new Set(
        draft.teams.map((team) => getDocumentId(team)),
      );
      const submitted = dto.order ?? [];
      const submittedIds = new Set(submitted);

      const isValidPermutation =
        submitted.length === validIds.size &&
        submittedIds.size === submitted.length &&
        [...validIds].every((id) => submittedIds.has(id));

      if (!isValidPermutation)
        throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
          reason: "Order must include every team in the draft exactly once.",
        });

      const current = getDraftOrder(draft).map((team) => getDocumentId(team));
      const unchanged =
        (!draft.useRandomSeeding || !!draft.orderDrawnAt) &&
        current.every((id, index) => id === submitted[index]);
      if (unchanged) return false;
      draft.useRandomSeeding = false;
      draft.orderRevealAt = null;
      draft.teamOrder = submitted.map((id) => new Types.ObjectId(id));
    }

    await draft.save();
    await this.agendaService.syncOrderReveal(tournament, draft);
    return true;
  }

  async setNoTimer(
    tournament: PopulatedTournament,
    draft: PopulatedDraft,
    noTimer: boolean,
  ) {
    await this.inDraftTransaction(draft, async (session) => {
      draft.noTimer = noTimer;

      if (draft.status === "IN_PROGRESS") {
        this.setTurnClock(tournament, draft, this.onClockTeam(tournament, draft));
        queueSideEffect(session, () =>
          this.agendaService.resumeSkipPick(tournament, draft),
        );
      }

      await draft.save({ session });

      queueSideEffect(session, () => {
        this.draftEvents.emitDraftStatus({
          tournamentSlug: tournament.slug,
          poolSlug: draft.slug,
          audience: draftAudience(draft),
          status: draft.status,
          noTimer: clockIsOff(tournament.draftClock, draft),
          currentPick: turnState(tournament, draft).currentPick,
        });
      });
    });
  }
}
