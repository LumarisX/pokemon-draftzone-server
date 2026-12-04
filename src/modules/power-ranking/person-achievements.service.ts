import {
  EarnedPersonAchievement,
  personAchievements,
  PersonRecord,
} from "@modules/achievement/domain/person-catalog";
import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Injectable } from "@nestjs/common";
import {
  GradeEvent,
  gradesAt,
  oracleAccounts,
  punditPools,
} from "./power-ranking.domain";
import { PowerRankingRepository } from "./power-ranking.repository";
import { LockedCrowd, PreseasonService } from "./preseason.service";

@Injectable()
export class PersonAchievementsService {
  constructor(
    private readonly repo: PowerRankingRepository,
    private readonly preseason: PreseasonService,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly teamRepo: TeamRepository,
  ) {}

  async forAccount(account: string): Promise<EarnedPersonAchievement[]> {
    const byTournament = new Map<string, GradeEvent[]>();
    for (const event of await this.repo.findEventsByAccount(account))
      byTournament.set(event.tournament, [
        ...(byTournament.get(event.tournament) ?? []),
        event,
      ]);
    if (byTournament.size === 0) return [];

    const record: PersonRecord = { pundit: [], oracle: [] };
    for (const tournament of await this.tournamentRepo.findManyByIds([
      ...byTournament.keys(),
    ])) {
      const locked = await this.preseason.locked(
        await this.preseason.field(tournament),
      );
      if (!locked) continue;
      const mine = gradesAt(byTournament.get(tournament.id) ?? [], locked.cutoff);
      const pools = punditPools(locked.teams, mine);
      for (let pool = 0; pool < pools; pool += 1)
        record.pundit.push({ at: locked.cutoff, tournament: tournament.id });
      if (await this.isOracle(tournament, locked, account))
        record.oracle.push({
          at: tournament.completedAt ? new Date(tournament.completedAt) : null,
          tournament: tournament.id,
        });
    }
    return personAchievements(record);
  }

  private async isOracle(
    tournament: HostedTournament,
    locked: LockedCrowd,
    account: string,
  ): Promise<boolean> {
    if (!tournament.completedAt) return false;
    const placements = new Map(
      (await this.teamRepo.findAllByTournament(tournament.id)).flatMap((team) =>
        team.outcome ? [[team._id.toString(), team.outcome.placement] as const] : [],
      ),
    );
    if (placements.size === 0) return false;
    return oracleAccounts(locked.teams.length, locked.grades, placements).includes(
      account,
    );
  }
}
