import { User } from "@core/decorators/user.decorator";
import { SkipGlobalThrottle } from "@core/guards/skip-global-throttle.decorator";
import { UserThrottlerGuard } from "@core/guards/user-throttler.guard";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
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
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import {
  AssignTeamsDto,
  DecideApplicationDto,
  LeaveTournamentDto,
  PhaseTransitionDto,
  ReplaceCoachDto,
  SeatAtRandomDto,
  SignUpDto,
  TournamentAccessDto,
  UpdateCoachDetailsDto,
  UpdateHostedTournamentSettingsDto,
  UpdateTeamDto,
  UpdateRulesDto,
} from "./hosted-tournament.dto";
import { HostedTournamentService } from "./hosted-tournament.service";
import { TournamentDeletionService } from "./tournament-deletion.service";
import { TournamentLifecycleService } from "./tournament-lifecycle.service";
import { AllowWhileCompleted } from "./tournament-open.guard";
import { AllowPrivate, GateOnly } from "./tournament-audience.guard";

@Controller("leagues/:leagueSlug/tournaments")
export class HostedTournamentController {
  constructor(
    private readonly tournamentService: HostedTournamentService,
    private readonly lifecycle: TournamentLifecycleService,
    private readonly deletion: TournamentDeletionService,
  ) {}

  @Get(":tournamentSlug")
  async getTournament(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
  ) {
    return this.tournamentService.getTournament(leagueSlug, tournamentSlug);
  }

  @Get(":tournamentSlug/info")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getTournamentInfo(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.getInfo(leagueSlug, tournamentSlug, sub);
  }

  @Get(":tournamentSlug/roles")
  @UseGuards(JwtAuthGuard)
  async getTournamentRoles(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.getRoles(leagueSlug, tournamentSlug, sub);
  }

  @Delete(":tournamentSlug")
  @UseGuards(JwtAuthGuard)
  async deleteTournament(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    await this.deletion.deleteTournament(leagueSlug, tournamentSlug, sub);
    return { message: "Tournament deleted" };
  }

  @Delete(":tournamentSlug/coaches/:coachId")
  @UseGuards(JwtAuthGuard)
  async removeParticipant(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("coachId") coachId: string,
    @User() sub: string,
  ) {
    return this.tournamentService.removeParticipant(
      leagueSlug,
      tournamentSlug,
      sub,
      coachId,
    );
  }

  @Get(":tournamentSlug/signup")
  @UseGuards(JwtAuthGuard)
  async getTournamentSignup(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.getSignup(leagueSlug, tournamentSlug, sub);
  }

  @Post(":tournamentSlug/signup")
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @SkipGlobalThrottle()
  @Throttle({ default: { ttl: 10 * 60_000, limit: 5 } })
  @HttpCode(HttpStatus.CREATED)
  async createTournamentSignup(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: SignUpDto,
    @Query("invite") invite?: string,
  ) {
    return this.tournamentService.createSignup(
      leagueSlug,
      tournamentSlug,
      sub,
      body,
      invite,
    );
  }

  @Delete(":tournamentSlug/signup")
  @UseGuards(JwtAuthGuard)
  async withdrawTournamentSignup(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.withdrawSignup(
      leagueSlug,
      tournamentSlug,
      sub,
    );
  }

