import { SeasonCrowd } from "@modules/achievement/domain/team-season";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { RosterContext, rosterContext } from "@modules/stage/domain/stage-axis";
import { StageRepository } from "@modules/stage/stage.repository";
import { PopulatedTeam, TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Injectable } from "@nestjs/common";
import {
  CountedGrade,
  crowdFor,
  gradesAt,
  MIN_BALLOTS,
  preseasonCutoff,
  rankCrowd,
  TeamCrowd,
} from "./power-ranking.domain";
import { PowerRankingRepository } from "./power-ranking.repository";

export type RankingField = {
  tournament: HostedTournament;
  pools: { id: string; slug: string; name: string; open: boolean }[];
  teams: Map<string, PopulatedTeam>;
  context: RosterContext;
};

export type LockedCrowd = {
  cutoff: Date;
  grades: CountedGrade[];
  teams: (TeamCrowd & { pool: string })[];
};

export function seasonCrowd(locked: LockedCrowd | null): SeasonCrowd | null {
  if (!locked) return null;
  const ranked = rankCrowd(locked.teams, MIN_BALLOTS).filter(
    (team) => team.rank !== null,
  );
  return {
    cutoff: locked.cutoff,
    teams: new Map(
      ranked.map((team) => [team.team, { rank: team.rank!, of: ranked.length }]),
    ),
  };
}

@Injectable()
export class PreseasonService {
  constructor(
    private readonly repo: PowerRankingRepository,
    private readonly draftRepo: DraftRepository,
    private readonly teamRepo: TeamRepository,
    private readonly stageRepo: StageRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
  ) {}

  async field(tournament: HostedTournament): Promise<RankingField> {
    const [drafts, teams] = await Promise.all([
      this.draftRepo.findAllByTournament(tournament.id),
      this.teamRepo.findAllByTournament(tournament.id),
    ]);
    const pools = drafts.map((draft) => ({
      id: draft._id.toString(),
      slug: draft.slug,
      name: draft.name,
      open: draft.status === "COMPLETED",
    }));
    const open = new Set(pools.filter((pool) => pool.open).map((pool) => pool.id));
    return {
      tournament,
      pools,
      context: rosterContext(tournament),
      teams: new Map(
        teams
          .filter((team) => team.draftId && open.has(team.draftId.toString()))
          .map((team) => [team._id.toString(), team]),
      ),
    };
  }

  async crowd(tournament: HostedTournament): Promise<SeasonCrowd | null> {
    return seasonCrowd(await this.locked(await this.field(tournament)));
  }

  async locked(field: RankingField): Promise<LockedCrowd | null> {
    const cutoff = await this.cutoff(field.tournament);
    if (!cutoff) return null;
    const grades = gradesAt(
      await this.repo.findEventsUntil(field.tournament.id, cutoff),
      cutoff,
    ).filter((grade) => field.teams.has(grade.team));
    return {
      cutoff,
      grades,
      teams: crowdFor([...field.teams.keys()], grades).map((row) => ({
        ...row,
        pool: field.teams.get(row.team)!.draftId!.toString(),
      })),
    };
  }

  async firstResultAt(tournament: HostedTournament): Promise<Date | null> {
    const stamped = await this.tournamentRepo.findFirstResultAt(tournament.id);
    if (stamped) return stamped;
    return this.matchupRepo.firstResultAt(
      (await this.stageRepo.findAllByTournament(tournament.id)).map(
        (stage) => stage._id,
      ),
    );
  }

  async cutoff(tournament: HostedTournament): Promise<Date | null> {
    const cutoff = preseasonCutoff(await this.firstResultAt(tournament));
    return cutoff && cutoff.getTime() <= Date.now() ? cutoff : null;
  }
}
