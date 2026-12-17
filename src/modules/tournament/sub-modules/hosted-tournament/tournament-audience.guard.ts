import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { leagueRole } from "@modules/league/league-access";
import { ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "@nestjs/passport";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { TournamentAudienceService } from "./tournament-audience.service";
import { viewVerdict } from "./tournament-visibility";

type AudienceRequest = {
  params?: Record<string, string | undefined>;
  user?: { sub?: string } | null;
};

const ALLOW_PRIVATE = "tournament:allowPrivate";

export const AllowPrivate = () => SetMetadata(ALLOW_PRIVATE, true);

const GATE_ONLY = "tournament:gateOnly";

export const GateOnly = () => SetMetadata(GATE_ONLY, true);

@Injectable()
export class TournamentAudienceGuard extends AuthGuard("jwt") {
  constructor(
    private readonly reflector: Reflector,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly audiences: TournamentAudienceService,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;

    const request = context.switchToHttp().getRequest<AudienceRequest>();
    const leagueSlug = request.params?.["leagueSlug"];
    const tournamentSlug = request.params?.["tournamentSlug"];
    if (!leagueSlug || !tournamentSlug) return true;

    const gateOnly = this.reflector.getAllAndOverride<boolean | undefined>(
      GATE_ONLY,
      [context.getHandler(), context.getClass()],
    );
    const audience = await this.tournamentRepo.findGatedAudience(
      leagueSlug,
      tournamentSlug,
      { gateOnly: gateOnly === true },
    );
    if (!audience) return true;

    try {
      await super.canActivate(context);
    } catch {
      request.user = null;
    }
    const sub = request.user?.sub;
    const organizer = !!leagueRole(audience.league, sub);
    const exempt = this.reflector.getAllAndOverride<boolean | undefined>(
      ALLOW_PRIVATE,
      [context.getHandler(), context.getClass()],
    );

    const verdict = viewVerdict(audience, {
      organizer,
      member:
        !!exempt ||
        (audience.visibility === "private" &&
          (await this.audiences.isMember(
            audience.tournamentId,
            audience.viewers,
            sub,
          ))),
    });
    if (verdict === "allowed") return true;
    if (verdict === "hidden")
      throw new PDZError(ErrorCodes.TOURNAMENT.NOT_FOUND, { tournamentSlug });
    throw new PDZError(ErrorCodes.TOURNAMENT.PRIVATE, {
      tournamentName: audience.tournamentName,
      leagueName: audience.leagueName,
      leagueSlug,
    });
  }

  handleRequest<TUser>(_err: unknown, user: TUser): TUser | null {
    return user || null;
  }
}
