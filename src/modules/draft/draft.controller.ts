import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  DraftDto,
  SetCurrentPickDto,
  SetDraftOrderDto,
  SetDraftStateDto,
  SetDraftTimerDto,
  SetPicksDto,
  SetBankDto,
  SetClockTimezoneDto,
  SetTimeLeftDto,
  SetRoundPickDto,
  SetSkipCountDto,
  UpdateDraftSettingsDto,
} from "./draft.dto";
import { DraftService } from "./draft.service";

@Controller([
  "leagues/:leagueSlug/tournaments/:tournamentSlug/pools/:poolSlug",
  "leagues/:leagueSlug/tournaments/:tournamentSlug/drafts/:poolSlug",
])
@UseGuards(JwtAuthGuard)
export class DraftController {
  constructor(private readonly draftService: DraftService) {}

  @Get()
  @OptionalAuth()
  async getDetails(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.draftService.getDetails(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }

  @Get("teams")
  @OptionalAuth()
  async getTeams(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string | undefined,
    @Query("stageSlug") stageSlug?: string,
  ) {
    return this.draftService.getTeams(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      stageSlug,
    );
  }

  @Get("picks")
  @OptionalAuth()
  async getPicks(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.draftService.getPicks(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }

  @Get("order")
  @OptionalAuth()
  async getOrder(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.draftService.getOrder(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }

  @Get("power-rankings")
  @OptionalAuth()
  async getPowerRankings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.draftService.getPowerRankings(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }

  @Post("teams/:teamId/draft")
  async draftPick(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @User() sub: string,
    @Body() body: DraftDto,
  ) {
    return this.draftService.draftPick(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      sub,
      body,
    );
  }

  @Post("teams/:teamId/draft/rounds/:round")
  async setRoundPick(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @Param("round", ParseIntPipe) round: number,
    @User() sub: string,
    @Body() body: SetRoundPickDto,
  ) {
    return this.draftService.setRoundPick(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      round,
      sub,
      body,
    );
  }

  @Post("teams/:teamId/skips")
  async setSkipCount(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @User() sub: string,
    @Body() body: SetSkipCountDto,
  ) {
    return this.draftService.setSkipCount(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      sub,
      body,
    );
  }

  @Post("teams/:teamId/clock-timezone")
  async setClockTimezone(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @User() sub: string,
    @Body() body: SetClockTimezoneDto,
  ) {
    return this.draftService.setClockTimezone(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      sub,
      body,
    );
  }

  @Post("teams/:teamId/bank")
  async setBank(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @User() sub: string,
    @Body() body: SetBankDto,
  ) {
    return this.draftService.setBank(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      sub,
      body,
    );
  }

  @Post("clock/time-left")
  async setTimeLeft(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
    @Body() body: SetTimeLeftDto,
  ) {
    return this.draftService.setTimeLeft(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      body,
    );
  }

  @Post("teams/:teamId/picks")
  async setPicks(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @User() sub: string,
    @Body() body: SetPicksDto,
  ) {
    return this.draftService.setPicks(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      sub,
      body,
    );
  }

  @Post("state")
  async setState(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
    @Body() body: SetDraftStateDto,
  ) {
    return this.draftService.setState(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      body,
    );
  }

  @Post("timer")
  async setTimer(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
    @Body() body: SetDraftTimerDto,
  ) {
    return this.draftService.setTimerMode(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      body,
    );
  }

  @Post("settings")
  async updateSettings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
    @Body() body: UpdateDraftSettingsDto,
  ) {
    return this.draftService.updateSettings(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      body,
    );
  }

  @Post("settings/test-message")
  async sendTestMessage(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
  ) {
    return this.draftService.sendTestMessage(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }

  @Post("order")
  async setOrder(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
    @Body() body: SetDraftOrderDto,
  ) {
    return this.draftService.setOrder(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      body,
    );
  }

  @Post("order/draw")
  async drawOrder(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
  ) {
    return this.draftService.drawOrder(leagueSlug, tournamentSlug, poolSlug, sub);
  }

  @Post("current-pick")
  async setCurrentPick(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
    @Body() body: SetCurrentPickDto,
  ) {
    return this.draftService.setCurrentPick(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
      body,
    );
  }

  @Delete("teams/:teamId/draft/:pokemonId")
  async removeDraftPick(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @Param("teamId") teamId: string,
    @Param("pokemonId") pokemonId: string,
    @User() sub: string,
  ) {
    return this.draftService.removeDraftPick(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      teamId,
      sub,
      pokemonId,
    );
  }

  @Post("skip")
  async skipPick(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
  ) {
    return this.draftService.skipPick(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }
}
