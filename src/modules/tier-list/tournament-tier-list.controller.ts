import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  AttachTierListDto,
  CopyForTournamentDto,
  SwapPreviewDto,
  TournamentTierListSettingsDto,
  UpdateTournamentTierListDto,
} from "./tournament-tier-list.dto";
import { TierListService } from "./tier-list.service";
import { TournamentTierListService } from "./tournament-tier-list.service";

@Controller("leagues/:leagueSlug/tournaments/:tournamentSlug/tier-list")
@UseGuards(JwtAuthGuard)
export class TournamentTierListController {
  constructor(
    private readonly service: TournamentTierListService,
    private readonly tierLists: TierListService,
  ) {}

  @Get()
  @OptionalAuth()
  async tierList(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
    @Query("edit") edit?: string,
  ) {
    return this.tierLists.getForTournament(
      leagueSlug,
      tournamentSlug,
      sub,
      edit === "true",
    );
  }

  @Patch()
  async update(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: UpdateTournamentTierListDto,
  ) {
    return this.service.update(leagueSlug, tournamentSlug, sub, body);
  }

  @Get("settings")
  @OptionalAuth()
  async settings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tierLists.settingsForTournament(leagueSlug, tournamentSlug, sub);
  }

  @Patch("settings")
  async updateSettings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: TournamentTierListSettingsDto,
  ) {
    return this.service.updateSettings(leagueSlug, tournamentSlug, sub, body);
  }

  @Get("legality")
  @OptionalAuth()
  async legality(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tierLists.legalityForTournament(leagueSlug, tournamentSlug, sub);
  }

  @Get("export")
  @OptionalAuth()
  async export(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tierLists.exportForTournament(leagueSlug, tournamentSlug, sub);
  }

  @Get("preview")
  async preview(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Query() query: SwapPreviewDto,
  ) {
    return this.service.preview(
      leagueSlug,
      tournamentSlug,
      sub,
      query.from,
      query.version,
    );
  }

  @Post("attach")
  async attach(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: AttachTierListDto,
  ) {
    return this.service.attach(leagueSlug, tournamentSlug, sub, body);
  }

  @Post("copy")
  async copy(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: CopyForTournamentDto,
  ) {
    return this.service.copy(leagueSlug, tournamentSlug, sub, body);
  }
}
