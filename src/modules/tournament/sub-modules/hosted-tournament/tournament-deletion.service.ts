import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueRepository } from "@modules/league/league.repository";
import {
  PhasedPool,
  phaseAllows,
  poolsAllow,
  TournamentPhase,
} from "@modules/tournament/tournament-phase";
import { Injectable } from "@nestjs/common";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { TournamentDeletionRepository } from "./tournament-deletion.repository";

type DeletionCandidate = { id: string; name: string; phase: TournamentPhase };

export type Deletion = { allowed: boolean; reason: string | null };

export function tournamentDeletable(
  tournament: { phase: TournamentPhase },
  pools: readonly Pick<PhasedPool, "status">[],
): boolean {
  return (
    phaseAllows(tournament, "delete-tournament") &&
    !poolsAllow(
      pools.map((pool) => ({ name: "", status: pool.status })),
      "delete-tournament",
    )
  );
}

@Injectable()
export class TournamentDeletionService {
  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly leagueRepo: LeagueRepository,
    private readonly draftRepo: DraftRepository,
    private readonly deletion: TournamentDeletionRepository,
  ) {}

  async tournamentDeletion(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ): Promise<Deletion> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    if (!sub || tournament.owner !== sub)
      return { allowed: false, reason: "Only the league owner can delete it." };
    if ((await this.blocked([tournament])).length)
      return {
        allowed: false,
        reason: "Not after a pool starts drafting.",
      };
    return { allowed: true, reason: null };
  }

  async leagueDeletion(
    league: { owner: string },
    tournaments: readonly DeletionCandidate[],
    sub: string | undefined,
  ): Promise<Deletion> {
    if (!sub || league.owner !== sub)
      return { allowed: false, reason: "Only the league owner can delete it." };
    const [first] = await this.blocked(tournaments);
    if (first)
      return {
        allowed: false,
        reason: `Not after a season starts drafting (${first}).`,
      };
    return { allowed: true, reason: null };
  }

  async deleteTournament(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ): Promise<void> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    if (tournament.owner !== sub) throw new PDZError(ErrorCodes.LEAGUE.NOT_OWNER);
    if ((await this.blocked([tournament])).length)
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_DELETABLE);
    await this.deletion.deleteTournaments([tournament.id]);
  }

  async deleteLeague(leagueSlug: string, sub: string): Promise<void> {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    if (league.owner !== sub) throw new PDZError(ErrorCodes.LEAGUE.NOT_OWNER);
    const tournaments = await this.tournamentRepo.findAllByLeague(league);
    const blocked = await this.blocked(tournaments);
    if (blocked.length)
      throw new PDZError(ErrorCodes.LEAGUE.NOT_DELETABLE, {
        tournaments: blocked,
      });
    await this.deletion.deleteLeague(
      league._id,
      league.owner,
      tournaments.map((tournament) => tournament.id),
    );
  }

  private async blocked(
    tournaments: readonly DeletionCandidate[],
  ): Promise<string[]> {
    const pools = await this.draftRepo.findAllByTournaments(
      tournaments.map((tournament) => tournament.id),
    );
    return tournaments
      .filter(
        (tournament) =>
          !tournamentDeletable(
            tournament,
            pools.filter(
              (pool) => pool.tournamentId.toString() === tournament.id,
            ),
          ),
      )
      .map((tournament) => tournament.name);
  }
}
