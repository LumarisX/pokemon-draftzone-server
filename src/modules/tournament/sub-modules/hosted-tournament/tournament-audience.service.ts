import { CoachRepository } from "@modules/coach/coach.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { isStaff, TournamentStaff } from "@modules/tournament/tournament-policy";
import { Injectable } from "@nestjs/common";
import { TournamentVisibility } from "./hosted-tournament.schema";
import { viewVerdict } from "./tournament-visibility";

export type AudienceSubject = TournamentStaff & {
  id: string;
  phase: TournamentPhase;
  visibility: TournamentVisibility;
  viewers: readonly string[];
};

@Injectable()
export class TournamentAudienceService {
  constructor(
    private readonly coachRepo: CoachRepository,
    private readonly teamRepo: TeamRepository,
    private readonly applicationRepo: TournamentApplicationRepository,
  ) {}

  async canView(
    tournament: AudienceSubject,
    sub: string | undefined,
  ): Promise<boolean> {
    return (await this.visibleIds([tournament], sub)).has(tournament.id);
  }

  async visible<T extends AudienceSubject>(
    tournaments: readonly T[],
    sub: string | undefined,
  ): Promise<T[]> {
    const ids = await this.visibleIds(tournaments, sub);
    return tournaments.filter((tournament) => ids.has(tournament.id));
  }

  async visibleIds(
    tournaments: readonly AudienceSubject[],
    sub: string | undefined,
  ): Promise<Set<string>> {
    const memberOf = tournaments.some(
      (tournament) =>
        tournament.visibility === "private" && !isStaff(tournament, sub),
    )
      ? await this.memberTournamentIds(sub)
      : new Set<string>();
    return new Set(
      tournaments
        .filter(
          (tournament) =>
            viewVerdict(tournament, {
              organizer: isStaff(tournament, sub),
              member:
                !!sub &&
                (tournament.viewers.includes(sub) ||
                  memberOf.has(tournament.id)),
            }) === "allowed",
        )
        .map((tournament) => tournament.id),
    );
  }

  async isMember(
    tournamentId: string,
    viewers: readonly string[],
    sub: string | undefined,
  ): Promise<boolean> {
    if (!sub) return false;
    if (viewers.includes(sub)) return true;
    return (await this.memberTournamentIds(sub)).has(tournamentId);
  }

  private async memberTournamentIds(
    sub: string | undefined,
  ): Promise<Set<string>> {
    if (!sub) return new Set();
    const [coaches, applications] = await Promise.all([
      this.coachRepo.findByAuth0Id(sub),
      this.applicationRepo.findAllByApplicant(sub),
    ]);
    const teams = coaches.length
      ? await this.teamRepo.findManyByIds(coaches.map((coach) => coach.teamId))
      : [];
    return new Set([
      ...teams.map((team) => team.tournamentId.toString()),
      ...applications.map((application) => application.tournamentId.toString()),
    ]);
  }
}
