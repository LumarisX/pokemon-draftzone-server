import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { OptionalAuth } from "@modules/auth/optional-auth.decorator";
import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import { HallOfFameService } from "./hall-of-fame.service";

@Controller("leagues/:leagueSlug/hall-of-fame")
export class HallOfFameController {
  constructor(private readonly hallOfFame: HallOfFameService) {}

  @Get()
  @OptionalAuth()
  @UseGuards(JwtAuthGuard)
  async getHallOfFame(
    @Param("leagueSlug") leagueSlug: string,
    @User() sub: string | undefined,
  ) {
    return this.hallOfFame.getHallOfFame(leagueSlug, sub);
  }
}
