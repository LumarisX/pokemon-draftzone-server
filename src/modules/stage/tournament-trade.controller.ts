import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { MakeTradeDto, UpdateTradeDto } from "./stage.dto";
import { TournamentTradeService } from "./tournament-trade.service";

@Controller("leagues/:leagueSlug/tournaments/:tournamentSlug/trades")
export class TournamentTradeController {
  constructor(private readonly tradeService: TournamentTradeService) {}

  @Get()
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getTrades(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Query("teamSlug") teamSlug?: string | string[],
    @User() sub?: string,
  ) {
    return this.tradeService.getTrades(
      leagueSlug,
      tournamentSlug,
      teamSlug,
      sub,
    );
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async createTrade(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: MakeTradeDto,
  ) {
    return this.tradeService.createTrade(
      leagueSlug,
      tournamentSlug,
      sub,
      body,
    );
  }

  @Patch(":tradeId")
  @UseGuards(JwtAuthGuard)
  async updateTrade(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("tradeId") tradeId: string,
    @User() sub: string,
    @Body() body: UpdateTradeDto,
  ) {
    return this.tradeService.updateTrade(
      leagueSlug,
      tournamentSlug,
      tradeId,
      sub,
      body,
    );
  }

  @Post(":tradeId/accept")
  @UseGuards(JwtAuthGuard)
  async acceptTrade(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("tradeId") tradeId: string,
    @User() sub: string,
  ) {
    return this.tradeService.answerTrade(
      leagueSlug,
      tournamentSlug,
      tradeId,
      sub,
      true,
    );
  }

  @Post(":tradeId/decline")
  @UseGuards(JwtAuthGuard)
  async declineTrade(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("tradeId") tradeId: string,
    @User() sub: string,
  ) {
    return this.tradeService.answerTrade(
      leagueSlug,
      tournamentSlug,
      tradeId,
      sub,
      false,
    );
  }

  @Delete(":tradeId")
  @UseGuards(JwtAuthGuard)
  async withdrawTrade(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("tradeId") tradeId: string,
    @User() sub: string,
  ) {
    return this.tradeService.withdrawTrade(
      leagueSlug,
      tournamentSlug,
      tradeId,
      sub,
    );
  }
}
