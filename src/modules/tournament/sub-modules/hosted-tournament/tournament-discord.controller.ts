import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { DiscordCallbackDto } from "@modules/user/user.dto";
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { DiscordTestMessageDto } from "./hosted-tournament.dto";
import { TournamentDiscordService } from "./tournament-discord.service";

@Controller("leagues/:leagueSlug/tournaments/:tournamentSlug/discord")
@UseGuards(JwtAuthGuard)
export class TournamentDiscordController {
  constructor(private readonly discordLink: TournamentDiscordService) {}

  @Post("server-link")
  @HttpCode(HttpStatus.OK)
  async startServerLink(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.discordLink.startServerLink(leagueSlug, tournamentSlug, sub);
  }

  @Get("targets")
  async targets(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.discordLink.targets(leagueSlug, tournamentSlug, sub);
  }

  @Post("test-message")
  @HttpCode(HttpStatus.OK)
  async sendTestMessage(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: DiscordTestMessageDto,
  ) {
    return this.discordLink.sendTestMessage(
      leagueSlug,
      tournamentSlug,
      sub,
      body?.channel,
    );
  }

  @Delete("link")
  async unlink(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.discordLink.unlink(leagueSlug, tournamentSlug, sub);
  }
}

@Controller("discord/server-link")
@UseGuards(JwtAuthGuard)
export class DiscordServerLinkController {
  constructor(private readonly discordLink: TournamentDiscordService) {}

  @Post("callback")
  @HttpCode(HttpStatus.OK)
  async complete(@User() sub: string, @Body() body: DiscordCallbackDto) {
    return this.discordLink.completeServerLink(sub, body.code, body.state);
  }
}
