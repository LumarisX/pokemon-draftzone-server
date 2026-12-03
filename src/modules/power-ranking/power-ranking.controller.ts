import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { BallotInputDto } from "./power-ranking.dto";
import { PowerRankingService } from "./power-ranking.service";

@Controller("leagues/:leagueSlug/tournaments/:tournamentSlug/power-rankings")
export class PowerRankingController {
  constructor(private readonly rankings: PowerRankingService) {}

  @Get()
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getRankings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.rankings.getRankings(leagueSlug, tournamentSlug, sub);
  }

  @Get("ballots/:profileId")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  async getBallot(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("profileId") profileId: string,
    @User() viewer: string | undefined,
  ) {
    return this.rankings.getBallot(
      leagueSlug,
      tournamentSlug,
      profileId,
      viewer,
    );
  }

  @Get("teams/:teamId/analysis")
  async getAnalysis(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("teamId") teamId: string,
  ) {
    return this.rankings.getAnalysis(leagueSlug, tournamentSlug, teamId);
  }

  @Put("ballot")
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  async saveBallot(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: BallotInputDto,
  ) {
    return this.rankings.saveBallot(leagueSlug, tournamentSlug, sub, body);
  }

  @Delete("ballot")
  @UseGuards(JwtAuthGuard)
  async deleteBallot(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.rankings.deleteBallot(leagueSlug, tournamentSlug, sub);
  }
}
