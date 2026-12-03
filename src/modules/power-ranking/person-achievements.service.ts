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
import {
  PowerRankingRepository,
  StoredSnapshot,
} from "./power-ranking.repository";
import { PreseasonService } from "./preseason.service";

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
      const snapshot = await this.preseason.snapshot(tournament);
      if (!snapshot) continue;
      const mine = gradesAt(byTournament.get(tournament.id) ?? [], snapshot.cutoff);
      const pools = punditPools(snapshot.teams, mine);
      for (let pool = 0; pool < pools; pool += 1)
        record.pundit.push({ at: snapshot.cutoff, tournament: tournament.id });
      if (await this.isOracle(tournament, snapshot, account))
        record.oracle.push({
          at: tournament.completedAt ? new Date(tournament.completedAt) : null,
          tournament: tournament.id,
        });
    }
    return personAchievements(record);
  }

  private async isOracle(
    tournament: HostedTournament,
    snapshot: StoredSnapshot,
    account: string,
  ): Promise<boolean> {
    if (!tournament.completedAt) return false;
    const placements = new Map(
      (await this.teamRepo.findAllByTournament(tournament.id)).flatMap((team) =>
        team.outcome ? [[team._id.toString(), team.outcome.placement] as const] : [],
      ),
    );
    if (placements.size === 0) return false;
    const grades = gradesAt(
      await this.repo.findEventsUntil(tournament.id, snapshot.cutoff),
      snapshot.cutoff,
    );
    return oracleAccounts(snapshot.teams.length, grades, placements).includes(
      account,
    );
  }
}
