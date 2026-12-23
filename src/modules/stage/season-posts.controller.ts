import { User } from "@core/decorators/user.decorator";
import { JwtAuthGuard } from "@modules/auth/jwt-auth.guard";
import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { SeasonPostsService } from "./season-posts.service";

@Controller("leagues/:leagueSlug/tournaments/:tournamentSlug/discord")
@UseGuards(JwtAuthGuard)
export class SeasonPostsController {
  constructor(private readonly posts: SeasonPostsService) {}

  @Post("round-post")
  @HttpCode(HttpStatus.OK)
  async postRoundAgain(
    @Param("leagueSlug") leagueSlug: string,
    @Param("tournamentSlug") tournamentSlug: string,
    @User() sub: string,
  ) {
    return this.posts.postRoundAgain(leagueSlug, tournamentSlug, sub);
  }
}
