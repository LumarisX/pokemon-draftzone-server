import { SeasonCrowd } from "@modules/achievement/domain/team-season";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { getRosterByRound } from "@modules/stage/domain/roster";
import { RosterContext, rosterContext } from "@modules/stage/domain/stage-axis";
import { StageRepository } from "@modules/stage/stage.repository";
import { PopulatedTeam, TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { Injectable } from "@nestjs/common";
import { crowdFor, gradesAt, preseasonCutoff } from "./power-ranking.domain";
import {
  PowerRankingRepository,
  StoredSnapshot,
} from "./power-ranking.repository";

export type RankingField = {
  tournament: HostedTournament;
  pools: { id: string; slug: string; name: string; open: boolean }[];
  teams: Map<string, PopulatedTeam>;
  context: RosterContext;
};

export type Preseason = { cutoff: Date | null; snapshot: StoredSnapshot | null };

export function seasonCrowd(snapshot: StoredSnapshot | null): SeasonCrowd | null {
  if (!snapshot) return null;
  const ranked = snapshot.teams.filter((team) => team.rank !== null);
  return {
    cutoff: snapshot.cutoff,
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
    return seasonCrowd(await this.snapshot(tournament));
  }

  async snapshot(tournament: HostedTournament): Promise<StoredSnapshot | null> {
    const stored = await this.repo.findSnapshot(tournament.id, "preseason");
    if (stored) return stored;
    const cutoff = await this.cutoff(tournament);
    if (!cutoff || cutoff.getTime() > Date.now()) return null;
    return (await this.preseason(await this.field(tournament))).snapshot;
  }

  async preseason(field: RankingField): Promise<Preseason> {
    const { tournament } = field;
    const stored = await this.repo.findSnapshot(tournament.id, "preseason");
    if (stored) return { cutoff: stored.cutoff, snapshot: stored };

    const cutoff = await this.cutoff(tournament);
    if (!cutoff || cutoff.getTime() > Date.now())
      return { cutoff, snapshot: null };

    const grades = gradesAt(
      await this.repo.findEventsUntil(tournament.id, cutoff),
      cutoff,
    );
    const crowd = crowdFor([...field.teams.keys()], grades);
    const snapshot: StoredSnapshot = {
      kind: "preseason",
      cutoff,
      takenAt: new Date(),
      teams: crowd.map((row) => {
        const team = field.teams.get(row.team)!;
        return {
          ...row,
          pool: team.draftId!.toString(),
          roster: getRosterByRound(team, field.context, 0).map(
            (pokemon) => pokemon.id,
          ),
        };
      }),
    };
    const inserted = await this.repo.insertSnapshot(tournament.id, snapshot);
    if (inserted) return { cutoff, snapshot };
    const winner = await this.repo.findSnapshot(tournament.id, "preseason");
    return { cutoff, snapshot: winner };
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
    return preseasonCutoff(await this.firstResultAt(tournament));
  }
}
