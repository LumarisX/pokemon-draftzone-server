import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { PlannerService } from "./planner.service";
import { PlannerQueryDto } from "./planner-query.dto";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { User } from "@core/decorators/user.decorator";
import { getRuleset } from "@core/data/rulesets/rulesets";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
import { PDZPokemon } from "@modules/pokemon/pokemon.domain";
import { TierListAccessService } from "@modules/tier-list/tier-list-access.service";
import { ID } from "@pkmn/data";
import { getTeamTypechart } from "@modules/matchup/domain/typechart";
import { summarizeTeam } from "@modules/matchup/domain/summary";
import { getTeamMoves } from "@modules/matchup/domain/movechart";
import { getTeamCoverage } from "@modules/matchup/domain/coverage";

@Controller("planner")
export class PlannerController {
  constructor(
    private readonly plannerService: PlannerService,
    private readonly tierListAccess: TierListAccessService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @OptionalAuth()
  async getPlanner(
    @Query() query: PlannerQueryDto,
    @User() sub: string | undefined,
  ) {
    const ids = query.team
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    if (ids.length < 1 || ids.length > 20) {
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, {
        reason: "A plan needs between 1 and 20 Pokémon.",
      });
    }
    const ruleset = getRuleset(query.ruleset);
    const tierList = await this.tierListFor(query, sub);
    const team = ids.map(
      (id) =>
        new PDZPokemon(
          { id: id as ID, bannedAbilities: tierList?.bannedAbilitiesFor(id) },
          ruleset,
        ),
    );
    const summary = summarizeTeam(team);
    return {
      typechart: getTeamTypechart(team),
      recommended: [],
      summary: summary,
      movechart: await getTeamMoves(team),
      coverage: await getTeamCoverage(team),
    };
  }

  private async tierListFor(
    { league, tournament, tierList }: PlannerQueryDto,
    sub: string | undefined,
  ) {
    if (league && tournament)
      return (
        await this.tierListAccess.resolveForTournament(league, tournament, sub)
      ).tierList;
    if (tierList)
      return (await this.tierListAccess.resolve(tierList, sub, "view")).tierList;
    return undefined;
  }
}
