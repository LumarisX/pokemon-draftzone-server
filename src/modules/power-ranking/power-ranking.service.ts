import { TransactionRunner } from "@core/database/transaction-runner";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { getName } from "@modules/data/domain/pokedex";
import {
  DraftRepository,
  PopulatedTournament,
} from "@modules/draft/draft.repository";
import { getTeamCoverage } from "@modules/matchup/domain/coverage";
import { getTeamMoves } from "@modules/matchup/domain/movechart";
import { summarizeTeam } from "@modules/matchup/domain/summary";
import { getTeamTypechart } from "@modules/matchup/domain/typechart";
import { PDZPokemon } from "@modules/pokemon/pokemon.domain";
import { getLatestRoster } from "@modules/stage/domain/roster";
import { RosterContext } from "@modules/stage/domain/stage-axis";
import { PopulatedTeam } from "@modules/team/team.repository";
import { tierListScorer } from "@modules/tier-list/tier-list.domain";
import { seatsOnTeam } from "@modules/tournament/membership";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { displayNameOrFallback } from "@modules/user/user.identity";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import { BallotInputDto } from "./power-ranking.dto";
import {
  BallotGrade,
  CountedGrade,
  crowdFor,
  gradeChanges,
  normalizeFactors,
} from "./power-ranking.domain";
import {
  PowerRankingRepository,
  StoredBallot,
} from "./power-ranking.repository";
import { PreseasonService, RankingField as Field } from "./preseason.service";

function isOwnTeam(team: PopulatedTeam, account: string | undefined) {
  return seatsOnTeam(team, account).length > 0;
}

function rosterIds(team: PopulatedTeam, context: RosterContext): string[] {
  return getLatestRoster(team, context).map((pokemon) => pokemon.id);
}

function teamViews(field: Field, sub: string | undefined) {
  return [...field.teams.values()].map((team) => ({
    id: team._id.toString(),
    slug: team.slug,
    name: team.teamName,
    logo: team.logo ?? null,
    coach: team.primaryCoach?.name ?? null,
    pool: team.draftId!.toString(),
    own: isOwnTeam(team, sub),
    roster: getLatestRoster(team, field.context).map((pokemon) => ({
      id: pokemon.id,
      name: getName(pokemon.id),
    })),
  }));
}

function liveGrades(field: Field, ballots: StoredBallot[]): CountedGrade[] {
  return ballots.flatMap((ballot) =>
    ballot.grades.flatMap((grade) => {
      const team = field.teams.get(grade.team);
      if (!team || grade.grade === null) return [];
      return [
        {
          account: ballot.account,
          team: grade.team,
          grade: grade.grade,
          factors: grade.factors,
          own: isOwnTeam(team, ballot.account),
        },
      ];
    }),
  );
}

@Injectable()
export class PowerRankingService {
  constructor(
    private readonly repo: PowerRankingRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly draftRepo: DraftRepository,
    private readonly preseason: PreseasonService,
    private readonly transactions: TransactionRunner,
    private readonly users: UserService,
  ) {}

  async getRankings(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    return this.view(await this.preseason.field(tournament), sub);
  }

  async saveBallot(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    input: BallotInputDto,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const field = await this.preseason.field(tournament);
    await this.assertOpen(field);
    const next = this.validGrades(field, input);
    await this.applyBallot(field, sub, next);
    return this.view(field, sub);
  }

  async deleteBallot(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const field = await this.preseason.field(tournament);
    await this.assertOpen(field);
    await this.applyBallot(field, sub, []);
    return this.view(field, sub);
  }

  async getBallot(
    leagueSlug: string,
    tournamentSlug: string,
    profileId: string,
    viewer: string | undefined,
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const card = await this.users.findPublicCard(profileId);
    const isYou = viewer !== undefined && viewer === card.accountId;
    const visible = isYou || !card.privateProfile;
    const field = await this.preseason.field(tournament);
    const ballot = visible
      ? await this.repo.findBallot(tournament.id, card.accountId)
      : null;
    const grades =
      ballot?.grades.filter((grade) => field.teams.has(grade.team)) ?? [];

    return {
      profileId: card.profileId,
      displayName: displayNameOrFallback(card.displayName, card.username),
      isYou,
      private: card.privateProfile,
      pools: field.pools,
      teams: visible ? teamViews(field, viewer) : [],
      ballot:
        ballot && grades.length
          ? { grades, updatedAt: ballot.updatedAt }
          : null,
    };
  }

