import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import {
  AcceptOrganizerInviteDto,
  CreateOrganizerInviteDto,
  OrganizerInviteTokenDto,
  OrganizerNameDto,
} from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.dto";
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { LeagueOrganizerService } from "./league-organizer.service";

@Controller("leagues/:leagueSlug")
@UseGuards(JwtAuthGuard)
export class LeagueOrganizerController {
  constructor(private readonly organizerService: LeagueOrganizerService) {}

  @Get("organizers")
  async getOrganizers(
    @Param("leagueSlug") leagueSlug: string,
    @User() sub: string,
  ) {
    return this.organizerService.getOrganizers(leagueSlug, sub);
  }

  @Delete("organizers/:organizerSub")
  async removeOrganizer(
    @Param("leagueSlug") leagueSlug: string,
    @Param("organizerSub") organizerSub: string,
    @User() sub: string,
  ) {
    return this.organizerService.removeOrganizer(leagueSlug, sub, organizerSub);
  }

  @Patch("organizers/:organizerSub/name")
  async renameOrganizer(
    @Param("leagueSlug") leagueSlug: string,
    @Param("organizerSub") organizerSub: string,
    @User() sub: string,
    @Body() body: OrganizerNameDto,
  ) {
    return this.organizerService.renameOrganizer(
      leagueSlug,
      sub,
      organizerSub,
      body.name,
    );
  }

  @Post("organizers/invites")
  async createInvite(
    @Param("leagueSlug") leagueSlug: string,
    @User() sub: string,
    @Body() body: CreateOrganizerInviteDto,
  ) {
    return this.organizerService.createInvite(leagueSlug, sub, body.name);
  }

  @Delete("organizers/invites/:inviteId")
  async revokeInvite(
    @Param("leagueSlug") leagueSlug: string,
    @Param("inviteId") inviteId: string,
    @User() sub: string,
  ) {
    return this.organizerService.revokeInvite(leagueSlug, sub, inviteId);
  }

  @Post("organizer-invites/preview")
  @HttpCode(HttpStatus.OK)
  async previewInvite(
    @Param("leagueSlug") leagueSlug: string,
    @User() sub: string,
    @Body() body: OrganizerInviteTokenDto,
  ) {
    return this.organizerService.previewInvite(leagueSlug, sub, body.token);
  }

  @Post("organizer-invites/accept")
  @HttpCode(HttpStatus.OK)
  async acceptInvite(
    @Param("leagueSlug") leagueSlug: string,
    @User() sub: string,
    @Body() body: AcceptOrganizerInviteDto,
  ) {
    return this.organizerService.acceptInvite(
      leagueSlug,
      sub,
      body.token,
      body.name,
    );
  }
}
