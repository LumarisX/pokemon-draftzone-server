import { ErrorCodes } from "@core/pdz-error-codes";
import { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "@nestjs/passport";
import {
  HostedTournamentRepository,
  TournamentAudience,
} from "./hosted-tournament.repository";
import { TournamentAudienceGuard } from "./tournament-audience.guard";
import { TournamentAudienceService } from "./tournament-audience.service";

const params = { leagueSlug: "league", tournamentSlug: "cup" };

function audience(
  overrides: Partial<TournamentAudience> = {},
): TournamentAudience {
  return {
    league: { owner: "owner", organizers: [{ sub: "organizer" }] },
    leagueName: "Spring League",
    tournamentId: "tournament-1",
    tournamentName: "Spring Cup",
    phase: "setup",
    visibility: "public",
    viewers: [],
    ...overrides,
  };
}

function contextFor(request: object): ExecutionContext {
  return {
    getType: () => "http",
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe("TournamentAudienceGuard", () => {
  let findGatedAudience: jest.Mock;
  let isMember: jest.Mock;
  let exempt: boolean;
  let guard: TournamentAudienceGuard;
  let authenticate: jest.SpyInstance;
  let signedIn: string | null;

  beforeEach(() => {
    findGatedAudience = jest.fn().mockResolvedValue(audience());
    isMember = jest.fn(
      async (_id: string, viewers: readonly string[], sub?: string) =>
        !!sub && (viewers.includes(sub) || sub === "coach" || sub === "applicant"),
    );
    exempt = false;
    signedIn = null;
    authenticate = jest
      .spyOn(AuthGuard("jwt").prototype, "canActivate")
      .mockImplementation(async function (this: unknown, context: unknown) {
        const request = (context as ExecutionContext)
          .switchToHttp()
          .getRequest();
        request.user = signedIn ? { sub: signedIn } : null;
        return true;
      });
    guard = new TournamentAudienceGuard(
      { getAllAndOverride: () => exempt } as unknown as Reflector,
      { findGatedAudience } as unknown as HostedTournamentRepository,
      { isMember } as unknown as TournamentAudienceService,
    );
  });

  afterEach(() => authenticate.mockRestore());

  const allows = () =>
    expect(guard.canActivate(contextFor({ params }))).resolves.toBe(true);
  const refuses = (code: string) =>
    expect(guard.canActivate(contextFor({ params }))).rejects.toMatchObject({
      code,
    });

  it("lets anyone through a public tournament past setup", async () => {
    findGatedAudience.mockResolvedValue(null);
    await allows();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("ignores routes outside a tournament", async () => {
    await expect(guard.canActivate(contextFor({ params: {} }))).resolves.toBe(
      true,
    );
    expect(findGatedAudience).not.toHaveBeenCalled();
  });

  describe("setup", () => {
    it("hides it from signed-out visitors and non-organizers", async () => {
      await refuses(ErrorCodes.TOURNAMENT.NOT_FOUND.code);
      signedIn = "coach";
      await refuses(ErrorCodes.TOURNAMENT.NOT_FOUND.code);
    });

    it("shows it to the owner and organizers", async () => {
      for (const sub of ["owner", "organizer"]) {
        signedIn = sub;
        await allows();
      }
    });

    it("treats a failed sign-in check as signed out", async () => {
      authenticate.mockRejectedValue(new Error("bad token"));
      await refuses(ErrorCodes.TOURNAMENT.NOT_FOUND.code);
    });
  });

  describe("private", () => {
    beforeEach(() => {
      findGatedAudience.mockResolvedValue(
        audience({ phase: "drafting", visibility: "private", viewers: ["friend"] }),
      );
    });

    it("admits it exists to a stranger without showing it", async () => {
      signedIn = "stranger";
      await expect(
        guard.canActivate(contextFor({ params })),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.PRIVATE.code,
        details: expect.objectContaining({ tournamentName: "Spring Cup" }),
      });
    });

    it("refuses signed-out visitors", async () => {
      await refuses(ErrorCodes.TOURNAMENT.PRIVATE.code);
    });

    it("lets in organizers, link viewers, seated coaches and applicants", async () => {
      for (const sub of ["organizer", "friend"]) {
        signedIn = sub;
        await allows();
      }
      for (const sub of ["coach", "applicant"]) {
        signedIn = sub;
        await allows();
      }
    });

    it("opens a route marked to allow private access", async () => {
      signedIn = "stranger";
      exempt = true;
      await allows();
    });
  });
});