  @Post(":tournamentSlug/access")
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @SkipGlobalThrottle()
  @Throttle({ default: { ttl: 10 * 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @AllowPrivate()
  @AllowWhileCompleted()
  async grantTournamentAccess(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: TournamentAccessDto,
  ) {
    return this.tournamentService.grantAccess(
      leagueSlug,
      tournamentSlug,
      sub,
      body.token,
    );
  }

  @Post(":tournamentSlug/signup/rejoin")
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @SkipGlobalThrottle()
  @Throttle({ default: { ttl: 10 * 60_000, limit: 5 } })
  @HttpCode(HttpStatus.OK)
  async rejoinTournament(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.requestRejoin(
      leagueSlug,
      tournamentSlug,
      sub,
    );
  }

  @Post(":tournamentSlug/my-team/leave")
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async leaveTournament(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: LeaveTournamentDto,
  ) {
    return this.tournamentService.leaveTournament(
      leagueSlug,
      tournamentSlug,
      sub,
      body.reason,
    );
  }

  @Post(":tournamentSlug/signup-token/rotate")
  @AllowWhileCompleted()
  @UseGuards(JwtAuthGuard)
  async rotateSignUpToken(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.rotateSignUpToken(
      leagueSlug,
      tournamentSlug,
      sub,
    );
  }

  @Post(":tournamentSlug/applications/seat-at-random")
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async seatAtRandom(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: SeatAtRandomDto,
  ) {
    return this.tournamentService.seatAtRandom(
      leagueSlug,
      tournamentSlug,
      sub,
      body,
    );
  }

  @Patch(":tournamentSlug/applications/:applicationId")
  @UseGuards(JwtAuthGuard)
  async decideTournamentApplication(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("applicationId") applicationId: string,
    @User() sub: string,
    @Body() body: DecideApplicationDto,
  ) {
    return this.tournamentService.decideApplication(
      leagueSlug,
      tournamentSlug,
      applicationId,
      sub,
      body,
    );
  }

  @Post(":tournamentSlug/teams/:teamSlug/replace-coach")
  @UseGuards(JwtAuthGuard)
  async replaceTeamCoach(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("teamSlug") teamSlug: string,
    @User() sub: string,
    @Body() body: ReplaceCoachDto,
  ) {
    return this.tournamentService.replaceCoach(
      leagueSlug,
      tournamentSlug,
      teamSlug,
      sub,
      body,
    );
  }

  @Get(":tournamentSlug/coaches")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getTournamentCoaches(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.getCoaches(leagueSlug, tournamentSlug, sub);
  }

  @Get(":tournamentSlug/coaches/discord")
  @UseGuards(JwtAuthGuard)
  async getCoachesDiscord(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.getCoachesDiscord(
      leagueSlug,
      tournamentSlug,
      sub,
    );
  }

  @Get(":tournamentSlug/coaches/:coachId")
  async getTournamentCoach(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("coachId") coachId: string,
  ) {
    return this.tournamentService.getCoach(leagueSlug, tournamentSlug, coachId);
  }

  @Patch(":tournamentSlug/coaches/:coachId")
  @UseGuards(JwtAuthGuard)
  async updateTournamentCoach(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("coachId") coachId: string,
    @User() sub: string,
    @Body() body: UpdateCoachDetailsDto,
  ) {
    return this.tournamentService.updateCoachDetails(
      leagueSlug,
      tournamentSlug,
      coachId,
      sub,
      body,
    );
  }

  @Patch(":tournamentSlug/teams")
  @UseGuards(JwtAuthGuard)
  async assignTournamentTeams(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: AssignTeamsDto,
  ) {
    return this.tournamentService.assignTeams(
      leagueSlug,
      tournamentSlug,
      sub,
      body.assignments,
    );
  }

  @Patch(":tournamentSlug/teams/:teamSlug")
  @UseGuards(JwtAuthGuard)
  async updateTournamentTeam(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("teamSlug") teamSlug: string,
    @User() sub: string,
    @Body() body: UpdateTeamDto,
  ) {
    return this.tournamentService.updateTeam(
      leagueSlug,
      tournamentSlug,
      teamSlug,
      sub,
      body,
    );
  }

  @Delete(":tournamentSlug/teams/:teamSlug/name-lock")
  @UseGuards(JwtAuthGuard)
  async unlockTeamName(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("teamSlug") teamSlug: string,
    @User() sub: string,
  ) {
    return this.tournamentService.unlockTeamName(
      leagueSlug,
      tournamentSlug,
      teamSlug,
      sub,
    );
  }

  @Get(":tournamentSlug/teams")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async listTeams(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.listTeams(leagueSlug, tournamentSlug, sub);
  }

  @Get(":tournamentSlug/teams/by-pool")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async listTeamsByPool(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.listTeamsByPool(
      leagueSlug,
      tournamentSlug,
      sub,
    );
  }

  @Get(":tournamentSlug/teams/:teamSlug/achievements")
  async getTeamAchievements(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("teamSlug") teamSlug: string,
  ) {
    return this.tournamentService.getTeamAchievements(
      leagueSlug,
      tournamentSlug,
      teamSlug,
    );
  }

  @Get(":tournamentSlug/teams/:teamSlug")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getTeam(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @Param("teamSlug") teamSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.getTeam(
      leagueSlug,
      tournamentSlug,
      teamSlug,
      sub,
    );
  }

  @Get(":tournamentSlug/standings")
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getStandings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.getStandings(leagueSlug, tournamentSlug, sub);
  }

  @Post(":tournamentSlug/my-team/completed")
  @UseGuards(JwtAuthGuard)
  @AllowWhileCompleted()
  async completeMySeason(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    await this.tournamentService.setMySeasonCompleted(
      leagueSlug,
      tournamentSlug,
      sub,
      true,
    );
    return { message: "Season marked completed" };
  }

  @Delete(":tournamentSlug/my-team/completed")
  @UseGuards(JwtAuthGuard)
  @AllowWhileCompleted()
  async reopenMySeason(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    await this.tournamentService.setMySeasonCompleted(
      leagueSlug,
      tournamentSlug,
      sub,
      false,
    );
    return { message: "Season reopened" };
  }

  @Get(":tournamentSlug/settings")
  @UseGuards(JwtAuthGuard)
  async getTournamentSettings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    const settings = await this.tournamentService.getSettings(
      leagueSlug,
      tournamentSlug,
      sub,
    );
    return {
      ...settings,
      deletion: await this.deletion.tournamentDeletion(
        leagueSlug,
        tournamentSlug,
        sub,
      ),
    };
  }

  @Get(":tournamentSlug/final-results")
  @UseGuards(JwtAuthGuard)
  async getFinalResults(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.tournamentService.getFinalResults(
      leagueSlug,
      tournamentSlug,
      sub,
    );
  }

  @Post(":tournamentSlug/phase")
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async transitionPhase(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: PhaseTransitionDto,
  ) {
    return this.lifecycle.transition(
      leagueSlug,
      tournamentSlug,
      sub,
      body.action,
      body.reason,
      body.visibility,
    );
  }

  @Patch(":tournamentSlug/settings")
  @UseGuards(JwtAuthGuard)
  @AllowWhileCompleted()
  async updateTournamentSettings(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: UpdateHostedTournamentSettingsDto,
  ) {
    return this.tournamentService.updateSettings(
      leagueSlug,
      tournamentSlug,
      sub,
      body,
    );
  }

  @Get(":tournamentSlug/rules")
  @GateOnly()
  async getTournamentRules(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
  ) {
    return this.tournamentService.getRules(leagueSlug, tournamentSlug);
  }

  @Get(":tournamentSlug/rules/page")
  async getTournamentRulesPage(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
  ) {
    return this.tournamentService.getRulesPage(leagueSlug, tournamentSlug);
  }

  @Put(":tournamentSlug/rules")
  @UseGuards(JwtAuthGuard)
  async updateTournamentRules(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
    @Body() body: UpdateRulesDto,
  ) {
    return this.tournamentService.updateRules(
      leagueSlug,
      tournamentSlug,
      sub,
      body.ruleSections,
      body.shown,
    );
  }
}
