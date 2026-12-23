import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { CreatePoolDto, UpdatePoolRulesDto } from "./draft.dto";
import { DraftService } from "./draft.service";

@Controller([
  "leagues/:leagueSlug/tournaments/:tournamentSlug/pools",
  "leagues/:leagueSlug/tournaments/:tournamentSlug/drafts",
])
@UseGuards(JwtAuthGuard)
export class DraftPoolsController {
  constructor(private readonly draftService: DraftService) {}

  @Get()
  async list(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.draftService.listPools(leagueSlug, tournamentSlug, sub);
  }

  @Post()
  async create(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: CreatePoolDto,
  ) {
    return this.draftService.createPool(
      leagueSlug,
      tournamentSlug,
      sub,
      body,
    );
  }

  @Patch()
  async updateRules(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: UpdatePoolRulesDto,
  ) {
    return this.draftService.updatePoolRules(
      leagueSlug,
      tournamentSlug,
      sub,
      body,
    );
  }

  @Delete(":poolSlug")
  async remove(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("poolSlug") poolSlug: string,
    @User() sub: string,
  ) {
    return this.draftService.deletePool(
      leagueSlug,
      tournamentSlug,
      poolSlug,
      sub,
    );
  }
}
