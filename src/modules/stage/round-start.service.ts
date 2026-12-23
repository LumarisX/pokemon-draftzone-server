import { TransactionRunner } from "@core/database/transaction-runner";
import { nullIfNotFound } from "@core/pdz-error";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { SYSTEM_ACTOR } from "@modules/tournament-log/tournament-log.schema";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Injectable, Logger } from "@nestjs/common";
import { toAdvancementMatchup } from "./bracket-advancement.service";
import {
  mayStartRound,
  nextRoundStart,
  RoundStart,
  RoundStartMatch,
} from "./domain/round-start";

@Injectable()
export class RoundStartService {
  private readonly logger = new Logger(RoundStartService.name);

  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly logWriter: TournamentLogWriter,
    private readonly transactions: TransactionRunner,
  ) {}

  async startDue(now = new Date()): Promise<number> {
    let started = 0;
    for (const id of await this.tournamentRepo.findAutoRoundIds()) {
      try {
        started += await this.catchUp(id, now);
      } catch (error) {
        this.logger.error(`Failed to start the next round of tournament ${id}`, error);
      }
    }
    return started;
  }

  async describe(tournament: HostedTournament): Promise<RoundStart | null> {
    if (!tournament.autoStart.rounds) return null;
    return nextRoundStart(tournament, await this.matchesOf(tournament));
  }

  private async catchUp(tournamentId: string, now: Date): Promise<number> {
    let started = 0;
    for (;;) {
      const tournament = await nullIfNotFound(
        this.tournamentRepo.findById(tournamentId),
      );
      if (!tournament || !mayStartRound(tournament, now)) return started;
      const next = nextRoundStart(tournament, await this.matchesOf(tournament), now);
      if (!next?.due || !(await this.start(tournament, next))) return started;
      started += 1;
    }
  }

  private async start(
    tournament: HostedTournament,
    next: RoundStart,
  ): Promise<boolean> {
    const round = tournament.rounds[next.index];
    const before = tournament.rounds[tournament.currentRoundIndex]?.name;
    return this.transactions.run(async () => {
      const moved = await this.tournamentRepo.startRound(tournament.id, {
        from: tournament.currentRoundIndex,
        roundId: round._id,
      });
      if (moved)
        await this.logWriter.record(tournament, SYSTEM_ACTOR, {
          type: "round.live",
          summary: `Started ${round.name} automatically`,
          target: { kind: "round", id: round._id.toString(), name: round.name },
          details: {
            changes: [
              { field: "liveRound", label: "Live round", before, after: round.name },
            ],
          },
        });
      return moved;
    });
  }

  private async matchesOf(
    tournament: HostedTournament,
  ): Promise<RoundStartMatch[]> {
    const hidden = new Set(
      tournament.stages
        .filter((stage) => stage.public === false)
        .map((stage) => stage._id.toString()),
    );
    const docs = await this.matchupRepo.findRoundFieldsByStages(
      tournament.stages.map((stage) => stage._id),
    );
    return docs.map((doc) => ({
      ...toAdvancementMatchup(doc),
      round: doc.round ? String(doc.round) : null,
      hidden: hidden.has(String(doc.stage)),
      pending: doc.status === "pending",
    }));
  }
}
