import { CoachRepository } from "@modules/coach/coach.repository";
import { TeamDropRepository } from "@modules/team-drop/team-drop.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { Injectable } from "@nestjs/common";
import {
  CoachBackground,
  coachBackground,
  HistoryDrop,
  HistorySeat,
} from "./coach-history";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { TournamentAudienceService } from "./tournament-audience.service";

@Injectable()
export class CoachHistoryService {
  constructor(
    private readonly coachRepo: CoachRepository,
    private readonly teamRepo: TeamRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly drops: TeamDropRepository,
    private readonly audience: TournamentAudienceService,
  ) {}

  async backgrounds(
    accounts: string[],
    current: { tournamentId: string; leagueId: string },
    viewer: string | undefined,
  ): Promise<Map<string, CoachBackground>> {
    const unique = [...new Set(accounts.filter(Boolean))];
    if (!unique.length) return new Map();

    const coaches = await this.coachRepo.findByAuth0Ids(unique);
    const teamIds = [...new Set(coaches.map((coach) => coach.teamId.toString()))];
    const [teams, drops] = await Promise.all([
      teamIds.length ? this.teamRepo.findManyByIds(teamIds) : [],
      this.drops.findByTeams(teamIds),
    ]);
    const tournaments = await this.tournamentRepo.findManyByIds([
      ...new Set(teams.map((team) => team.tournamentId.toString())),
    ]);
    const visible = await this.audience.visibleIds(tournaments, viewer);

    const teamById = new Map(teams.map((team) => [team._id.toString(), team]));
    const tournamentById = new Map(
      tournaments.map((tournament) => [tournament.id, tournament]),
    );
    const dropsByTeam = new Map<string, HistoryDrop[]>();
    for (const drop of drops) {
      const teamId = drop.teamId.toString();
      const entry: HistoryDrop = {
        teamId,
        tournamentId: drop.tournamentId.toString(),
        source: drop.source,
        phase: drop.phase,
        reason: drop.reason ?? null,
        droppedAt: drop.droppedAt,
        restored: !!drop.restoredAt,
      };
      dropsByTeam.set(teamId, [...(dropsByTeam.get(teamId) ?? []), entry]);
    }

    const seatsByAccount = new Map<string, HistorySeat[]>();
    for (const coach of coaches) {
      const team = teamById.get(coach.teamId.toString());
      const tournament = team
        ? tournamentById.get(team.tournamentId.toString())
        : undefined;
      if (!team || !tournament) continue;
      const seat: HistorySeat = {
        tournament: {
          id: tournament.id,
          name: tournament.name,
          slug: tournament.slug,
          leagueId: tournament.leagueId,
          leagueSlug: tournament.leagueSlug,
          leagueName: tournament.leagueName,
          phase: tournament.phase,
          completedAt: tournament.completedAt ?? null,
        },
        team: {
          id: team._id.toString(),
          slug: team.slug,
          teamName: team.teamName,
          dropped: team.status === "dropped",
          hasPicks: (team.picks ?? []).some((round) => round.length > 0),
          outcome: team.outcome
            ? {
                placement: team.outcome.placement,
                of: team.outcome.of,
                champion: team.outcome.champion,
                wins: team.outcome.wins,
                losses: team.outcome.losses,
                draws: team.outcome.draws,
              }
            : null,
        },
      };
      seatsByAccount.set(coach.auth0Id, [
        ...(seatsByAccount.get(coach.auth0Id) ?? []),
        seat,
      ]);
    }

    return new Map(
      unique.map((account) => {
        const seats = seatsByAccount.get(account) ?? [];
        return [
          account,
          coachBackground(
            seats,
            seats.flatMap((seat) => dropsByTeam.get(seat.team.id) ?? []),
            current,
            visible,
          ),
        ];
      }),
    );
  }
}