  async getAnalysis(leagueSlug: string, tournamentSlug: string, teamId: string) {
    const tournament: PopulatedTournament = await this.draftRepo.findTournament(
      leagueSlug,
      tournamentSlug,
    );
    const field = await this.preseason.field(tournament);
    const team = field.teams.get(teamId);
    if (!team)
      throw new PDZError(ErrorCodes.TOURNAMENT.RANKING_TEAM_NOT_GRADABLE, {
        teamId,
      });

    const ruleset = tournament.tierList.ruleset;
    const pokemon = getLatestRoster(team, field.context).map(
      (entry) =>
        new PDZPokemon(
          {
            id: entry.id,
            bannedAbilities: tournament.tierList.bannedAbilitiesFor(entry.id),
          },
          ruleset,
        ),
    );
    return {
      team: teamId,
      summary: summarizeTeam(
        pokemon,
        undefined,
        undefined,
        tierListScorer(tournament.tierList),
      ),
      typechart: getTeamTypechart(pokemon),
      movechart: await getTeamMoves(pokemon),
      coverage: await getTeamCoverage(pokemon),
    };
  }

  private async assertOpen(field: Field): Promise<void> {
    if (await this.preseason.cutoff(field.tournament))
      throw new PDZError(ErrorCodes.TOURNAMENT.RANKINGS_LOCKED);
  }

  private validGrades(field: Field, input: BallotInputDto): BallotGrade[] {
    const byTeam = new Map<string, BallotGrade>();
    input.grades.forEach((grade, index) => {
      const team = field.teams.get(grade.team);
      if (!team)
        throw new PDZError(ErrorCodes.TOURNAMENT.RANKING_TEAM_NOT_GRADABLE, {
          teamId: grade.team,
        });
      byTeam.set(grade.team, {
        team: grade.team,
        pool: team.draftId!.toString(),
        grade: grade.grade ?? null,
        order: grade.order ?? index,
        factors: normalizeFactors(grade.factors),
        note: grade.note?.trim() || undefined,
      });
    });
    return [...byTeam.values()].filter(
      (grade) => grade.grade !== null || grade.factors || grade.note,
    );
  }

  private async applyBallot(
    field: Field,
    account: string,
    next: BallotGrade[],
  ): Promise<void> {
    const tournamentId = field.tournament.id;
    const previous =
      (await this.repo.findBallot(tournamentId, account))?.grades ?? [];
    const at = new Date();
    const events = gradeChanges(previous, next).map((change) => {
      const team = field.teams.get(change.team);
      return {
        ...change,
        account,
        own: team ? isOwnTeam(team, account) : false,
        roster: team ? rosterIds(team, field.context) : [],
        at,
      };
    });

    await this.transactions.run(async () => {
      if (next.length) await this.repo.saveBallot(tournamentId, account, next);
      else await this.repo.deleteBallot(tournamentId, account);
      await this.repo.appendEvents(tournamentId, events);
    });
  }

  private async view(field: Field, sub: string | undefined) {
    const [ballots, locked] = await Promise.all([
      this.repo.findBallots(field.tournament.id),
      this.preseason.locked(field),
    ]);
    const mine = sub ? ballots.find((ballot) => ballot.account === sub) : null;

    return {
      pools: field.pools,
      teams: teamViews(field, sub),
      crowd: crowdFor(
        [...field.teams.keys()],
        locked ? locked.grades : liveGrades(field, ballots),
      ),
      lockedAt: locked?.cutoff ?? null,
      ballot: mine
        ? {
            grades: mine.grades.filter((grade) => field.teams.has(grade.team)),
            updatedAt: mine.updatedAt,
          }
        : null,
    };
  }
}
