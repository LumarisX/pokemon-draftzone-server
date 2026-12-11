import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import { Controller, Get, UseGuards } from "@nestjs/common";
import { LeaguesHomeService } from "./leagues-home.service";

@Controller("leagues-home")
@UseGuards(JwtAuthGuard)
export class LeaguesHomeController {
  constructor(private readonly leaguesHomeService: LeaguesHomeService) {}

  @Get()
  async getLeaguesHome(@User() sub: string) {
    return this.leaguesHomeService.getLeaguesHome(sub);
  }
}
