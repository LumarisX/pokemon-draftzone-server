import { nullIfNotFound, PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { getName } from "@modules/data/domain/pokedex";
import { isCoachedBy } from "@modules/team/team.domain";
import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { assertCan, can } from "@modules/tournament/tournament-policy";
import { assertWhen } from "@modules/tournament/tournament-phase";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { SEASON_EVENTS, TradeApprovedEvent } from "./season-events";
import { isValidObjectId, Types } from "mongoose";
import { DraftRepository } from "@modules/draft/draft.repository";
import { duplicatesAllowed } from "@modules/draft/domain/pick-visibility";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { canOnTeam } from "@modules/tournament/membership";
import { getLatestRoster, getRosterByRound } from "./domain/roster";
import { rosterVisibilityFor } from "./domain/roster-visibility";
import {
  rosterContext,
  TradeLike,
  tradeRoundIndex,
} from "./domain/stage-axis";
import {
  assertTradePointsWithinLimit,
  awaitingTeamId,
  freeAgentProblem,
  isBetweenTeams,
  rosterRuleProblem,
  sideTeamId,
} from "./domain/trades";
import { MakeTradeDto, UpdateTradeDto } from "./stage.dto";

const TRADE_WRITE_ATTEMPTS = 3;

@Injectable()
export class TournamentTradeService {
  constructor(
    private readonly teamRepo: TeamRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
    private readonly draftRepo: DraftRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly events: EventEmitter2,
  ) {}

  private announce(
    tournament: HostedTournament,
    trade: Pick<TradeLike, "side1" | "side2">,
    roundIndex: number,
  ) {
    this.events.emit(SEASON_EVENTS.tradeApproved, {
      tournamentId: tournament.id,
      trade: { side1: trade.side1, side2: trade.side2 },
      roundIndex,
    } as TradeApprovedEvent);
  }

  async getTrades(
    leagueSlug: string,
    tournamentSlug: string,
    teamSlug?: string | string[],
    sub?: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );

    const filterIds = (
      await this.teamRepo.findIdsBySlugs(
        tournament.id,
        (Array.isArray(teamSlug) ? teamSlug : [teamSlug]).filter(
          (slug): slug is string => Boolean(slug),
        ),
      )
    ).map((id) => id.toString());

    const rounds: { name: string; trades: unknown[] }[] = tournament.rounds.map(
      (round) => ({ name: round.name, trades: [] }),
    );

    const teamById = await this.loadTradeTeams(tournament.trades);
    const teamOf = (side: TradeLike["side1"]) => {
      const id = sideTeamId(side);
      return id ? teamById.get(id) : undefined;
    };

    const tierList = await nullIfNotFound(
      this.tierListRepo.findForTournament(tournament),
    );

    const canSeeRoster = rosterVisibilityFor(
      tournament,
      await this.draftRepo.findAllByTournament(tournament.id),
      sub,
    );
    const involvesViewer = (trade: TradeLike) =>
      [trade.side1, trade.side2].some((side) => {
        const team = teamOf(side);
        return !!team && canOnTeam(team, sub, "draft");
      });
    const revealsPicks = (trade: TradeLike) =>
      involvesViewer(trade) ||
      [trade.side1, trade.side2].every((side) => {
        const team = teamOf(side);
        return !team || canSeeRoster(team);
      });

    const buildSide = (side: TradeLike["side1"], reveal: boolean) => {
      const team = teamOf(side);
      return {
        team: team
          ? {
              id: team._id.toString(),
              name: team.teamName,
              coach: team.primaryCoach.name,
              logo: team.logo,
            }
          : undefined,
        pokemon: (reveal ? side.pokemon : []).map((p) => ({
          id: p.id,
          name: getName(p.id),
          tera: p.addons?.includes("Tera Captain") || false,
          cost: tierList?.getPokemonCost(p.id, p.addons),
          tier: tierList?.getPokemonTier(p.id)?.name,
          ...(tierList && !tierList.hasPokemon(p.id)
            ? { missingFromTierList: true as const }
            : {}),
        })),
        tradePoints: side.tradePoints ?? 0,
      };
    };

    const spentByTeam = new Map<
      string,
      { teamId: string; teamName: string; spent: number }
    >();
    for (const trade of tournament.trades) {
      if (trade.status !== "APPROVED") continue;
      for (const side of [trade.side1, trade.side2]) {
        const team = teamOf(side);
        if (!team) continue;
        const key = team._id.toString();
        const entry = spentByTeam.get(key) ?? {
          teamId: key,
          teamName: team.teamName,
          spent: 0,
        };
        entry.spent += side.tradePoints ?? 0;
        spentByTeam.set(key, entry);
      }
    }

    const isOrganizer = can(tournament, sub, "manageTrades");

    for (const trade of tournament.trades) {
      const activeRound = tradeRoundIndex(trade, tournament.rounds);
      if (activeRound < 0 || activeRound >= rounds.length) continue;
      const awaiting = awaitingTeamId(trade);
      if (
        (trade.status === "REJECTED" || awaiting) &&
        !isOrganizer &&
        !involvesViewer(trade)
      )
        continue;

      if (
        teamSlug &&
        !filterIds.includes(sideTeamId(trade.side1) ?? "") &&
        !filterIds.includes(sideTeamId(trade.side2) ?? "")
      )
        continue;

      rounds[activeRound].trades.push({
        id: trade._id?.toString(),
        side1: buildSide(trade.side1, revealsPicks(trade)),
        side2: buildSide(trade.side2, revealsPicks(trade)),
        activeRound,
        timestamp: trade.timestamp,
        status: trade.status,
        awaitingTeamId: awaiting,
      });
    }

    return {
      rounds,
      currentRoundIndex: tournament.currentRoundIndex,
      settings: tournament.tradeSettings,
      tradePoints: {
        limit: tournament.tradePointLimit ?? null,
        byTeam: [...spentByTeam.values()].sort((a, b) =>
          a.teamName.localeCompare(b.teamName),
        ),
      },
    };
  }

  async createTrade(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    dto: MakeTradeDto,
  ) {
    for (const [label, side] of [
      ["side1", dto.side1],
      ["side2", dto.side2],
    ] as const) {
      if (side.team && !isValidObjectId(side.team))
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: `Invalid team ID for ${label}`,
        });
    }

    const toSide = (side: MakeTradeDto["side1"]) => ({
      team: side.team ? new Types.ObjectId(side.team) : undefined,
      pokemon: side.pokemon.map((p) => ({
        id: p.id,
        addons: p.tera ? ["Tera Captain"] : undefined,
      })),
      tradePoints: side.team ? (side.tradePoints ?? 0) : 0,
    });
    const side1 = toSide(dto.side1);
    const side2 = toSide(dto.side2);

    return this.retryOnTradeConflict(async () => {
      const tournament = await this.tournamentRepo.findBySlug(
        leagueSlug,
        tournamentSlug,
      );
      const betweenTeams = isBetweenTeams({ side1, side2 });
      const asOrganizer =
        can(tournament, sub, "manageTrades") &&
        !(dto.asCoach && betweenTeams);

      if (tournament.rounds.length === 0)
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: "Trades open once the schedule has rounds.",
        });
      if (dto.roundIndex < 0 || dto.roundIndex >= tournament.rounds.length)
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: `Round ${dto.roundIndex} is outside this tournament's ${tournament.rounds.length} round(s)`,
        });

      let proposedBy: Types.ObjectId | undefined;
      if (!asOrganizer) {
        this.assertTradeDeadline(tournament, dto.roundIndex);
        proposedBy = (await this.coachedTeam({ side1, side2 }, sub))._id;
        this.assertKindAllowed(tournament, { side1, side2 });
      }

      if (side1.team === undefined && side2.team === undefined)
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: "A trade needs at least one team",
        });

      const sideTeamIds = [
        ...new Set(
          [side1.team, side2.team]
            .filter((id): id is Types.ObjectId => id !== undefined)
            .map((id) => id.toString()),
        ),
      ];
      if (
        (await this.teamRepo.countInTournament(tournament.id, sideTeamIds)) !==
        sideTeamIds.length
      )
        throw new PDZError(ErrorCodes.TEAM.NOT_FOUND);

      await this.assertTradeOpen(tournament, { side1, side2 });

      const coachesDecide =
        !asOrganizer && tournament.tradeSettings.approvedBy === "coaches";
      const status: TradeLike["status"] =
        asOrganizer || (coachesDecide && !betweenTeams)
          ? "APPROVED"
          : "PENDING";
      if (status === "PENDING")
        this.assertNotAlreadyPending(tournament, { side1, side2 });
      if (coachesDecide)
        await this.assertRosterRules(
          tournament,
          { side1, side2 },
          dto.roundIndex,
        );

      const candidate = {
        side1,
        side2,
        timestamp: new Date(),
        activeRoundId: tournament.rounds[dto.roundIndex]._id,
        status,
        submittedBy: sub,
        proposedBy,
        resolvedBy: status === "APPROVED" ? sub : undefined,
      };

      if (status === "APPROVED") {
        assertTradePointsWithinLimit({
          trades: tournament.trades,
          limit: tournament.tradePointLimit,
          trade: candidate,
        });
        await this.assertRostersValid(tournament, candidate, dto.roundIndex);
      }

      const written = await this.tournamentRepo.pushTrade(
        tournament.id,
        tournament.tradesVersion,
        candidate,
      );
      if (!written) return undefined;
      if (status === "APPROVED")
        this.announce(tournament, candidate, dto.roundIndex);

      return {
        message:
          status === "APPROVED"
            ? "Trade processed successfully."
            : "Trade submitted for approval.",
        status,
        awaitingTeamId: awaitingTeamId(candidate),
      };
    });
  }

  async updateTrade(
    leagueSlug: string,
    tournamentSlug: string,
    tradeId: string,
    sub: string,
    dto: UpdateTradeDto,
  ) {
    return this.retryOnTradeConflict(async () => {
      const tournament = await this.tournamentRepo.findBySlug(
        leagueSlug,
        tournamentSlug,
      );
      assertCan(tournament, sub, "manageTrades");

      if (dto.status === undefined && dto.activeRound === undefined)
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: "Nothing to update",
        });

      const trade = this.findPendingTrade(tournament, tradeId);

      const activeRound =
        dto.activeRound ?? tradeRoundIndex(trade, tournament.rounds);
      if (activeRound < 0 || activeRound >= tournament.rounds.length)
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: `Round ${activeRound} is outside this tournament's ${tournament.rounds.length} round(s)`,
        });

      const status = dto.status ?? trade.status;

      if (status === "APPROVED") {
        if (awaitingTeamId(trade))
          throw new PDZError(ErrorCodes.STAGE.TRADE_NOT_AGREED);
        await this.assertTradeOpen(tournament, trade);
        assertTradePointsWithinLimit({
          trades: tournament.trades,
          limit: tournament.tradePointLimit,
          trade,
          exclude: trade,
        });
        await this.assertRostersValid(tournament, trade, activeRound);
      }

      const written = await this.tournamentRepo.resolvePendingTrade(
        tournament.id,
        tournament.tradesVersion,
        trade._id!,
        {
          status,
          activeRoundId: tournament.rounds[activeRound]._id,
          ...(dto.status ? { resolvedBy: sub } : {}),
        },
      );
      if (!written) return undefined;
      if (status === "APPROVED") this.announce(tournament, trade, activeRound);

      return { message: `Trade ${status.toLowerCase()}.`, status, activeRound };
    });
  }

  async answerTrade(
    leagueSlug: string,
    tournamentSlug: string,
    tradeId: string,
    sub: string,
    accept: boolean,
  ) {
    return this.retryOnTradeConflict(async () => {
      const tournament = await this.tournamentRepo.findBySlug(
        leagueSlug,
        tournamentSlug,
      );
      const trade = this.findPendingTrade(tournament, tradeId);
      const answering = awaitingTeamId(trade);
      if (!answering)
        throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
          reason: "This trade isn't waiting for a coach's answer.",
        });
      const team = await this.teamRepo.findByIdOrNull(answering);
      if (!team || !isCoachedBy(team, sub, "manageRoster"))
        throw new PDZError(ErrorCodes.AUTH.FORBIDDEN);

      const roundIndex = tradeRoundIndex(trade, tournament.rounds);
      const final =
        accept && tournament.tradeSettings.approvedBy === "coaches";
      if (accept) {
        if (!tournament.rounds[roundIndex])
          throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
            reason: "This trade's round is no longer on the schedule.",
          });
        this.assertKindAllowed(tournament, trade);
        this.assertTradeDeadline(tournament, roundIndex);
        await this.assertTradeOpen(tournament, trade);
        await this.assertRostersValid(tournament, trade, roundIndex);
      }
      if (final) {
        assertTradePointsWithinLimit({
          trades: tournament.trades,
          limit: tournament.tradePointLimit,
          trade,
          exclude: trade,
        });
        await this.assertRosterRules(tournament, trade, roundIndex);
      }

      const status = !accept ? "REJECTED" : final ? "APPROVED" : "PENDING";
      const written = await this.tournamentRepo.resolvePendingTrade(
        tournament.id,
        tournament.tradesVersion,
        trade._id!,
        {
          status,
          ...(tournament.rounds[roundIndex]
            ? { activeRoundId: tournament.rounds[roundIndex]._id }
            : {}),
          ...(accept ? { agreedAt: new Date() } : {}),
          ...(status === "PENDING" ? {} : { resolvedBy: sub }),
        },
      );
      if (!written) return undefined;
      if (status === "APPROVED") this.announce(tournament, trade, roundIndex);

      return {
        message: accept ? "Trade accepted." : "Trade declined.",
        status,
      };
    });
  }

  async withdrawTrade(
    leagueSlug: string,
    tournamentSlug: string,
    tradeId: string,
    sub: string,
  ) {
    return this.retryOnTradeConflict(async () => {
      const tournament = await this.tournamentRepo.findBySlug(
        leagueSlug,
        tournamentSlug,
      );

      const trade = this.findPendingTrade(tournament, tradeId);

      if (!can(tournament, sub, "manageTrades"))
        await this.coachedTeam(trade, sub);

      const written = await this.tournamentRepo.pullPendingTrade(
        tournament.id,
        tournament.tradesVersion,
        trade._id!,
      );
      if (!written) return undefined;

      return { message: "Trade withdrawn." };
    });
  }

  private async retryOnTradeConflict<T>(
    attempt: () => Promise<T | undefined>,
  ): Promise<T> {
    for (let tries = 0; tries < TRADE_WRITE_ATTEMPTS; tries++) {
      const result = await attempt();
      if (result !== undefined) return result;
    }
    throw new PDZError(ErrorCodes.STAGE.TRADES_CHANGED);
  }

  private assertNotAlreadyPending(
    tournament: HostedTournament,
    trade: { side1: TradeLike["side1"]; side2: TradeLike["side2"] },
  ) {
    const sideKey = (side: TradeLike["side1"]) =>
      [
        sideTeamId(side) ?? "",
        side.tradePoints ?? 0,
        ...side.pokemon
          .map((p) => `${p.id}:${[...(p.addons ?? [])].sort().join("+")}`)
          .sort(),
      ].join("|");
    const tradeKey = ({ side1, side2 }: typeof trade) =>
      [sideKey(side1), sideKey(side2)].sort().join("/");

    const key = tradeKey(trade);
    if (
      (tournament.trades as TradeLike[]).some(
        (other) => other.status === "PENDING" && tradeKey(other) === key,
      )
    )
      throw new PDZError(ErrorCodes.STAGE.TRADE_ALREADY_PENDING);
  }

  private findPendingTrade(
    tournament: HostedTournament,
    tradeId: string,
  ): TradeLike {
    const trade = tournament.trades.find(
      (t) => t._id?.toString() === tradeId,
    ) as TradeLike | undefined;
    if (!trade) throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, { tradeId });

    if (trade.status !== "PENDING")
      throw new PDZError(ErrorCodes.STAGE.INVALID_TRADE, {
        reason: `Trade is already ${trade.status}`,
      });

    return trade;
  }

  private async assertTradeOpen(
    tournament: HostedTournament,
    trade: { side1: TradeLike["side1"]; side2: TradeLike["side2"] },
  ) {
    const teamIds = [
      sideTeamId(trade.side1),
      sideTeamId(trade.side2),
    ].filter((id): id is string => Boolean(id));
    const teams = await this.teamRepo.findManyByIds(teamIds);
    assertWhen(
      tournament,
      "trades",
      await this.draftRepo.findPoolsOfTeams(teams),
    );
  }

  private async coachedTeam(
    trade: Pick<TradeLike, "side1" | "side2">,
    sub: string,
  ) {
    const teamIds = [sideTeamId(trade.side1), sideTeamId(trade.side2)].filter(
      (id): id is string => Boolean(id),
    );
    if (!teamIds.length) throw new PDZError(ErrorCodes.AUTH.FORBIDDEN);

    const teams = await this.teamRepo.findManyByIds(teamIds);
    const own = teamIds
      .map((id) => teams.find((team) => team._id.toString() === id))
      .find((team) => team && isCoachedBy(team, sub, "manageRoster"));
    if (!own) throw new PDZError(ErrorCodes.AUTH.FORBIDDEN);
    return own;
  }

  private assertKindAllowed(
    tournament: HostedTournament,
    trade: Pick<TradeLike, "side1" | "side2">,
  ) {
    const { teams, freeAgents } = tournament.tradeSettings;
    if (isBetweenTeams(trade) ? teams : freeAgents) return;
    throw new PDZError(ErrorCodes.STAGE.TRADES_OFF);
  }

  private assertTradeDeadline(tournament: HostedTournament, roundIndex: number) {
    const tradeDeadline = tournament.rounds[roundIndex]?.tradeDeadline;
    if (tradeDeadline && new Date() > new Date(tradeDeadline))
      throw new PDZError(ErrorCodes.STAGE.TRADE_DEADLINE_PASSED, {
        roundIndex,
        tradeDeadline,
      });
  }

  private async assertRosterRules(
    tournament: HostedTournament,
    trade: Pick<TradeLike, "side1" | "side2">,
    roundIndex: number,
  ) {
    const refuse = (reason: string): never => {
      throw new PDZError(ErrorCodes.STAGE.TRADE_BREAKS_RULES, { reason });
    };
    const teamIds = [sideTeamId(trade.side1), sideTeamId(trade.side2)].filter(
      (id): id is string => Boolean(id),
    );
    const everyTeam = await this.teamRepo.findAllByTournament(tournament.id);
    const teams = everyTeam.filter((team) =>
      teamIds.includes(team._id.toString()),
    );
    const poolId = teams[0]?.draftId?.toString();
    if (teams.some((team) => team.draftId?.toString() !== poolId))
      refuse("Those teams are in different pools.");

    const rounds = tournament.rounds.slice(roundIndex);
    if (
      await this.matchupRepo.hasPlayedInRounds(
        tournament.stages.map((stage) => stage._id),
        rounds.map((round) => round._id),
        teams.map((team) => team._id),
      )
    )
      refuse(
        "A match in that round already has a result. Pick a later round.",
      );

    const tierList = await this.tierListRepo.findForTournament(tournament);
    const pool = (
      await this.draftRepo.findAllByTournament(tournament.id)
    ).find((candidate) => candidate._id.toString() === poolId);
    const context = rosterContext(tournament);

    for (const [side, other] of [
      [trade.side1, trade.side2],
      [trade.side2, trade.side1],
    ] as const) {
      const teamId = sideTeamId(side);
      if (!teamId) continue;
      const team = teams.find((candidate) => candidate._id.toString() === teamId);
      if (!team) throw new PDZError(ErrorCodes.TEAM.NOT_FOUND, { teamId });

      const before = getLatestRoster(team, context);
      const sent = new Set(side.pokemon.map((pokemon) => pokemon.id));
      const kept = before.filter((pokemon) => !sent.has(pokemon.id));
      if (kept.length !== before.length - sent.size)
        refuse(`${team.teamName} has already traded one of those Pokémon.`);
      const repeat = other.pokemon.find((received) =>
        kept.some((pokemon) => pokemon.id === received.id),
      );
      if (repeat)
        refuse(`${team.teamName} already has ${getName(repeat.id)}.`);

      const problem = rosterRuleProblem({
        teamName: team.teamName,
        before,
        after: [...kept, ...other.pokemon],
        tierList,
        rules: tournament,
      });
      if (problem) refuse(problem);

      if (!sideTeamId(other)) {
        const taken = new Set(
          duplicatesAllowed(pool ?? {})
            ? []
            : everyTeam
                .filter((rival) => rival.draftId?.toString() === poolId)
                .flatMap((rival) =>
                  rounds.map((_, i) => roundIndex + i).flatMap(
                    (index) => getRosterByRound(rival, context, index),
                  ),
                )
                .map((pokemon) => pokemon.id),
        );
        const unavailable = freeAgentProblem(
          other.pokemon.map((pokemon) => pokemon.id),
          taken,
          tierList,
        );
        if (unavailable) refuse(unavailable);
      }
    }
  }

  private async assertRostersValid(
    tournament: HostedTournament,
    trade: { side1: TradeLike["side1"]; side2: TradeLike["side2"] },
    roundIndex: number,
  ) {
    const context = rosterContext(tournament);

    for (const side of [trade.side1, trade.side2]) {
      const teamId = sideTeamId(side);
      if (!teamId) continue;

      const team = await this.teamRepo.findByIdOrNull(teamId);
      if (!team) throw new PDZError(ErrorCodes.TEAM.NOT_FOUND, { teamId });

      const rosterIds = new Set(
        getRosterByRound(team, context, roundIndex).map((pokemon) => pokemon.id),
      );
      for (const pokemon of side.pokemon) {
        if (!rosterIds.has(pokemon.id))
          throw new PDZError(ErrorCodes.SPECIES.NOT_FOUND, {
            pokemonId: pokemon.id,
            teamId,
          });
      }
    }
  }

  private async loadTradeTeams(trades: TradeLike[]) {
    const ids = [
      ...new Set(
        trades
          .flatMap((trade) => [
            sideTeamId(trade.side1),
            sideTeamId(trade.side2),
          ])
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const teams = ids.length ? await this.teamRepo.findManyByIds(ids) : [];
    return new Map(teams.map((team) => [team._id.toString(), team]));
  }
}
