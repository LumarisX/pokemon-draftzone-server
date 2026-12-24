import { TransactionRunner } from "@core/database/transaction-runner";
import { ErrorCodes } from "@core/pdz-error-codes";
import { CoachHistoryService } from "./coach-history.service";
import { tierId } from "../../../tier-list/tier-list.test-ids";
import { S3Service } from "@core/storage/s3.service";
import { CoachRepository } from "@modules/coach/coach.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { DiscordService } from "@modules/discord/discord.service";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { StageRepository } from "@modules/stage/stage.repository";
import { NamedTeam, TeamNameAssignment } from "@modules/team/domain/team-names";
import { TeamRepository } from "@modules/team/team.repository";
import { TeamIdentityRepository } from "@modules/team-identity/team-identity.repository";
import {
  DraftCount,
  Tier,
  TierList,
  TierListPokemon,
} from "@modules/tier-list/tier-list.domain";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { UploadFolder } from "@modules/upload/upload-folder.enum";
import { UploadsService } from "@modules/upload/upload.service";
import { UserService } from "@modules/user/user.service";
import { PDZError } from "@core/pdz-error";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Types } from "mongoose";
import { HostedTournament, TierRequirement } from "./hosted-tournament.domain";
import { SignUpDto } from "./hosted-tournament.dto";
import { DEFAULT_SIGNUP_QUESTIONS } from "./signup-questions";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { HostedTournamentService } from "./hosted-tournament.service";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import { TOURNAMENT_EVENTS } from "./tournament-events";
import { TeamDropRepository } from "@modules/team-drop/team-drop.repository";

const LEAGUE_KEY = "spring-league";
const TOURNAMENT_KEY = "spring-cup";
const SUB = "auth0|coach-1";

const logWriter = { record: jest.fn() } as unknown as TournamentLogWriter;
const preseason = {
  crowd: jest.fn().mockResolvedValue(null),
} as unknown as PreseasonService;
const IDENTITY_ID = new Types.ObjectId();
let identityRepo: jest.Mocked<TeamIdentityRepository>;
let userService: jest.Mocked<UserService>;
let drops: jest.Mocked<TeamDropRepository>;
let history: jest.Mocked<CoachHistoryService>;

beforeEach(() => {
  history = {
    backgrounds: jest.fn().mockResolvedValue(new Map()),
  } as unknown as jest.Mocked<CoachHistoryService>;
  drops = {
    record: jest.fn().mockResolvedValue(undefined),
    latestOpen: jest.fn().mockResolvedValue(null),
    openDrops: jest.fn().mockResolvedValue(new Map()),
    markRestored: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<TeamDropRepository>;
  userService = {
    claimSignUpDiscord: jest.fn().mockResolvedValue({}),
    profileIdsFor: jest.fn().mockResolvedValue(new Map()),
    displayNameOf: jest.fn().mockResolvedValue("Ash Display"),
  } as unknown as jest.Mocked<UserService>;
  identityRepo = {
    record: jest.fn().mockResolvedValue(IDENTITY_ID),
    findOwned: jest.fn().mockResolvedValue(null),
    ownerOf: jest.fn().mockResolvedValue(null),
    rename: jest.fn(),
    remove: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<TeamIdentityRepository>;
});

function buildTournament(
  overrides: Partial<ConstructorParameters<typeof HostedTournament>[0]> = {},
) {
  return new HostedTournament({
    id: "tournament-1",
    name: "Spring Cup",
    slug: TOURNAMENT_KEY,
    signUpDeadline: new Date("2099-01-01"),
    owner: "auth0|owner",
    leagueId: "league-1",
    leagueSlug: "springleague",
    leagueName: "Spring League",
    staff: [],
    tierListId: "tier-1",
    rules: [],
    stages: [],
    forfeit: { gameDiff: 1, pokemonDiff: 6 },
    discordSettings: {
      guildId: "guild-1",
      coachRoleId: "role-1",
      signUpChannelId: "channel-1",
    },
    diffMode: "pokemon",
    format: "Singles",
    ruleset: "Gen9 NatDex",
    draftCount: new DraftCount({ min: 1, max: 6 }),
    tierRequirements: [],
    signUpQuestions: DEFAULT_SIGNUP_QUESTIONS,
    ...overrides,
  });
}

function buildSignUpDto(overrides: Partial<SignUpDto> = {}): SignUpDto {
  return {
    name: "Ash Ketchum",
    gameName: "AshK",
    teamName: "Team Rocket",
    timezone: "America/Los_Angeles",
    confirm: true,
    answers: [
      { questionId: "experience", values: ["5 years of competitive Pokemon"] },
      { questionId: "droppedBefore", values: ["false"] },
    ],
    ...overrides,
  };
}

const inlineTransactions = {
  run: (work: () => Promise<unknown>) => work(),
} as unknown as TransactionRunner;

const silentEvents = { emit: jest.fn() } as unknown as EventEmitter2;

function recordTransactions() {
  const log: string[] = [];
  const runner = {
    run: async (work: () => Promise<unknown>) => {
      log.push("begin");
      try {
        const result = await work();
        log.push("commit");
        return result;
      } catch (error) {
        log.push("abort");
        throw error;
      }
    },
  } as unknown as TransactionRunner;
  const track =
    <A extends unknown[], R>(name: string, result: (...args: A) => R) =>
    async (...args: A) => {
      log.push(name);
      return result(...args);
    };
  return { runner, log, track };
}

const CREATED_TEAM_SLUG = "team-rocket-a1b2";

function buildCreatedTeam(id: Types.ObjectId | string = new Types.ObjectId()) {
  return { _id: id, slug: CREATED_TEAM_SLUG } as any;
}

describe("HostedTournamentService signup", () => {
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let coachRepo: jest.Mocked<CoachRepository>;
  let applicationRepo: jest.Mocked<TournamentApplicationRepository>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let discordService: jest.Mocked<DiscordService>;
  let uploads: jest.Mocked<UploadsService>;
  let events: jest.Mocked<EventEmitter2>;
  let service: HostedTournamentService;
  let tournament: HostedTournament;
  let transactions: ReturnType<typeof recordTransactions>;

  beforeEach(() => {
    tournament = buildTournament();
    transactions = recordTransactions();

    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament),
      bumpRosterVersion: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    teamRepo = {
      findByIdOrNull: jest.fn(),
      findManyByIds: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      countApprovedByTournament: jest.fn().mockResolvedValue(0),
      findNamesByTournament: jest.fn().mockResolvedValue([]),
      setNameVariants: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TeamRepository>;
    coachRepo = {
      findByAuth0Id: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    } as unknown as jest.Mocked<CoachRepository>;
    applicationRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
      findBlockingApplication: jest.fn().mockResolvedValue(null),
      findInTournament: jest.fn(),
      create: jest.fn(),
      decide: jest.fn(),
      countByStatuses: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<TournamentApplicationRepository>;
    draftRepo = {
      draftPositions: jest.fn().mockResolvedValue(new Map()),
      findById: jest.fn(),
      findAllByTournament: jest.fn().mockResolvedValue([]),
      seatLateTeams: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DraftRepository>;
    discordService = {
      findMember: jest.fn().mockResolvedValue(null),
      grantRole: jest.fn().mockResolvedValue(true),
      sendMessage: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<DiscordService>;
    const s3Service = {
      isEnabled: jest.fn().mockReturnValue(false),
      headObject: jest.fn(),
      getPublicUrl: jest.fn(),
    } as unknown as jest.Mocked<S3Service>;
    uploads = {
      claimUpload: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<UploadsService>;
    events = { emit: jest.fn() } as unknown as jest.Mocked<EventEmitter2>;

    service = new HostedTournamentService(
      tournamentRepo,
      {} as TierListRepository,
      teamRepo,
      coachRepo,
      applicationRepo,
      draftRepo,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      discordService,
      s3Service,
      uploads,
      transactions.runner,
      events,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  });

  describe("getSignup", () => {
    it("throws COACH_NOT_FOUND when the user never signed up for this tournament", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);

      await expect(
        service.getSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COACH_NOT_FOUND.code });
    });

    it("ignores signups for other tournaments when matching the coach's team", async () => {
      const otherTournamentTeam = {
        _id: new Types.ObjectId(),
        tournamentId: "some-other-tournament",
        teamName: "Unrelated Team",
        status: "pending",
        draftId: undefined,
      };
      coachRepo.findByAuth0Id.mockResolvedValue([
        { _id: new Types.ObjectId(), teamId: new Types.ObjectId() } as any,
      ]);
      teamRepo.findManyByIds.mockResolvedValue([otherTournamentTeam] as any);

      await expect(
        service.getSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COACH_NOT_FOUND.code });
    });

    it("returns the signed-up coach's details when no draft is assigned and the coach isn't in Discord", async () => {
      const teamId = new Types.ObjectId();
      const signedUpAt = new Date("2026-01-05");
      const coachDoc = {
        _id: new Types.ObjectId(),
        name: "Ash Ketchum",
        gameName: "AshK",
        discordName: "ash#1234",
        timezone: "America/Los_Angeles",
        signedUpAt,
        teamId,
      };
      const teamDoc = {
        _id: teamId,
        tournamentId: tournament.id,
        teamName: "Team Rocket",
        status: "pending",
        logo: undefined,
        draftId: undefined,
      };
      coachRepo.findByAuth0Id.mockResolvedValue([coachDoc as any]);
      teamRepo.findManyByIds.mockResolvedValue([teamDoc] as any);

      const result = await service.getSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB);

      expect(result).toEqual({
        name: "Ash Ketchum",
        gameName: "AshK",
        discordName: "ash#1234",
        timezone: "America/Los_Angeles",
        teamName: "Team Rocket",
        status: "pending",
        canRejoin: false,
        isPrimaryCoach: false,
        logo: undefined,
        signedUpAt,
        teamId: teamId.toString(),
        pool: null,
        inDiscordServer: false,
      });
    });

    it("includes the assigned draft and reports Discord membership when DiscordService finds the coach", async () => {
      const teamId = new Types.ObjectId();
      const draftId = new Types.ObjectId();
      coachRepo.findByAuth0Id.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          name: "Ash Ketchum",
          gameName: "AshK",
          discordName: "ash#1234",
          discordId: "123456789012345678",
          timezone: "America/Los_Angeles",
          signedUpAt: new Date("2026-01-05"),
          teamId,
        } as any,
      ]);
      teamRepo.findManyByIds.mockResolvedValue([
        {
          _id: teamId,
          tournamentId: tournament.id,
          teamName: "Team Rocket",
          status: "approved",
          logo: "logo-key",
          draftId,
        },
      ] as any);
      draftRepo.findById.mockResolvedValue({
        slug: "draft-1",
        name: "Draft One",
      } as any);
      discordService.findMember.mockResolvedValue({
        id: "discord-member",
        roleIds: [],
      });

      const result = await service.getSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB);

      expect(result.pool).toEqual({ poolSlug: "draft-1", name: "Draft One" });
      expect(result.inDiscordServer).toBe(true);
      expect(discordService.findMember).toHaveBeenCalledWith(
        "guild-1",
        "123456789012345678",
      );
    });
  });

  describe("createSignup", () => {
    it("requires a dependent question once its trigger is answered", async () => {
      const dto = buildSignUpDto({
        answers: [
          { questionId: "experience", values: ["5 years"] },
          { questionId: "droppedBefore", values: ["true"] },
          { questionId: "droppedWhy", values: ["   "] },
        ],
      });

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, dto),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION.MISSING_FIELD.code,
      });
      expect(applicationRepo.create).not.toHaveBeenCalled();
    });

    it("skips a dependent question whose trigger is not met", async () => {
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto(),
      );

      const stored = applicationRepo.create.mock.calls[0][0].answers ?? [];
      expect(stored.map((entry) => entry.questionId)).toEqual([
        "experience",
        "droppedBefore",
      ]);
    });

    it("signs up under the display name when no nickname is given", async () => {
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto({ name: undefined }),
      );

      expect(userService.displayNameOf).toHaveBeenCalledWith(SUB);
      expect(applicationRepo.create.mock.calls[0][0].name).toBe("Ash Display");
    });

    it("rejects an answer to a question this tournament does not ask", async () => {
      const dto = buildSignUpDto({
        answers: [
          { questionId: "experience", values: ["5 years"] },
          { questionId: "droppedBefore", values: ["false"] },
          { questionId: "favourite-colour", values: ["blue"] },
        ],
      });

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, dto),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION.INVALID_PARAMS.code,
      });
    });

    it("takes a sign-up after the deadline as a substitute", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ signUpDeadline: new Date("2020-01-01") }),
      );
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto({ intent: "team" }),
      );

      expect(applicationRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ intent: "sub" }),
      );
    });

    it("keeps taking sign-ups as substitutes once the roster is locked", async () => {
      for (const phase of ["roster-locked", "drafting", "matches"] as const) {
        applicationRepo.create.mockClear();
        tournamentRepo.findBySlug.mockResolvedValue(buildTournament({ phase }));
        applicationRepo.create.mockResolvedValue({
          _id: new Types.ObjectId(),
          status: "pending",
        } as any);

        await service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto(),
        );

        expect(applicationRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ intent: "sub" }),
        );
      }
    });

    it("refuses sign-ups an organizer closed, and after completion", async () => {
      for (const overrides of [
        { signUpAccess: "closed" as const },
        { phase: "completed" as const },
      ]) {
        tournamentRepo.findBySlug.mockResolvedValue(buildTournament(overrides));
        await expect(
          service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, buildSignUpDto()),
        ).rejects.toMatchObject({
          code: ErrorCodes.TOURNAMENT.SIGNUP_CLOSED.code,
        });
      }
    });

    it("lets a valid invite bypass a passed deadline", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          signUpDeadline: new Date("2020-01-01"),
          signUpToken: "tok-123",
        }),
      );
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto(),
          "tok-123",
        ),
      ).resolves.toMatchObject({ message: "Sign up successful." });
    });

    it("refuses a closed tournament even with an invite", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ signUpAccess: "closed", signUpToken: "tok-123" }),
      );

      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto(),
          "tok-123",
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.SIGNUP_CLOSED.code });
    });

    it("refuses an invite-only tournament without the token", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ signUpAccess: "invite", signUpToken: "tok-123" }),
      );

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, buildSignUpDto()),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.INVITE_REQUIRED.code });
    });

    it("refuses an invite-only tournament with a wrong token", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ signUpAccess: "invite", signUpToken: "tok-123" }),
      );

      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto(),
          "tok-wrong",
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.INVITE_REQUIRED.code });
    });

    it("accepts an invite-only tournament with the right token", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ signUpAccess: "invite", signUpToken: "tok-123" }),
      );
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto(),
          "tok-123",
        ),
      ).resolves.toMatchObject({ message: "Sign up successful." });
    });

    it("rejects when the confirmation checkbox isn't checked", async () => {
      const dto = buildSignUpDto({ confirm: false });

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, dto),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION.MISSING_FIELD.code,
      });
      expect(teamRepo.create).not.toHaveBeenCalled();
    });

    it("rejects a second signup for a tournament the user already joined", async () => {
      const existingTeamId = new Types.ObjectId();
      coachRepo.findByAuth0Id.mockResolvedValue([
        { _id: new Types.ObjectId(), teamId: existingTeamId } as any,
      ]);
      teamRepo.findManyByIds.mockResolvedValue([
        {
          _id: existingTeamId,
          tournamentId: tournament.id,
        },
      ] as any);

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, buildSignUpDto()),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.ALREADY_SIGNED_UP.code,
      });
      expect(teamRepo.create).not.toHaveBeenCalled();
      expect(coachRepo.create).not.toHaveBeenCalled();
    });

    it("records a pending application and creates no team or coach", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);
      const applicationId = new Types.ObjectId();
      applicationRepo.create.mockResolvedValue({
        _id: applicationId,
        status: "pending",
      } as any);

      const dto = buildSignUpDto();
      const result = await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        dto,
      );

      expect(applicationRepo.create).toHaveBeenCalledTimes(1);
      expect(applicationRepo.create.mock.calls[0][0]).toMatchObject({
        tournamentId: tournament.id,
        auth0Id: SUB,
        name: dto.name,
        gameName: dto.gameName,
        timezone: dto.timezone,
        experience: "5 years of competitive Pokemon",
        droppedBefore: false,
        confirmed: dto.confirm,
        preferredTeamName: dto.teamName,
        preferredLogo: dto.logo,
        intent: "team",
        status: "pending",
      });

      expect(teamRepo.create).not.toHaveBeenCalled();
      expect(coachRepo.create).not.toHaveBeenCalled();

      expect(result).toEqual({
        message: "Sign up successful.",
        applicationId: applicationId.toString(),
        tournamentId: tournament.id,
        status: "pending",
      });

      expect(events.emit).toHaveBeenCalledWith(
        "tournament.application.submitted",
        expect.objectContaining({
          tournament,
          signUp: expect.objectContaining({ ...dto, intent: "team" }),
        }),
      );
      expect(discordService.sendMessage).not.toHaveBeenCalled();
    });

    it("stores the connected Discord's name and id", async () => {
      userService.claimSignUpDiscord.mockResolvedValue({
        discordName: "profile#0001",
        discordId: "123456789012345678",
      });
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto(),
      );

      expect(userService.claimSignUpDiscord).toHaveBeenCalledWith(SUB, false);
      expect(applicationRepo.create.mock.calls[0][0].discordName).toBe(
        "profile#0001",
      );
      expect(applicationRepo.create.mock.calls[0][0].discordId).toBe(
        "123456789012345678",
      );
      expect(events.emit).toHaveBeenCalledWith(
        "tournament.application.submitted",
        expect.objectContaining({
          signUp: expect.objectContaining({ discordName: "profile#0001" }),
        }),
      );
    });

    it("stores no Discord name or id without a connection", async () => {
      userService.claimSignUpDiscord.mockResolvedValue({});
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto(),
      );

      expect(applicationRepo.create.mock.calls[0][0].discordName).toBeUndefined();
      expect(applicationRepo.create.mock.calls[0][0].discordId).toBeUndefined();
    });

    it("refuses a sign-up that requires Discord from an account without one, and claims nothing", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ requireDiscord: true }),
      );
      userService.claimSignUpDiscord.mockRejectedValue(
        new PDZError(ErrorCodes.USER.DISCORD_REQUIRED),
      );

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, buildSignUpDto()),
      ).rejects.toMatchObject({
        code: ErrorCodes.USER.DISCORD_REQUIRED.code,
        status: 403,
      });

      expect(userService.claimSignUpDiscord).toHaveBeenCalledWith(SUB, true);
      expect(applicationRepo.create).not.toHaveBeenCalled();
      expect(uploads.claimUpload).not.toHaveBeenCalled();
    });

    it("reads a tournament without the field as not requiring Discord", () => {
      expect(buildTournament().requireDiscord).toBe(false);
      expect(buildTournament({ requireDiscord: true }).requireDiscord).toBe(true);
    });

    it("claims the logo as the applicant's own team-logo upload", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto({ logo: "team-logos/mine.png" }),
      );

      expect(uploads.claimUpload).toHaveBeenCalledWith("team-logos/mine.png", {
        uploadedBy: SUB,
        folder: UploadFolder.TEAM_LOGOS,
        relatedEntityId: tournament.id,
      });
    });

    it("takes the name and logo from a chosen identity without claiming an upload", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto({
          teamName: undefined,
          logo: "team-logos/ignored.png",
          identity: { pack: "starter", id: "miami-palafins" },
        }),
      );

      expect(uploads.claimUpload).not.toHaveBeenCalled();
      expect(identityRepo.record).toHaveBeenCalledWith(
        SUB,
        "Miami Palafins",
        "logo-packs/starter/miami-palafins.webp",
      );
      expect(applicationRepo.create.mock.calls[0][0]).toMatchObject({
        preferredTeamName: "Miami Palafins",
        preferredLogo: "logo-packs/starter/miami-palafins.webp",
        preferredIdentityId: IDENTITY_ID,
      });
      expect(events.emit).toHaveBeenCalledWith(
        TOURNAMENT_EVENTS.applicationSubmitted,
        expect.objectContaining({
          signUp: expect.objectContaining({
            teamName: "Miami Palafins",
            logo: "logo-packs/starter/miami-palafins.webp",
          }),
        }),
      );
    });

    it("refuses an identity that is not in the catalog", async () => {
      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto({ identity: { pack: "starter", id: "made-up" } }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION.INVALID_PARAMS.code,
      });
      expect(applicationRepo.create).not.toHaveBeenCalled();
    });

    it("refuses a signup with neither a team name nor an identity", async () => {
      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto({ teamName: "   " }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION.MISSING_FIELD.code,
      });
      expect(applicationRepo.create).not.toHaveBeenCalled();
    });

    it("refuses a logo the applicant can't claim and records nothing", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);
      uploads.claimUpload.mockRejectedValue(
        Object.assign(new Error("File not found"), { code: "FILE-003" }),
      );

      await expect(
        service.createSignup(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          SUB,
          buildSignUpDto({ logo: "team-logos/someone-elses.png" }),
        ),
      ).rejects.toMatchObject({ code: "FILE-003" });
      expect(applicationRepo.create).not.toHaveBeenCalled();
    });

    it("does not seat a coach at sign-up time", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);
      applicationRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await service.createSignup(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        buildSignUpDto(),
      );

      expect(events.emit).not.toHaveBeenCalledWith(
        "tournament.coach.seated",
        expect.anything(),
      );
    });

    it("rejects a second signup when an undecided application exists", async () => {
      applicationRepo.findBlockingApplication.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: "pending",
      } as any);

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, buildSignUpDto()),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.ALREADY_SIGNED_UP.code,
      });

      expect(applicationRepo.create).not.toHaveBeenCalled();
    });

    it("announces nothing when the application isn't recorded", async () => {
      coachRepo.findByAuth0Id.mockResolvedValue([]);
      applicationRepo.create.mockRejectedValue(new Error("write failed"));

      await expect(
        service.createSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB, buildSignUpDto()),
      ).rejects.toThrow("write failed");

      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe("withdrawSignup", () => {
    const APPLICATION_ID = new Types.ObjectId();

    function application(overrides: Record<string, unknown> = {}) {
      return {
        _id: APPLICATION_ID,
        name: "Ash Ketchum",
        status: "pending",
        ...overrides,
      } as any;
    }

    beforeEach(() => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ phase: "signups" }),
      );
      applicationRepo.delete = jest.fn().mockResolvedValue(undefined);
      (logWriter.record as jest.Mock).mockClear();
    });

    it.each(["pending", "waitlisted"])(
      "deletes a %s application and logs it in one transaction",
      async (status) => {
        applicationRepo.findBlockingApplication.mockResolvedValue(
          application({ status }),
        );

        await service.withdrawSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB);

        expect(applicationRepo.findBlockingApplication).toHaveBeenCalledWith(
          "tournament-1",
          SUB,
        );
        expect(applicationRepo.delete).toHaveBeenCalledWith(APPLICATION_ID);
        expect(logWriter.record).toHaveBeenCalledWith(
          expect.objectContaining({ id: "tournament-1" }),
          SUB,
          expect.objectContaining({
            type: "signup.withdrawn",
            summary: "Ash Ketchum withdrew their sign-up",
          }),
        );
        expect(transactions.log).toEqual(["begin", "commit"]);
      },
    );

    it.each([
      ["denied", {}],
      ["approved", {}],
      ["pending", { resultingTeamId: new Types.ObjectId() }],
    ])(
      "refuses a %s application so a decision can't be undone",
      async (status, extra) => {
        applicationRepo.findBlockingApplication.mockResolvedValue(
          application({ status, ...extra }),
        );

        await expect(
          service.withdrawSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB),
        ).rejects.toMatchObject({
          code: ErrorCodes.TOURNAMENT.APPLICATION_NOT_WITHDRAWABLE.code,
        });
        expect(applicationRepo.delete).not.toHaveBeenCalled();
      },
    );

    it("refuses someone with no application", async () => {
      await expect(
        service.withdrawSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.COACH_NOT_FOUND.code,
      });
    });

    it("refuses once the tournament is completed", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ phase: "completed" }),
      );
      applicationRepo.findBlockingApplication.mockResolvedValue(application());

      await expect(
        service.withdrawSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
      });
      expect(applicationRepo.delete).not.toHaveBeenCalled();
    });
  });

  describe("grantAccess", () => {
    beforeEach(() => {
      tournamentRepo.addViewer = jest.fn().mockResolvedValue(undefined);
    });

    it("records a viewer who opens a private tournament's link", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ visibility: "private", signUpToken: "secret" }),
      );

      await service.grantAccess(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "secret");

      expect(tournamentRepo.addViewer).toHaveBeenCalledWith("tournament-1", SUB);
    });

    it("refuses a wrong or replaced link", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ visibility: "private", signUpToken: "secret" }),
      );

      await expect(
        service.grantAccess(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "old"),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_INVITE.code,
      });
      expect(tournamentRepo.addViewer).not.toHaveBeenCalled();
    });

    it("records nothing for a public tournament", async () => {
      await service.grantAccess(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "anything");

      expect(tournamentRepo.addViewer).not.toHaveBeenCalled();
    });
  });

  describe("leaving and rejoining", () => {
    const COACH_ID = new Types.ObjectId();
    const TEAM_ID = new Types.ObjectId();
    const POOL = new Types.ObjectId();
    const APPLICATION_ID = new Types.ObjectId();

    function seatTeam(overrides: Record<string, unknown> = {}) {
      const team = {
        _id: TEAM_ID,
        slug: "team-rocket",
        teamName: "Team Rocket",
        status: "approved",
        draftId: POOL,
        tournamentId: "tournament-1",
        primaryCoach: { _id: COACH_ID },
        ...overrides,
      };
      coachRepo.findByAuth0Id.mockResolvedValue([
        { _id: COACH_ID, teamId: TEAM_ID, name: "Ash Ketchum" } as any,
      ]);
      teamRepo.findManyByIds.mockResolvedValue([team] as any);
      teamRepo.findByIdOrNull.mockResolvedValue(team as any);
      return team;
    }

    function application(overrides: Record<string, unknown> = {}) {
      return {
        _id: APPLICATION_ID,
        name: "Ash Ketchum",
        status: "approved",
        resultingTeamId: TEAM_ID,
        ...overrides,
      } as any;
    }

    beforeEach(() => {
      teamRepo.update = jest.fn().mockResolvedValue(undefined);
      applicationRepo.delete = jest.fn().mockResolvedValue(undefined);
      (logWriter.record as jest.Mock).mockClear();
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ phase: "drafting", signUpAccess: "open" }),
      );
    });

    it("drops the coach's team, records the drop and moves the draft on", async () => {
      seatTeam();

      await service.leaveTournament(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
        "  Moving abroad  ",
      );

      expect(teamRepo.update).toHaveBeenCalledWith(TEAM_ID, {
        status: "dropped",
      });
      expect(drops.record).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: TEAM_ID,
          coach: SUB,
          source: "coach",
          droppedBy: SUB,
          phase: "drafting",
          reason: "Moving abroad",
        }),
      );
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        SUB,
        expect.objectContaining({ type: "team.left" }),
      );
      expect(
        (logWriter.record as jest.Mock).mock.calls[0][2],
      ).not.toHaveProperty("reason");
      expect(events.emit).toHaveBeenCalledWith(TOURNAMENT_EVENTS.teamsDropped, {
        leagueSlug: "springleague",
        tournamentSlug: TOURNAMENT_KEY,
        poolIds: [POOL.toString()],
      });
    });

    it("refuses to leave without a reason", async () => {
      seatTeam();
      await expect(
        service.leaveTournament(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "   "),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.LEAVE_REASON_REQUIRED.code,
      });
      expect(teamRepo.update).not.toHaveBeenCalled();
    });

    it("refuses a team that already left, a co-coach, and a finished season", async () => {
      seatTeam({ status: "dropped" });
      await expect(
        service.leaveTournament(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "Busy"),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.TEAM_ALREADY_LEFT.code,
      });

      seatTeam({ primaryCoach: { _id: new Types.ObjectId() } });
      await expect(
        service.leaveTournament(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "Busy"),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.PRIMARY_COACH_ONLY.code,
      });

      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ phase: "completed" }),
      );
      await expect(
        service.leaveTournament(LEAGUE_KEY, TOURNAMENT_KEY, SUB, "Busy"),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
      expect(teamRepo.update).not.toHaveBeenCalled();
    });

    describe("rejoining", () => {
      beforeEach(() => {
        tournamentRepo.findBySlug.mockResolvedValue(
          buildTournament({ phase: "signups", signUpAccess: "open" }),
        );
        seatTeam({ status: "dropped" });
        applicationRepo.findBlockingApplication.mockResolvedValue(
          application(),
        );
        applicationRepo.decide.mockResolvedValue(application());
        drops.latestOpen.mockResolvedValue({ source: "coach" } as any);
      });

      it("sends a coach who left back to pending while sign-ups are open", async () => {
        await service.requestRejoin(LEAGUE_KEY, TOURNAMENT_KEY, SUB);

        expect(applicationRepo.decide).toHaveBeenCalledWith(APPLICATION_ID, {
          status: "pending",
        });
        expect(logWriter.record).toHaveBeenCalledWith(
          expect.anything(),
          SUB,
          expect.objectContaining({ type: "signup.rejoin-requested" }),
        );
      });

      it("offers rejoining in the coach's sign-up view", async () => {
        const result = await service.getSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB);

        expect(result).toMatchObject({ status: "dropped", canRejoin: true });
      });

      it.each([
        ["an organizer dropped them", () => drops.latestOpen.mockResolvedValue({ source: "organizer" } as any)],
        ["sign-ups are closed", () => tournamentRepo.findBySlug.mockResolvedValue(buildTournament({ phase: "signups", signUpAccess: "closed" }))],
        ["drafting has started", () => tournamentRepo.findBySlug.mockResolvedValue(buildTournament({ phase: "drafting", signUpAccess: "open" }))],
        ["an organizer denied their return", () => applicationRepo.findBlockingApplication.mockResolvedValue(application({ status: "denied" }))],
      ])("refuses when %s", async (_, arrange) => {
        arrange();

        await expect(
          service.requestRejoin(LEAGUE_KEY, TOURNAMENT_KEY, SUB),
        ).rejects.toMatchObject({
          code: ErrorCodes.TOURNAMENT.REJOIN_NOT_ALLOWED.code,
        });
        expect(applicationRepo.decide).not.toHaveBeenCalled();
      });

      it("withdrawing a rejoin puts the application back instead of deleting it", async () => {
        applicationRepo.findBlockingApplication.mockResolvedValue(
          application({ status: "pending" }),
        );

        await service.withdrawSignup(LEAGUE_KEY, TOURNAMENT_KEY, SUB);

        expect(applicationRepo.decide).toHaveBeenCalledWith(APPLICATION_ID, {
          status: "approved",
        });
        expect(applicationRepo.delete).not.toHaveBeenCalled();
      });

      it("approving a rejoin restores the same team and closes the drop", async () => {
        applicationRepo.findInTournament.mockResolvedValue(
          application({ status: "pending" }),
        );

        await service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          "auth0|owner",
          { status: "approved" },
        );

        expect(teamRepo.update).toHaveBeenCalledWith(TEAM_ID, {
          status: "approved",
        });
        expect(drops.markRestored).toHaveBeenCalledWith(TEAM_ID, "auth0|owner");
        expect(teamRepo.create).not.toHaveBeenCalled();
      });

      it("lets organizers deny a rejoin, leaving the team dropped", async () => {
        applicationRepo.findInTournament.mockResolvedValue(
          application({ status: "pending" }),
        );

        await service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          "auth0|owner",
          { status: "denied" },
        );

        expect(applicationRepo.decide).toHaveBeenCalledWith(
          APPLICATION_ID.toString(),
          expect.objectContaining({ status: "denied" }),
        );
        expect(teamRepo.update).not.toHaveBeenCalled();
      });
    });
  });

  describe("decideApplication", () => {
    const APPLICATION_ID = new Types.ObjectId();

    function buildApplication(overrides: Record<string, unknown> = {}) {
      return {
        _id: APPLICATION_ID,
        tournamentId: tournament.id,
        auth0Id: SUB,
        name: "Ash Ketchum",
        gameName: "AshK",
        discordName: "ash#1234",
        timezone: "America/Los_Angeles",
        experience: "5 years",
        droppedBefore: false,
        droppedWhy: undefined,
        confirmed: true,
        preferredTeamName: "Team Rocket",
        preferredLogo: undefined,
        intent: "team",
        status: "pending",
        ...overrides,
      } as any;
    }

    beforeEach(() => {
      tournament = buildTournament({ staff: [{ sub: SUB, role: "organizer" }] });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);
      applicationRepo.decide.mockImplementation(
        async (_id, data) => ({ ...data }) as any,
      );
    });

    it("adds no new team once the roster is locked, but still takes subs into the pool", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          phase: "drafting",
          staff: [{ sub: SUB, role: "organizer" }],
        }),
      );
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ intent: "sub" }),
      );

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          SUB,
          { status: "approved" },
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
      expect(teamRepo.create).not.toHaveBeenCalled();

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "waitlisted" },
      );
      expect(applicationRepo.decide).toHaveBeenCalledWith(
        APPLICATION_ID.toString(),
        expect.objectContaining({ status: "waitlisted" }),
      );
    });

    it("rejects a decision from someone who is not an organizer", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          "auth0|stranger",
          { status: "approved" },
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    });

    it("creates the team and coach on approval, linked both ways", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      teamRepo.create.mockImplementation(async (input) =>
        buildCreatedTeam(input._id),
      );
      coachRepo.create.mockImplementation(async (input) => input as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      const teamInput = teamRepo.create.mock.calls[0][0];
      const coachInput = coachRepo.create.mock.calls[0][0];

      expect(teamInput).toMatchObject({
        tournamentId: tournament.id,
        teamName: "Team Rocket",
        status: "approved",
      });
      expect(coachInput).toMatchObject({ auth0Id: SUB, name: "Ash Ketchum" });
      expect(teamInput!.coach).toEqual(coachInput!._id);
      expect(coachInput!.teamId).toEqual(teamInput!._id);

      expect(applicationRepo.decide).toHaveBeenCalledWith(
        APPLICATION_ID.toString(),
        expect.objectContaining({ status: "approved", decidedBy: SUB }),
      );
    });

    it("logs the approval with the seated team", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      teamRepo.create.mockImplementation(async (input) =>
        buildCreatedTeam(input._id),
      );
      coachRepo.create.mockImplementation(async (input) => input as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        SUB,
        expect.objectContaining({
          type: "signup.approved",
          summary: expect.stringContaining("Approved Ash Ketchum's sign-up as"),
        }),
      );
    });

    it("logs a waitlist once", async () => {
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ intent: "sub" }),
      );

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "waitlisted" },
      );
      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        SUB,
        { type: "signup.waitlisted", summary: "Waitlisted Ash Ketchum's sign-up" },
      );

      (logWriter.record as jest.Mock).mockClear();
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ intent: "sub", status: "waitlisted" }),
      );
      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "waitlisted" },
      );
      expect(logWriter.record).not.toHaveBeenCalled();
    });

    it("does not seat again when the re-read inside the transaction shows a team", async () => {
      applicationRepo.findInTournament
        .mockResolvedValueOnce(buildApplication())
        .mockResolvedValueOnce(
          buildApplication({ resultingTeamId: new Types.ObjectId() }),
        );

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(teamRepo.create).not.toHaveBeenCalled();
      expect(coachRepo.create).not.toHaveBeenCalled();
      expect(applicationRepo.decide).toHaveBeenCalledWith(
        APPLICATION_ID.toString(),
        expect.objectContaining({ status: "approved", decidedBy: SUB }),
      );
      expect(events.emit).not.toHaveBeenCalled();
    });

    it("links the seated team to the identity the coach signed up with", async () => {
      applicationRepo.findInTournament.mockResolvedValue({
        ...buildApplication(),
        preferredIdentityId: IDENTITY_ID,
      } as any);
      teamRepo.create.mockImplementation(async (input) =>
        buildCreatedTeam(input._id),
      );
      coachRepo.create.mockImplementation(async (input) => input as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(teamRepo.create.mock.calls[0][0]).toMatchObject({
        teamName: "Team Rocket",
        identityId: IDENTITY_ID,
      });
    });

    it("announces the seated coach on approval, without waiting on Discord", async () => {
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ discordId: "123456789012345678" }),
      );
      teamRepo.create.mockResolvedValue(buildCreatedTeam());
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(events.emit).toHaveBeenCalledWith("tournament.coach.seated", {
        tournament,
        discordId: "123456789012345678",
      });
      expect(discordService.findMember).not.toHaveBeenCalled();
      expect(discordService.grantRole).not.toHaveBeenCalled();
    });

    it("seats nobody when denying", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "denied" },
      );

      expect(events.emit).not.toHaveBeenCalled();
    });

    it("creates no team when denying", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "denied" },
      );

      expect(teamRepo.create).not.toHaveBeenCalled();
      expect(coachRepo.create).not.toHaveBeenCalled();
    });

    it("does not create a second team when re-approving", async () => {
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({
          status: "approved",
          resultingTeamId: new Types.ObjectId(),
        }),
      );

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(teamRepo.create).not.toHaveBeenCalled();
    });

    it("seats the new team straight into the chosen pool", async () => {
      const poolId = new Types.ObjectId();
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      draftRepo.findAllByTournament.mockResolvedValue([
        { _id: poolId, slug: "pool1", name: "Draft Pool", status: "PRE_DRAFT", sequentialTurns: true },
      ] as never);
      teamRepo.create.mockResolvedValue(buildCreatedTeam());
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved", poolSlug: "pool1" },
      );

      expect(teamRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ draftId: poolId }),
      );
    });

    it("refuses a pool that is already drafting in turns", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      draftRepo.findAllByTournament.mockResolvedValue([
        { _id: new Types.ObjectId(), slug: "pool1", name: "Draft Pool", status: "IN_PROGRESS", sequentialTurns: true },
      ] as never);

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          SUB,
          { status: "approved", poolSlug: "pool1" },
        ),
      ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
      expect(teamRepo.create).not.toHaveBeenCalled();
    });

    it("lets a late team into a pool that drafts without turns", async () => {
      const poolId = new Types.ObjectId();
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      draftRepo.findAllByTournament.mockResolvedValue([
        { _id: poolId, slug: "pool1", name: "Draft Pool", status: "IN_PROGRESS", sequentialTurns: false },
      ] as never);
      teamRepo.create.mockResolvedValue(buildCreatedTeam());
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved", poolSlug: "pool1" },
      );

      expect(teamRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ draftId: poolId }),
      );
    });

    it("refuses a pool from outside the tournament", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          SUB,
          { status: "approved", poolSlug: "elsewhere" },
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.POOL_NOT_FOUND.code,
      });
    });

    it("seats a waitlisted sub applicant as a team when approved", async () => {
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ intent: "sub", status: "waitlisted", preferredTeamName: "" }),
      );
      teamRepo.create.mockResolvedValue(buildCreatedTeam());
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(teamRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ teamName: "Ash Ketchum's Team" }),
      );
    });

    it("spreads a group across open pools evenly, in one transaction", async () => {
      const ids = ["a", "b", "c", "d"].map(() => new Types.ObjectId());
      applicationRepo.findInTournament.mockImplementation(
        async (_tournamentId, id) =>
          buildApplication({ _id: new Types.ObjectId(id.toString()) }),
      );
      const poolOne = { _id: new Types.ObjectId(), slug: "one", name: "One", status: "PRE_DRAFT", sequentialTurns: true };
      const poolTwo = { _id: new Types.ObjectId(), slug: "two", name: "Two", status: "PRE_DRAFT", sequentialTurns: true };
      draftRepo.findAllByTournament.mockResolvedValue([poolOne, poolTwo] as never);
      teamRepo.findAllByTournament = jest.fn().mockResolvedValue([]);
      teamRepo.create.mockResolvedValue(buildCreatedTeam());
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      const result = await service.seatAtRandom(LEAGUE_KEY, TOURNAMENT_KEY, SUB, {
        applicationIds: ids.map((id) => id.toString()),
        poolSlugs: ["one", "two"],
      });

      expect(
        transactions.log.filter((entry) => entry === "begin"),
      ).toHaveLength(1);
      expect(teamRepo.create).toHaveBeenCalledTimes(4);
      const bySlug = (slug: string) =>
        result.seated.filter((entry) => entry.poolSlug === slug).length;
      expect(bySlug("one")).toBe(2);
      expect(bySlug("two")).toBe(2);
    });

    it("refuses to randomize someone who already has a team", async () => {
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ resultingTeamId: new Types.ObjectId() }),
      );

      await expect(
        service.seatAtRandom(LEAGUE_KEY, TOURNAMENT_KEY, SUB, {
          applicationIds: [APPLICATION_ID.toString()],
          poolSlugs: ["one"],
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.APPLICATION_HAS_TEAM.code,
      });
      expect(teamRepo.create).not.toHaveBeenCalled();
    });

    it("refuses to deny an application that already has a team", async () => {
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({
          status: "approved",
          resultingTeamId: new Types.ObjectId(),
        }),
      );

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          SUB,
          { status: "denied" },
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.APPLICATION_HAS_TEAM.code,
      });

      expect(applicationRepo.decide).not.toHaveBeenCalled();
    });

    it("refuses to approve past maxTeams", async () => {
      tournament = buildTournament({ staff: [{ sub: SUB, role: "organizer" }], maxTeams: 8 });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      teamRepo.countApprovedByTournament.mockResolvedValue(8);

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          SUB,
          { status: "approved" },
        ),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.FULL.code,
      });

      expect(teamRepo.create).not.toHaveBeenCalled();
    });

    it("bumps the roster version first inside the transaction when there is a cap", async () => {
      const { track, log } = transactions;
      tournament = buildTournament({ staff: [{ sub: SUB, role: "organizer" }], maxTeams: 8 });
      tournamentRepo.findBySlug.mockResolvedValue(tournament);
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      tournamentRepo.bumpRosterVersion.mockImplementation(
        track("tournament.bumpRosterVersion", () => undefined),
      );
      teamRepo.countApprovedByTournament.mockImplementation(
        track("team.countApproved", () => 3),
      );
      teamRepo.create.mockImplementation(
        track("team.create", (input) => buildCreatedTeam(input._id)),
      );
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(log.slice(0, 4)).toEqual([
        "begin",
        "tournament.bumpRosterVersion",
        "team.countApproved",
        "team.create",
      ]);
    });

    it("writes the team, coach and decision in one transaction, then announces the seat", async () => {
      const { track, log } = transactions;
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      teamRepo.create.mockImplementation(
        track("team.create", (input) => buildCreatedTeam(input._id)),
      );
      coachRepo.create.mockImplementation(
        track("coach.create", (input) => input as any),
      );
      applicationRepo.decide.mockImplementation(
        track("application.decide", (_id, data) => ({ ...data }) as any),
      );
      events.emit.mockImplementation((name) => {
        log.push(String(name));
        return true;
      });

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(log).toEqual([
        "begin",
        "team.create",
        "coach.create",
        "application.decide",
        "commit",
        "tournament.coach.seated",
      ]);
    });

    it("aborts and grants no role when a write fails partway", async () => {
      const { track, log } = transactions;
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      teamRepo.create.mockImplementation(
        track("team.create", (input) => buildCreatedTeam(input._id)),
      );
      coachRepo.create.mockRejectedValue(new Error("write failed"));

      await expect(
        service.decideApplication(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          APPLICATION_ID.toString(),
          SUB,
          { status: "approved" },
        ),
      ).rejects.toThrow("write failed");

      expect(log).toEqual(["begin", "team.create", "abort"]);
      expect(applicationRepo.decide).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it("retires the old coach and seats the new one in one transaction", async () => {
      const { track, log } = transactions;
      const teamId = new Types.ObjectId();
      const outgoingId = new Types.ObjectId();

      teamRepo.findBySlug = jest.fn().mockResolvedValue({
        _id: teamId,
        slug: "team-rocket-a1b2",
        tournamentId: tournament.id,
        teamName: "Team Rocket",
        primaryCoach: { _id: outgoingId },
      });
      coachRepo.findAllByTeam = jest
        .fn()
        .mockResolvedValue([{ _id: outgoingId, leftAt: undefined }]);
      coachRepo.update = jest.fn(
        track("coach.update", () => ({}) as any),
      ) as any;
      coachRepo.create.mockImplementation(
        track("coach.create", () => ({ _id: new Types.ObjectId() }) as any),
      );
      teamRepo.replaceCoach = jest.fn(
        track("team.replaceCoach", () => ({
          _id: teamId,
          slug: "team-rocket-a1b2",
          teamName: "Team Rocket",
        })),
      ) as any;
      applicationRepo.decide.mockImplementation(
        track("application.decide", () => ({}) as any),
      );
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());

      await service.replaceCoach(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "team-rocket-a1b2",
        SUB,
        { applicationId: APPLICATION_ID.toString() },
      );

      expect(log).toEqual([
        "begin",
        "coach.update",
        "coach.create",
        "team.replaceCoach",
        "application.decide",
        "commit",
      ]);
    });

    it("replaces the coach, renames the team and logs the rename", async () => {
      const teamId = new Types.ObjectId();
      const outgoingId = new Types.ObjectId();
      const incomingId = new Types.ObjectId();

      teamRepo.findBySlug = jest.fn().mockResolvedValue({
        _id: teamId,
        slug: "team-rocket-a1b2",
        tournamentId: tournament.id,
        teamName: "Old Name",
        logo: "old-logo",
        primaryCoach: { _id: outgoingId },
      });
      coachRepo.findAllByTeam = jest
        .fn()
        .mockResolvedValue([{ _id: outgoingId, leftAt: undefined }]);
      coachRepo.update = jest.fn().mockResolvedValue({});
      coachRepo.create.mockResolvedValue({ _id: incomingId } as any);
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({
          preferredTeamName: "Storm Crows",
          preferredLogo: "new-logo",
        }),
      );
      teamRepo.replaceCoach = jest.fn().mockResolvedValue({
        _id: teamId,
        slug: "team-rocket-a1b2",
        teamName: "Storm Crows",
      });

      const result = await service.replaceCoach(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "team-rocket-a1b2",
        SUB,
        { applicationId: APPLICATION_ID.toString() },
      );

      expect(coachRepo.update).toHaveBeenCalledWith(
        outgoingId,
        expect.objectContaining({ leftAt: expect.any(Date) }),
      );

      const replaceArgs = (teamRepo.replaceCoach as jest.Mock).mock.calls[0][1];
      expect(replaceArgs).toMatchObject({
        primaryCoach: incomingId,
        teamName: "Storm Crows",
        logo: "new-logo",
      });
      expect(replaceArgs.nameChange).toMatchObject({
        from: "Old Name",
        to: "Storm Crows",
        changedBy: SUB,
      });

      expect(applicationRepo.decide).toHaveBeenCalledWith(
        APPLICATION_ID,
        expect.objectContaining({
          status: "approved",
          resultingTeamId: teamId,
          resultingCoachId: incomingId,
        }),
      );

      expect(result.renamedFrom).toBe("Old Name");
    });

    it("logs no rename when the name is unchanged", async () => {
      const teamId = new Types.ObjectId();
      teamRepo.findBySlug = jest.fn().mockResolvedValue({
        _id: teamId,
        slug: "same",
        tournamentId: tournament.id,
        teamName: "Same Name",
        primaryCoach: { _id: new Types.ObjectId() },
      });
      coachRepo.findAllByTeam = jest.fn().mockResolvedValue([]);
      coachRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
      } as any);
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ preferredTeamName: "Same Name" }),
      );
      teamRepo.replaceCoach = jest
        .fn()
        .mockResolvedValue({ _id: teamId, slug: "same", teamName: "Same Name" });

      const result = await service.replaceCoach(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "same",
        SUB,
        { applicationId: APPLICATION_ID.toString() },
      );

      const replaceArgs = (teamRepo.replaceCoach as jest.Mock).mock.calls[0][1];
      expect(replaceArgs.nameChange).toBeUndefined();
      expect(result.renamedFrom).toBeNull();
    });

    it("refuses an application that already produced a coach", async () => {
      teamRepo.findBySlug = jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(),
        slug: "team",
        tournamentId: tournament.id,
        teamName: "Team",
        primaryCoach: { _id: new Types.ObjectId() },
      });
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ resultingCoachId: new Types.ObjectId() }),
      );

      await expect(
        service.replaceCoach(LEAGUE_KEY, TOURNAMENT_KEY, "team", SUB, {
          applicationId: APPLICATION_ID.toString(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.ALREADY_SIGNED_UP.code,
      });
    });

    it("uses the organizer's team name override when given", async () => {
      applicationRepo.findInTournament.mockResolvedValue(buildApplication());
      teamRepo.create.mockResolvedValue(buildCreatedTeam());
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved", teamName: "Renamed Squad" },
      );

      expect(teamRepo.create.mock.calls[0][0]).toMatchObject({
        teamName: "Renamed Squad",
      });
    });

    it("letters the new team and the one already holding its name", async () => {
      const existingId = new Types.ObjectId();
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ preferredTeamName: "Miami Palafins" }),
      );
      teamRepo.create.mockImplementation(async (input) =>
        buildCreatedTeam(input._id),
      );
      teamRepo.findNamesByTournament.mockImplementation(async () => [
        { id: existingId.toString(), baseName: "Miami Palafins" },
        {
          id: teamRepo.create.mock.calls[0][0]._id!.toString(),
          baseName: "Miami Palafins",
        },
      ]);
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);

      await service.decideApplication(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        APPLICATION_ID.toString(),
        SUB,
        { status: "approved" },
      );

      expect(teamRepo.findNamesByTournament).toHaveBeenCalledWith(tournament.id);
      expect(
        teamRepo.setNameVariants.mock.calls[0][0].map(
          (assignment) => assignment.teamName,
        ),
      ).toEqual(["Miami Palafins X", "Miami Palafins Y"]);
    });

    it("keeps a lettered team's letter when a replacement coach keeps its name", async () => {
      const teamId = new Types.ObjectId();
      teamRepo.findBySlug = jest.fn().mockResolvedValue({
        _id: teamId,
        slug: "jays",
        tournamentId: tournament.id,
        teamName: "Seafoam Blue Jays Y",
        baseName: "Seafoam Blue Jays",
        nameVariant: 1,
        primaryCoach: { _id: new Types.ObjectId() },
      });
      coachRepo.findAllByTeam = jest.fn().mockResolvedValue([]);
      coachRepo.create.mockResolvedValue({ _id: new Types.ObjectId() } as any);
      applicationRepo.findInTournament.mockResolvedValue(
        buildApplication({ preferredTeamName: "Seafoam Blue Jays" }),
      );
      teamRepo.replaceCoach = jest.fn().mockResolvedValue({
        _id: teamId,
        slug: "jays",
        teamName: "Seafoam Blue Jays Y",
      });

      const result = await service.replaceCoach(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "jays",
        SUB,
        { applicationId: APPLICATION_ID.toString() },
      );

      const replaceArgs = (teamRepo.replaceCoach as jest.Mock).mock.calls[0][1];
      expect(replaceArgs.teamName).toBeUndefined();
      expect(teamRepo.setNameVariants).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        teamName: "Seafoam Blue Jays Y",
        renamedFrom: null,
      });
    });
  });
});

function buildSettingsTierList(
  overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {},
) {
  return new TierList({
    id: "tier-1",
    slug: "tier1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
    pokemon: new Map(),
    tiers: [new Tier({ id: tierId("S"), name: "S", cost: 10 }), new Tier({ id: tierId("A"), name: "A", cost: 5 })],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

describe("HostedTournamentService removeParticipant", () => {
  const ORGANIZER = "auth0|organizer";
  const TEAM_ID = new Types.ObjectId();
  const COACH_ID = new Types.ObjectId();

  let transactions: ReturnType<typeof recordTransactions>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let coachRepo: jest.Mocked<CoachRepository>;
  let applicationRepo: jest.Mocked<TournamentApplicationRepository>;
  let matchupRepo: jest.Mocked<LeagueMatchupRepository>;
  let service: HostedTournamentService;

  beforeEach(() => {
    transactions = recordTransactions();
    const { track } = transactions;
    const tournament = buildTournament({
      staff: [{ sub: ORGANIZER, role: "organizer" }],
    });

    teamRepo = {
      findByIdOrNull: jest
        .fn()
        .mockResolvedValue({ _id: TEAM_ID, tournamentId: tournament.id }),
      delete: jest.fn(track("team.delete", () => undefined)),
    } as unknown as jest.Mocked<TeamRepository>;
    coachRepo = {
      findByIdOrNull: jest
        .fn()
        .mockResolvedValue({ _id: COACH_ID, teamId: TEAM_ID, leftAt: undefined }),
      deleteAllByTeam: jest.fn(track("coach.deleteAllByTeam", () => 1)),
    } as unknown as jest.Mocked<CoachRepository>;
    applicationRepo = {
      denyAllForTeam: jest.fn(track("application.denyAllForTeam", () => 1)),
    } as unknown as jest.Mocked<TournamentApplicationRepository>;
    matchupRepo = {
      findByStages: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;

    service = new HostedTournamentService(
      {
        findBySlug: jest.fn().mockResolvedValue(tournament),
      } as unknown as HostedTournamentRepository,
      {} as TierListRepository,
      teamRepo,
      coachRepo,
      applicationRepo,
      {} as DraftRepository,
      {
        findAllByTournament: jest.fn().mockResolvedValue([]),
      } as unknown as StageRepository,
      matchupRepo,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      transactions.runner,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  });

  it("deletes the team and its coaches and denies its applications, in one transaction", async () => {
    await service.removeParticipant(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      ORGANIZER,
      COACH_ID.toString(),
    );

    expect(transactions.log).toEqual([
      "begin",
      "team.delete",
      "coach.deleteAllByTeam",
      "application.denyAllForTeam",
      "commit",
    ]);
    expect(coachRepo.deleteAllByTeam).toHaveBeenCalledWith(TEAM_ID);
    expect(applicationRepo.denyAllForTeam).toHaveBeenCalledWith(
      TEAM_ID,
      ORGANIZER,
    );
  });

  it("refuses a coach who has already left the team", async () => {
    coachRepo.findByIdOrNull.mockResolvedValue({
      _id: COACH_ID,
      teamId: TEAM_ID,
      leftAt: new Date(),
    } as any);

    await expect(
      service.removeParticipant(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        ORGANIZER,
        COACH_ID.toString(),
      ),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COACH_NOT_FOUND.code });

    expect(transactions.log).toEqual([]);
  });

  it("refuses a team that has played", async () => {
    matchupRepo.findByStages.mockResolvedValue([{ _id: "m1" }] as any);

    await expect(
      service.removeParticipant(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        ORGANIZER,
        COACH_ID.toString(),
      ),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COACH_HAS_MATCHES.code });

    expect(transactions.log).toEqual([]);
  });
});

describe("HostedTournamentService settings", () => {
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let discordService: jest.Mocked<DiscordService>;
  let uploads: jest.Mocked<UploadsService>;
  let service: HostedTournamentService;
  let tournament: HostedTournament;
  let poolStatuses: string[];
  let resultsIn: boolean;

  beforeEach(() => {
    tournament = buildTournament({ logo: "tournament-logos/current.png" });
    poolStatuses = [];
    resultsIn = false;

    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament),
      updateSettings: jest.fn().mockResolvedValue(undefined),
      updateRules: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    tierListRepo = {
      findForTournament: jest.fn().mockResolvedValue(buildSettingsTierList()),
    } as unknown as jest.Mocked<TierListRepository>;
    discordService = {
      findTargetProblems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DiscordService>;
    uploads = {
      claimUpload: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<UploadsService>;

    service = new HostedTournamentService(
      tournamentRepo,
      tierListRepo,
      {
        countApprovedByTournament: jest.fn().mockResolvedValue(0),
      } as unknown as TeamRepository,
      {} as CoachRepository,
      {} as TournamentApplicationRepository,
      {
        findAllByTournament: jest.fn(async () =>
          poolStatuses.map((status) => ({ status })),
        ),
      } as unknown as DraftRepository,
      {} as StageRepository,
      {
        hasResultInTournament: jest.fn(async () => resultsIn),
      } as unknown as LeagueMatchupRepository,
      discordService,
      {} as S3Service,
      uploads,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
    (logWriter.record as jest.Mock).mockClear();
  });

  describe("rules", () => {
    const conduct = { title: "Conduct", body: "Be nice" };
    const save = (
      sections: Parameters<HostedTournamentService["updateRules"]>[3],
      shown?: Parameters<HostedTournamentService["updateRules"]>[4],
      sub = "auth0|owner",
    ) =>
      service.updateRules(LEAGUE_KEY, TOURNAMENT_KEY, sub, sections, shown);

    beforeEach(() => {
      tournament.rules = [conduct];
      tournament.rulesShown = { prizes: false };
    });

    it("shows anyone the writing, the choices and the settings", async () => {
      await expect(
        service.getRulesPage(LEAGUE_KEY, TOURNAMENT_KEY),
      ).resolves.toMatchObject({
        sections: [conduct],
        shown: { prizes: false },
        facts: { format: "Singles", draftCount: { min: 1, max: 6 } },
      });
    });

    it("still loads when the tier list is gone", async () => {
      tierListRepo.findForTournament.mockRejectedValue(
        new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND),
      );

      await expect(
        service.getRulesPage(LEAGUE_KEY, TOURNAMENT_KEY),
      ).resolves.toMatchObject({ facts: { tierList: null, tiers: [] } });
    });

    it("refuses a save from anyone but an organizer", async () => {
      await expect(
        save([conduct], undefined, "auth0|stranger"),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
      expect(tournamentRepo.updateRules).not.toHaveBeenCalled();
    });

    it("leaves the choices alone when a save does not send them", async () => {
      await save([conduct]);

      expect(tournamentRepo.updateRules).toHaveBeenCalledWith(
        tournament.id,
        [conduct],
        undefined,
      );
      expect(logWriter.record).not.toHaveBeenCalled();
    });

    it("logs a section moving topic or a choice changing", async () => {
      await save([{ ...conduct, topic: "matches" }]);
      expect(logWriter.record).toHaveBeenCalledTimes(1);

      await save([conduct], { prizes: true });
      expect(logWriter.record).toHaveBeenCalledTimes(2);
    });
  });

  describe("locks", () => {
    it("lets draft rules change before any pool starts, whatever the dates say", async () => {
      tournament.draftStart = new Date("2020-01-01T00:00:00.000Z");
      tournament.seasonStart = new Date("2020-01-02T00:00:00.000Z");

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        pointTotal: 120,
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
    });

    it("refuses a draft rule change once a pool has started, and saves nothing", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          pointTotal: 120,
          tradePointLimit: 5,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.SETTINGS_LOCKED.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
      expect(uploads.claimUpload).not.toHaveBeenCalled();
    });

    it("refuses a standings change once a result is in", async () => {
      resultsIn = true;

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          diffMode: tournament.diffMode === "game" ? "pokemon" : "game",
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.SETTINGS_LOCKED.code,
      });
    });

    it("refuses a clock type change once a pool has started, even unlocked", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          draftClock: { mode: "bank" },
          unlocked: ["draft"],
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("refuses a starting bank change once a pool has started", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          draftClock: { bank: { start: 7200 } },
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
    });

    it("lets the top-up and turn limit change while a pool drafts", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        draftClock: { bank: { perPick: 600, turnLimit: 3600 } },
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        expect.objectContaining({
          draftClock: expect.objectContaining({
            bank: expect.objectContaining({ perPick: 600, turnLimit: 3600 }),
          }),
        }),
      );
    });

    it("saves unenforced draft rules and a clock that waits", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        enforceBudget: false,
        enforceTierLimits: false,
        draftClock: { onTimeout: "wait" },
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        expect.objectContaining({
          enforceBudget: false,
          enforceTierLimits: false,
          draftClock: expect.objectContaining({ onTimeout: "wait" }),
        }),
      );
    });

    it("saves the platforms and logs their names", async () => {
      (logWriter.record as jest.Mock).mockClear();
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        platforms: ["scarlet-violet", "showdown"],
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        expect.objectContaining({ platforms: ["scarlet-violet", "showdown"] }),
      );
      expect(
        JSON.stringify((logWriter.record as jest.Mock).mock.calls),
      ).toContain('"after":["Pokémon Showdown","Scarlet & Violet"]');
    });

    it("refuses a largest bank smaller than the starting bank", async () => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          draftClock: { bank: { start: 7200, max: 3600 } },
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
    });

    it("lets standings change while a pool drafts but no result is in", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        standingsRules: { points: { win: 2, draw: 1, loss: 0 } },
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
    });

    it("accepts a locked change when its section was unlocked", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        pointTotal: 120,
        unlocked: ["draft"],
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
    });

    it("ignores a field resent unchanged", async () => {
      poolStatuses = ["IN_PROGRESS"];
      resultsIn = true;

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        diffMode: tournament.diffMode,
        name: "Renamed Cup",
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
    });

    it("leaves settings outside a locked section alone", async () => {
      poolStatuses = ["IN_PROGRESS"];
      resultsIn = true;

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        maxTeams: 16,
        matchSettings: { chat: false, coachReporting: true },
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
    });
  });

  describe("the action log", () => {
    it("records what changed", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        pointTotal: 120,
        reason: "League vote",
      });

      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        "auth0|owner",
        expect.objectContaining({
          type: "settings.changed",
          summary: "Changed point total",
          reason: "League vote",
          details: {
            changes: [
              {
                field: "pointTotal",
                label: "Point total",
                before: tournament.pointTotal ?? null,
                after: 120,
              },
            ],
          },
        }),
      );
    });

    it("records an unlock as its own entry", async () => {
      poolStatuses = ["IN_PROGRESS"];

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        pointTotal: 120,
        unlocked: ["draft"],
      });

      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        "auth0|owner",
        expect.objectContaining({
          type: "settings.unlocked",
          summary: "Unlocked Draft Rules to change it",
        }),
      );
    });

    it("records no unlock for a section the save did not change", async () => {
      poolStatuses = ["IN_PROGRESS"];
      resultsIn = true;

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        pointTotal: 120,
        unlocked: ["draft", "standings"],
      });

      const unlocks = (logWriter.record as jest.Mock).mock.calls.filter(
        ([, , entry]) => entry.type === "settings.unlocked",
      );
      expect(unlocks).toHaveLength(1);
      expect(unlocks[0][2]).toMatchObject({ target: { id: "draft" } });
    });

    it("logs that a long text setting changed without copying it", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        description: "New blurb",
      });

      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        "auth0|owner",
        expect.objectContaining({
          type: "settings.changed",
          details: {
            changes: [{ field: "description", label: "Description" }],
          },
        }),
      );
    });

    it("stays quiet when a saved setting did not change", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        name: tournament.name,
      });

      expect(logWriter.record).not.toHaveBeenCalled();
    });
  });

  describe("standings rules", () => {
    it("stores points and the tiebreaker order", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        standingsRules: {
          points: { win: 2, draw: 1, loss: 0 },
          tiebreakers: ["headToHead", "gameDiff"],
        },
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        expect.objectContaining({
          "standingsRules.points": { win: 2, draw: 1, loss: 0 },
          "standingsRules.tiebreakers": ["headToHead", "gameDiff"],
        }),
      );
    });

    it.each([
      ["a draw worth more than a win", { win: 1, draw: 2, loss: 0 }],
      ["a loss worth more than a draw", { win: 3, draw: 0, loss: 1 }],
    ])("refuses %s and saves nothing", async (_, points) => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          standingsRules: { points },
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("reports the effective rules, derived from the diff mode until customized", async () => {
      const settings = await service.getSettings(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "auth0|owner",
      );

      expect(settings).toMatchObject({
        standingsRules: {
          points: { win: 3, draw: 1, loss: 0 },
          tiebreakers: ["pokemonDiff", "gameDiff", "headToHead"],
        },
        standingsRulesCustomized: false,
      });
    });
  });

  describe("logo", () => {
    it("claims a new logo as the organizer's own tournament-logo upload", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        logo: "tournament-logos/new.png",
      });

      expect(uploads.claimUpload).toHaveBeenCalledWith(
        "tournament-logos/new.png",
        {
          uploadedBy: "auth0|owner",
          folder: UploadFolder.TOURNAMENT_LOGOS,
          relatedEntityId: tournament.id,
        },
      );
      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        expect.objectContaining({ logo: "tournament-logos/new.png" }),
      );
    });

    it("does not re-claim the logo the tournament already has", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        logo: "tournament-logos/current.png",
      });

      expect(uploads.claimUpload).not.toHaveBeenCalled();
    });

    it("clears the logo without claiming anything", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        logo: null,
      });

      expect(uploads.claimUpload).not.toHaveBeenCalled();
      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        expect.objectContaining({ logo: null }),
      );
    });

    it("saves nothing when the logo can't be claimed", async () => {
      uploads.claimUpload.mockRejectedValue(
        Object.assign(new Error("File not found"), { code: "FILE-003" }),
      );

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          logo: "team-logos/not-mine.png",
        }),
      ).rejects.toMatchObject({ code: "FILE-003" });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });
  });

  describe("getSettings", () => {
    it("throws FORBIDDEN for a non-organizer", async () => {
      await expect(
        service.getSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|stranger"),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    });

    it("returns the current settings for the organizer", async () => {
      const result = await service.getSettings(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "auth0|owner",
      );

      expect(result).toMatchObject({
        tierListId: "tier-1",
        format: "Singles",
        ruleset: "Gen9 NatDex",
        draftCount: { min: 1, max: 6 },
      });
    });
  });

  describe("updateSettings", () => {
    it("throws FORBIDDEN for a non-organizer", async () => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|stranger", {}),
      ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("validates the role and channel against the linked server, and saves nothing on a problem", async () => {
      discordService.findTargetProblems.mockResolvedValue([
        "The coach role can't be used: it carries moderator or admin permissions.",
      ]);
      const discordSettings = {
        coachRoleId: "222222222222222222",
        signUpChannelId: "333333333333333333",
      };

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          discordSettings,
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
      expect(discordService.findTargetProblems).toHaveBeenCalledWith({
        guildId: "guild-1",
        roleId: discordSettings.coachRoleId,
        channelIds: [discordSettings.signUpChannelId],
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    describe("visibility", () => {
      it("refuses a private tournament with open sign-ups", async () => {
        await expect(
          service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
            visibility: "private",
          }),
        ).rejects.toMatchObject({
          code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
        });
        expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
      });

      it("advertises only a public tournament with open sign-ups", async () => {
        tournamentRepo.findBySlug.mockResolvedValue(
          buildTournament({ signUpAccess: "invite" }),
        );
        await expect(
          service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
            advertised: true,
          }),
        ).rejects.toMatchObject({
          code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
        });
      });

      it("makes a private tournament's link when it has none", async () => {
        tournamentRepo.findBySlug.mockResolvedValue(
          buildTournament({ signUpAccess: "invite", signUpToken: undefined }),
        );

        await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          visibility: "private",
        });

        const [, update] = tournamentRepo.updateSettings.mock.calls[0];
        expect(update).toMatchObject({ visibility: "private" });
        expect(update["signUpToken"]).toEqual(expect.any(String));
      });

      it("still lets a completed tournament change only its visibility", async () => {
        tournamentRepo.findBySlug.mockResolvedValue(
          buildTournament({
            phase: "completed",
            completedAt: new Date(),
            signUpAccess: "closed",
          }),
        );

        await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          visibility: "private",
          reason: "Keeping it in-house",
        });
        expect(tournamentRepo.updateSettings).toHaveBeenCalled();

        await expect(
          service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
            name: "Renamed",
          }),
        ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COMPLETED.code });
      });
    });

    it("writes only the editable Discord fields, never the linked server", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        discordSettings: {
          guildId: "999999999999999999",
          coachRoleId: "222222222222222222",
          autoGrantCoachRole: false,
        } as never,
      });

      const [, update] = tournamentRepo.updateSettings.mock.calls[0];
      expect(update).toEqual({
        "discordSettings.coachRoleId": "222222222222222222",
        "discordSettings.signUpChannelId": null,
        "discordSettings.autoGrantCoachRole": false,
      });
    });

    it("changes only the season channels it was sent, and clears one with null", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        discordSettings: { roundsChannelId: "444444444444444444" },
      });
      const [, update] = tournamentRepo.updateSettings.mock.calls[0];
      expect(update).toMatchObject({
        "discordSettings.roundsChannelId": "444444444444444444",
      });
      expect(update).not.toHaveProperty(["discordSettings.resultsChannelId"]);
      expect(discordService.findTargetProblems).toHaveBeenLastCalledWith(
        expect.objectContaining({
          channelIds: [undefined, "444444444444444444"],
        }),
      );

      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          discordSettings: { guildId: "guild-1", tradesChannelId: "channel-2" },
        }),
      );
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        discordSettings: { tradesChannelId: null },
      });
      expect(tournamentRepo.updateSettings.mock.calls[1][1]).toMatchObject({
        "discordSettings.tradesChannelId": null,
      });
    });

    it("rejects tierRequirements before a tier list is attached", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ tierListId: "", format: null, ruleset: null }),
      );

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          tierRequirements: [{ tierId: tierId("Tier A"), required: 1 }],
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.TIER_LIST_REQUIRED.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("saves settings that don't depend on a tier list before one is attached", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({ tierListId: "", format: null, ruleset: null }),
      );

      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        name: "Summer Cup",
      });

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        "tournament-1",
        expect.objectContaining({ name: "Summer Cup" }),
      );
    });

    it("rejects tierRequirements naming a tier that doesn't exist on the tier list", async () => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          tierRequirements: [{ tierId: tierId("Nonexistent"), required: 1 }],
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("rejects tierRequirements whose total exceeds the effective roster max", async () => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          draftCount: { min: 1, max: 2 },
          tierRequirements: [{ tierId: tierId("S"), required: 3 }],
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("refuses to point the tournament at another tier list from settings", async () => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          tierListId: new Types.ObjectId().toString(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION.INVALID_PARAMS.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("rejects lowering the roster max below the saved requirements", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(
        buildTournament({
          tierRequirements: [
            new TierRequirement({ tierId: tierId("S"), required: 3 }),
          ],
        }),
      );

      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          draftCount: { min: 1, max: 2 },
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("rejects a roster minimum above the maximum", async () => {
      await expect(
        service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
          draftCount: { min: 8, max: 6 },
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.TOURNAMENT.INVALID_SETTINGS.code,
      });
    });

    it("does not load the tier list for a save that touches no roster rule", async () => {
      await service.updateSettings(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner", {
        name: "Summer Cup",
      });

      expect(tierListRepo.findForTournament).not.toHaveBeenCalled();
      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
    });

    it("persists only the provided keys on a valid update", async () => {
      const result = await service.updateSettings(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "auth0|owner",
        { pointTotal: 100, tierRequirements: [{ tierId: tierId("S"), required: 1 }] },
      );

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        tournament.id,
        {
          pointTotal: 100,
          tierRequirements: [{ tierId: tierId("S"), required: 1 }],
        },
      );
      expect(result).toEqual({ message: "Settings saved." });
    });
  });
});

describe("HostedTournamentService coach details", () => {
  const COACH_ID = new Types.ObjectId();
  const TEAM_ID = new Types.ObjectId();

  let coachRepo: jest.Mocked<CoachRepository>;
  let applicationRepo: jest.Mocked<TournamentApplicationRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let service: HostedTournamentService;

  beforeEach(() => {
    const tournament = buildTournament();
    coachRepo = {
      findByIdOrNull: jest.fn().mockResolvedValue({
        _id: COACH_ID,
        auth0Id: "auth0|coach",
        teamId: TEAM_ID,
        name: "Ash",
      }),
      update: jest.fn(async (_id: unknown, changes: { name?: string }) => ({
        _id: COACH_ID,
        name: changes.name ?? "Ash",
      })),
    } as unknown as jest.Mocked<CoachRepository>;
    applicationRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
      findBlockingApplication: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<TournamentApplicationRepository>;
    teamRepo = {
      findByIdOrNull: jest.fn().mockResolvedValue({
        _id: TEAM_ID,
        tournamentId: { toString: () => tournament.id },
      }),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TeamRepository>;

    service = new HostedTournamentService(
      {
        findBySlug: jest.fn().mockResolvedValue(tournament),
      } as unknown as HostedTournamentRepository,
      {} as TierListRepository,
      teamRepo,
      coachRepo,
      applicationRepo,
      {} as DraftRepository,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  });

  it("throws FORBIDDEN for someone who is neither organizer nor the coach", async () => {
    await expect(
      service.updateCoachDetails(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        COACH_ID.toString(),
        "auth0|stranger",
        { name: "New Name" },
      ),
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    expect(coachRepo.update).not.toHaveBeenCalled();
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("throws FORBIDDEN for a coach who has left the team", async () => {
    coachRepo.findByIdOrNull.mockResolvedValue({
      _id: COACH_ID,
      auth0Id: "auth0|coach",
      teamId: TEAM_ID,
      leftAt: new Date(),
    } as never);

    await expect(
      service.updateCoachDetails(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        COACH_ID.toString(),
        "auth0|coach",
        { timezone: "UTC+1" },
      ),
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    expect(coachRepo.update).not.toHaveBeenCalled();
  });

  it("lets the coach edit their own details", async () => {
    await service.updateCoachDetails(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      COACH_ID.toString(),
      "auth0|coach",
      { timezone: "UTC+1" },
    );

    expect(coachRepo.update).toHaveBeenCalledWith(COACH_ID, {
      timezone: "UTC+1",
    });
  });

  it("lets an organizer edit a coach's details", async () => {
    await service.updateCoachDetails(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      COACH_ID.toString(),
      "auth0|owner",
      { name: "Ash" },
    );

    expect(coachRepo.update).toHaveBeenCalledWith(COACH_ID, { name: "Ash" });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("goes back to the coach's display name when the nickname is cleared", async () => {
    const result = await service.updateCoachDetails(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      COACH_ID.toString(),
      "auth0|coach",
      { name: "" },
    );

    expect(userService.displayNameOf).toHaveBeenCalledWith("auth0|coach");
    expect(coachRepo.update).toHaveBeenCalledWith(COACH_ID, {
      name: "Ash Display",
    });
    expect(result.name).toBe("Ash Display");
  });

  it("writes nothing when the payload is empty", async () => {
    await service.updateCoachDetails(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      COACH_ID.toString(),
      "auth0|owner",
      {},
    );

    expect(coachRepo.update).not.toHaveBeenCalled();
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  describe("editing a coach's details", () => {
    beforeEach(() => {
      coachRepo.findByIdOrNull.mockResolvedValue({
        _id: COACH_ID,
        auth0Id: "auth0|coach",
        teamId: TEAM_ID,
        discordId: "123456789012345678",
        discordName: "ash_k",
      } as never);
    });

    it("saves the details a coach sends", async () => {
      await service.updateCoachDetails(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        COACH_ID.toString(),
        "auth0|coach",
        { gameName: "AshK2" },
      );

      expect(coachRepo.update).toHaveBeenCalledWith(COACH_ID, {
        gameName: "AshK2",
      });
    });

    it("still lets an organizer edit other details", async () => {
      await service.updateCoachDetails(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        COACH_ID.toString(),
        "auth0|owner",
        { timezone: "UTC+1" },
      );

      expect(coachRepo.update).toHaveBeenCalledWith(COACH_ID, {
        timezone: "UTC+1",
      });
    });

  });

  it("refuses a coach whose team belongs to another tournament", async () => {
    teamRepo.findByIdOrNull.mockResolvedValue({
      _id: TEAM_ID,
      tournamentId: { toString: () => "another-tournament" },
    } as never);

    await expect(
      service.updateCoachDetails(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        COACH_ID.toString(),
        "auth0|owner",
        { name: "Ash" },
      ),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COACH_NOT_FOUND.code });
  });
});

describe("HostedTournamentService updateTeam", () => {
  const TEAM_ID = new Types.ObjectId();
  const ROUND_ID = new Types.ObjectId();

  let teamRepo: jest.Mocked<TeamRepository>;
  let coachRepo: jest.Mocked<CoachRepository>;
  let uploads: jest.Mocked<UploadsService>;
  let service: HostedTournamentService;
  let current: Record<string, any>;
  let names: NamedTeam[];
  let tournament: HostedTournament;

  function coach(auth0Id: string, leftAt?: Date) {
    return { _id: new Types.ObjectId(), auth0Id, name: auth0Id, leftAt };
  }

  beforeEach(() => {
    tournament = buildTournament({
      rounds: [{ _id: ROUND_ID, name: "Week 1" }] as any,
      currentRoundIndex: 0,
    });
    const primary = coach("auth0|primary");
    names = [];
    uploads = {
      claimUpload: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<UploadsService>;
    current = {
      _id: TEAM_ID,
      slug: "team-rocket",
      teamName: "Team Rocket",
      logo: "team-logos/current.png",
      primaryCoach: primary,
      coaches: [
        primary,
        coach("auth0|co-coach"),
        coach("auth0|former", new Date()),
      ],
    };
    teamRepo = {
      findBySlug: jest.fn(async () => ({ ...current })),
      findById: jest.fn(async () => ({ ...current })),
      update: jest.fn(async (_id, data: { teamName?: string; logo?: string; nameLockedBy?: string | null }) => {
        if (data.nameLockedBy === null) delete current.nameLockedBy;
        else if (data.nameLockedBy !== undefined) current.nameLockedBy = data.nameLockedBy;
        if (data.teamName !== undefined) {
          current.teamName = data.teamName;
          current.baseName = data.teamName;
          delete current.nameVariant;
        }
        if (data.logo !== undefined) current.logo = data.logo;
        return { ...current };
      }),
      findNamesByTournament: jest.fn(async () => names),
      setNameVariants: jest.fn(async (assignments: TeamNameAssignment[]) => {
        const own = assignments.find(
          (assignment) => assignment.id === TEAM_ID.toString(),
        );
        if (own) {
          current.teamName = own.teamName;
          current.nameVariant = own.variant;
        }
      }),
    } as unknown as jest.Mocked<TeamRepository>;
    coachRepo = {} as unknown as jest.Mocked<CoachRepository>;

    service = new HostedTournamentService(
      {
        findBySlug: jest.fn().mockResolvedValue(tournament),
      } as unknown as HostedTournamentRepository,
      {} as TierListRepository,
      teamRepo,
      coachRepo,
      {} as TournamentApplicationRepository,
      {} as DraftRepository,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      {} as DiscordService,
      {} as S3Service,
      uploads,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  });

  it("reuses a saved team's name and logo without claiming the upload again", async () => {
    const savedId = new Types.ObjectId().toString();
    identityRepo.findOwned.mockResolvedValue({
      id: savedId,
      name: "Old Owls",
      logo: "team-logos/owls.png",
    });

    const result = await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|primary",
      { identity: { saved: savedId } },
    );

    expect(identityRepo.findOwned).toHaveBeenCalledWith(savedId, "auth0|primary");
    expect(uploads.claimUpload).not.toHaveBeenCalled();
    expect(result).toEqual({
      nameLocked: false,
      teamName: "Old Owls",
      baseName: "Old Owls",
      logo: "team-logos/owls.png",
    });
  });

  it("refuses a saved team that is not the caller's", async () => {
    await expect(
      service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary", {
        identity: { saved: new Types.ObjectId().toString() },
        logo: "team-logos/smuggled.png",
      }),
    ).rejects.toMatchObject({ code: ErrorCodes.VALIDATION.INVALID_PARAMS.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("never falls back to a sent logo when the saved team has none", async () => {
    identityRepo.findOwned.mockResolvedValue({
      id: "x",
      name: "Plain Pidgeys",
      logo: undefined,
    });

    await service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary", {
      identity: { saved: new Types.ObjectId().toString() },
      logo: "team-logos/smuggled.png",
    });

    expect(uploads.claimUpload).not.toHaveBeenCalled();
    expect(teamRepo.update).toHaveBeenCalledWith(
      TEAM_ID,
      expect.not.objectContaining({ logo: expect.anything() }),
    );
  });

  it("saves a coach's new name to their own list and links the team to it", async () => {
    await service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|co-coach", {
      teamName: "Team Aqua",
    });

    expect(identityRepo.record).toHaveBeenCalledWith(
      "auth0|co-coach",
      "Team Aqua",
      "team-logos/current.png",
    );
    expect(teamRepo.update).toHaveBeenCalledWith(
      TEAM_ID,
      expect.objectContaining({ identityId: IDENTITY_ID }),
    );
  });

  it("keeps an organizer's rename out of their list and unlinks the team", async () => {
    await service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|owner", {
      teamName: "Team Aqua",
    });

    expect(identityRepo.record).not.toHaveBeenCalled();
    expect(teamRepo.update).toHaveBeenCalledWith(
      TEAM_ID,
      expect.objectContaining({ identityId: null }),
    );
  });

  it("keeps a co-coach off a team linked to another coach's identity", async () => {
    current.identityId = IDENTITY_ID;
    identityRepo.ownerOf.mockResolvedValue("auth0|primary");

    await expect(
      service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|co-coach", {
        teamName: "Team Aqua",
      }),
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("lets the identity's owner change a linked team", async () => {
    current.identityId = IDENTITY_ID;
    identityRepo.ownerOf.mockResolvedValue("auth0|primary");

    await service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary", {
      teamName: "Team Aqua",
    });

    expect(identityRepo.record).toHaveBeenCalledWith(
      "auth0|primary",
      "Team Aqua",
      "team-logos/current.png",
    );
  });

  it("lets an organizer override a linked team, unlinking it", async () => {
    current.identityId = IDENTITY_ID;
    identityRepo.ownerOf.mockResolvedValue("auth0|primary");

    await service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|owner", {
      logo: "team-logos/new.png",
    });

    expect(identityRepo.record).not.toHaveBeenCalled();
    expect(teamRepo.update).toHaveBeenCalledWith(
      TEAM_ID,
      expect.objectContaining({
        identityId: null,
        nameLockedBy: "auth0|owner",
        logo: "team-logos/new.png",
      }),
    );
  });

  it("keeps every coach, even the owner, off a team an organizer named", async () => {
    current.identityId = IDENTITY_ID;
    current.nameLockedBy = "auth0|owner";
    identityRepo.ownerOf.mockResolvedValue("auth0|primary");

    await expect(
      service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary", {
        teamName: "Rude Name",
      }),
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("lets an organizer lift the lock", async () => {
    current.nameLockedBy = "auth0|owner";

    const result = await service.unlockTeamName(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|owner",
    );

    expect(teamRepo.update).toHaveBeenCalledWith(TEAM_ID, { nameLockedBy: null });
    expect(result.nameLocked).toBe(false);
  });

  it("keeps coaches from lifting the lock", async () => {
    current.nameLockedBy = "auth0|owner";

    await expect(
      service.unlockTeamName(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary"),
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("locks the name and logo once the tournament is completed", async () => {
    tournament.completedAt = new Date();

    await expect(
      service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary", {
        teamName: "Team Aqua",
      }),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.COMPLETED.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it.each([
    ["the primary coach", "auth0|primary"],
    ["a co-coach", "auth0|co-coach"],
    ["an organizer", "auth0|owner"],
  ])("lets %s rename the team, recording the change", async (_, sub) => {
    const result = await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      sub,
      { teamName: "Team Aqua" },
    );

    expect(teamRepo.update).toHaveBeenCalledWith(TEAM_ID, {
      identityId: sub === "auth0|owner" ? null : IDENTITY_ID,
      ...(sub === "auth0|owner" ? { nameLockedBy: sub } : {}),
      teamName: "Team Aqua",
      nameChange: {
        from: "Team Rocket",
        to: "Team Aqua",
        roundId: ROUND_ID,
        reason: "Renamed",
        changedBy: sub,
      },
    });
    expect(result.teamName).toBe("Team Aqua");
  });

  it.each([
    ["a stranger", "auth0|stranger"],
    ["a coach who has left", "auth0|former"],
  ])("refuses %s", async (_, sub) => {
    await expect(
      service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", sub, {
        teamName: "Takeover",
      }),
    ).rejects.toMatchObject({ code: ErrorCodes.AUTH.FORBIDDEN.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("claims a new logo as the caller's own team-logo upload", async () => {
    await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|co-coach",
      { logo: "team-logos/new.png" },
    );

    expect(uploads.claimUpload).toHaveBeenCalledWith("team-logos/new.png", {
      uploadedBy: "auth0|co-coach",
      folder: UploadFolder.TEAM_LOGOS,
      relatedEntityId: TEAM_ID.toString(),
    });
    expect(teamRepo.update).toHaveBeenCalledWith(TEAM_ID, {
      identityId: IDENTITY_ID,
      logo: "team-logos/new.png",
    });
  });

  it("leaves the team alone when the logo can't be claimed", async () => {
    uploads.claimUpload.mockRejectedValue(
      Object.assign(new Error("File not found"), { code: "FILE-003" }),
    );

    await expect(
      service.updateTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-rocket", "auth0|primary", {
        teamName: "Team Aqua",
        logo: "team-logos/someone-elses.png",
      }),
    ).rejects.toMatchObject({ code: "FILE-003" });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("writes nothing when neither the name nor the logo changed", async () => {
    const result = await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|primary",
      { teamName: "Team Rocket", logo: "team-logos/current.png" },
    );

    expect(uploads.claimUpload).not.toHaveBeenCalled();
    expect(teamRepo.update).not.toHaveBeenCalled();
    expect(result).toEqual({
      nameLocked: false,
      teamName: "Team Rocket",
      baseName: "Team Rocket",
      logo: "team-logos/current.png",
    });
  });

  it("switches to an identity's name and logo without claiming an upload", async () => {
    const result = await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|primary",
      { identity: { pack: "starter", id: "sinnoh-jazz" } },
    );

    expect(uploads.claimUpload).not.toHaveBeenCalled();
    expect(teamRepo.update).toHaveBeenCalledWith(
      TEAM_ID,
      expect.objectContaining({
        teamName: "Sinnoh Jazz",
        logo: "logo-packs/starter/sinnoh-jazz.webp",
      }),
    );
    expect(result).toEqual({
      nameLocked: false,
      teamName: "Sinnoh Jazz",
      baseName: "Sinnoh Jazz",
      logo: "logo-packs/starter/sinnoh-jazz.webp",
    });
  });

  it("letters a rename that lands on a name another team holds", async () => {
    names = [
      { id: new Types.ObjectId().toString(), baseName: "Sturdy Shedinjas" },
      { id: TEAM_ID.toString(), baseName: "Sturdy Shedinjas" },
    ];

    const result = await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|primary",
      { teamName: "Sturdy Shedinjas" },
    );

    expect(teamRepo.setNameVariants).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      nameLocked: false,
      teamName: "Sturdy Shedinjas Y",
      baseName: "Sturdy Shedinjas",
      logo: "team-logos/current.png",
    });
  });

  it("treats sending back the lettered name as no change", async () => {
    Object.assign(current, {
      teamName: "Sturdy Shedinjas X",
      baseName: "Sturdy Shedinjas",
      nameVariant: 0,
    });

    await service.updateTeam(
      LEAGUE_KEY,
      TOURNAMENT_KEY,
      "team-rocket",
      "auth0|primary",
      { teamName: "Sturdy Shedinjas X" },
    );

    expect(teamRepo.update).not.toHaveBeenCalled();
  });
});

describe("HostedTournamentService team identity library", () => {
  const ACTIVE_TEAM = new Types.ObjectId();
  const DONE_TEAM = new Types.ObjectId();
  const ACTIVE_ID = new Types.ObjectId().toString();
  const DONE_ID = new Types.ObjectId().toString();
  const ROUND_ID = new Types.ObjectId();

  let teamRepo: jest.Mocked<TeamRepository>;
  let service: HostedTournamentService;

  beforeEach(() => {
    const active = buildTournament({
      id: ACTIVE_ID,
      rounds: [{ _id: ROUND_ID, name: "Week 1" }] as any,
      currentRoundIndex: 0,
    });
    const done = buildTournament({ id: DONE_ID, completedAt: new Date() });
    teamRepo = {
      findLinkedToIdentity: jest.fn().mockResolvedValue([
        {
          id: ACTIVE_TEAM,
          tournamentId: new Types.ObjectId(ACTIVE_ID),
          teamName: "Owls",
          baseName: "Owls",
        },
        {
          id: DONE_TEAM,
          tournamentId: new Types.ObjectId(DONE_ID),
          teamName: "Owls",
          baseName: "Owls",
        },
      ]),
      update: jest.fn().mockResolvedValue({}),
      findNamesByTournament: jest.fn().mockResolvedValue([]),
      setNameVariants: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TeamRepository>;
    identityRepo.rename.mockResolvedValue({
      id: IDENTITY_ID.toString(),
      name: "Night Owls",
      logo: "team-logos/o.png",
    });

    service = new HostedTournamentService(
      {
        findById: jest.fn(async (id: string) =>
          id === ACTIVE_ID ? active : done,
        ),
      } as unknown as HostedTournamentRepository,
      {} as TierListRepository,
      teamRepo,
      {} as CoachRepository,
      {} as TournamentApplicationRepository,
      {} as DraftRepository,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  });

  it("renames every linked team in a tournament still running, and leaves completed ones alone", async () => {
    const result = await service.renameIdentity(
      SUB,
      IDENTITY_ID.toString(),
      "Night Owls",
    );

    expect(identityRepo.rename).toHaveBeenCalledWith(
      IDENTITY_ID.toString(),
      SUB,
      "Night Owls",
    );
    expect(teamRepo.update).toHaveBeenCalledTimes(1);
    expect(teamRepo.update).toHaveBeenCalledWith(ACTIVE_TEAM, {
      teamName: "Night Owls",
      nameChange: {
        from: "Owls",
        to: "Night Owls",
        roundId: ROUND_ID,
        reason: "Renamed",
        changedBy: SUB,
      },
    });
    expect(teamRepo.setNameVariants).toHaveBeenCalledTimes(1);
    expect(result.name).toBe("Night Owls");
  });

  it("touches no team when the owner check fails", async () => {
    identityRepo.rename.mockRejectedValue(
      Object.assign(new Error("not yours"), { code: "TID-001" }),
    );

    await expect(
      service.renameIdentity(SUB, IDENTITY_ID.toString(), "Night Owls"),
    ).rejects.toMatchObject({ code: "TID-001" });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("unlinks running teams when the identity is deleted, keeping their name and logo", async () => {
    await service.removeIdentity(SUB, IDENTITY_ID.toString());

    expect(identityRepo.remove).toHaveBeenCalledWith(IDENTITY_ID.toString(), SUB);
    expect(teamRepo.update).toHaveBeenCalledTimes(1);
    expect(teamRepo.update).toHaveBeenCalledWith(ACTIVE_TEAM, { identityId: null });
  });
});

describe("HostedTournamentService assignTeams", () => {
  const ORGANIZER = "auth0|owner";
  const POOL_ID = new Types.ObjectId();

  let tournament: HostedTournament;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let applicationRepo: jest.Mocked<TournamentApplicationRepository>;
  let service: HostedTournamentService;
  let seatLateTeams: jest.Mock;
  const LIVE_POOL_ID = new Types.ObjectId();

  let teams: {
    _id: Types.ObjectId;
    slug: string;
    status: string;
    teamName: string;
    draftId?: Types.ObjectId;
  }[];

  function addTeam(status: string, draftId?: Types.ObjectId) {
    const team = {
      _id: new Types.ObjectId(),
      slug: `team-${teams.length + 1}`,
      teamName: `Team ${teams.length + 1}`,
      status,
      draftId,
    };
    teams.push(team);
    return team;
  }

  beforeEach(() => {
    tournament = buildTournament({ maxTeams: 2 });
    teams = [];
    seatLateTeams = jest.fn().mockResolvedValue([]);
    (logWriter.record as jest.Mock).mockClear();

    teamRepo = {
      findAllByTournament: jest.fn(async () => teams),
      countApprovedByTournament: jest.fn().mockResolvedValue(1),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TeamRepository>;
    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament),
      bumpRosterVersion: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;

    applicationRepo = {
      approvePendingForTeam: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<TournamentApplicationRepository>;

    service = new HostedTournamentService(
      tournamentRepo,
      {} as TierListRepository,
      teamRepo,
      {} as CoachRepository,
      applicationRepo,
      {
        findAllByTournament: jest.fn().mockResolvedValue([
          { _id: POOL_ID, slug: "pool-a" },
          {
            _id: LIVE_POOL_ID,
            slug: "pool-live",
            name: "Live Pool",
            sequentialTurns: true,
            status: "IN_PROGRESS",
          },
        ]),
        seatLateTeams,
      } as unknown as DraftRepository,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  });

  it("moves a team into a pool", async () => {
    const team = addTeam("approved");

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, poolSlug: "pool-a", status: "approved" },
    ]);

    expect(teamRepo.update).toHaveBeenCalledWith(team._id, {
      draftId: POOL_ID,
      status: "approved",
    });
  });

  it("draws a slot for a team joining a pool whose order is already drawn", async () => {
    const team = addTeam("approved");
    seatLateTeams.mockResolvedValue([
      {
        pool: { slug: "pool-a", name: "Pool A" },
        team: { teamName: team.teamName },
        position: 2,
      },
    ]);

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, poolSlug: "pool-a", status: "approved" },
    ]);

    expect(seatLateTeams).toHaveBeenCalledWith([POOL_ID.toString()]);
    expect(logWriter.record).toHaveBeenCalledWith(
      tournament,
      ORGANIZER,
      expect.objectContaining({
        summary: `Drew pick 3 of Pool A for ${team.teamName} at random`,
      }),
    );
  });

  it("looks the teams up once, not once per assignment", async () => {
    const first = addTeam("approved");
    const second = addTeam("approved");

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: first.slug, poolSlug: "pool-a", status: "approved" },
      { teamSlug: second.slug, poolSlug: "pool-a", status: "approved" },
    ]);

    expect(teamRepo.findAllByTournament).toHaveBeenCalledTimes(1);
    expect(teamRepo.findAllByTournament).toHaveBeenCalledWith(tournament.id);
  });

  it("writes nothing and names the teams it could not resolve", async () => {
    const known = addTeam("approved");

    await expect(
      service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
        { teamSlug: known.slug, poolSlug: "pool-a", status: "approved" },
        { teamSlug: "other-tournaments-team", status: "approved" },
      ]),
    ).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.ASSIGNMENT_TEAMS_NOT_FOUND.code,
      details: { teamSlugs: ["other-tournaments-team"] },
    });

    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("writes nothing when a pool does not exist, even after valid entries", async () => {
    const first = addTeam("approved");
    const second = addTeam("approved");

    await expect(
      service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
        { teamSlug: first.slug, poolSlug: "pool-a", status: "approved" },
        { teamSlug: second.slug, poolSlug: "missing-pool", status: "approved" },
      ]),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.POOL_NOT_FOUND.code });

    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("refuses to reinstate dropped teams past maxTeams", async () => {
    const first = addTeam("dropped");
    const second = addTeam("dropped");

    await expect(
      service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
        { teamSlug: first.slug, status: "approved" },
        { teamSlug: second.slug, status: "approved" },
      ]),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.FULL.code });

    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("reinstates a dropped team while there is room", async () => {
    const team = addTeam("dropped");

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, status: "approved" },
    ]);

    expect(teamRepo.update).toHaveBeenCalledWith(team._id, {
      draftId: null,
      status: "approved",
    });
  });

  it("refuses to drop a team without a reason", async () => {
    const team = addTeam("approved", LIVE_POOL_ID);

    await expect(
      service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
        { teamSlug: team.slug, poolSlug: "pool-live", status: "dropped", reason: "  " },
      ]),
    ).rejects.toMatchObject({
      code: ErrorCodes.TOURNAMENT.DROP_REASON_REQUIRED.code,
    });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("records an organizer drop and closes it when the team is restored", async () => {
    const team = Object.assign(addTeam("approved", LIVE_POOL_ID), {
      primaryCoach: { auth0Id: "auth0|ash" },
    });

    (silentEvents.emit as jest.Mock).mockClear();

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      {
        teamSlug: team.slug,
        poolSlug: "pool-live",
        status: "dropped",
        reason: " No-showed twice ",
      },
    ]);

    expect(drops.record).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: team._id,
        coach: "auth0|ash",
        source: "organizer",
        droppedBy: ORGANIZER,
        reason: "No-showed twice",
      }),
    );
    expect(logWriter.record).toHaveBeenCalledWith(
      expect.anything(),
      ORGANIZER,
      expect.not.objectContaining({ reason: expect.anything() }),
    );
    expect(silentEvents.emit).toHaveBeenCalledWith(
      TOURNAMENT_EVENTS.teamsDropped,
      expect.objectContaining({ poolIds: [LIVE_POOL_ID.toString()] }),
    );

    team.status = "dropped";
    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, poolSlug: "pool-live", status: "approved" },
    ]);

    expect(drops.markRestored).toHaveBeenCalledWith(team._id, ORGANIZER);
    expect(applicationRepo.approvePendingForTeam).toHaveBeenCalledWith(
      team._id,
      ORGANIZER,
    );
  });

  it("bumps the roster version before counting, so concurrent reinstatements conflict", async () => {
    const order: string[] = [];
    tournamentRepo.bumpRosterVersion.mockImplementation(async () => {
      order.push("bump");
    });
    teamRepo.countApprovedByTournament.mockImplementation(async () => {
      order.push("count");
      return 1;
    });
    const team = addTeam("dropped");

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, status: "approved" },
    ]);

    expect(order).toEqual(["bump", "count"]);
  });

  it("leaves the roster version alone when nothing is reinstated", async () => {
    const team = addTeam("approved");

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, poolSlug: "pool-a", status: "approved" },
    ]);

    expect(tournamentRepo.bumpRosterVersion).not.toHaveBeenCalled();
  });

  it("does not count an already-approved team against the limit", async () => {
    teamRepo.countApprovedByTournament.mockResolvedValue(2);
    const team = addTeam("approved");

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      { teamSlug: team.slug, poolSlug: "pool-a", status: "approved" },
    ]);

    expect(teamRepo.countApprovedByTournament).not.toHaveBeenCalled();
    expect(teamRepo.update).toHaveBeenCalledTimes(1);
  });

  it("refuses to move a team out of a pool that is drafting in turns", async () => {
    const team = addTeam("approved", LIVE_POOL_ID);

    await expect(
      service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
        { teamSlug: team.slug, poolSlug: "pool-a", status: "approved" },
      ]),
    ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it("refuses to move a team into a pool that is drafting in turns", async () => {
    const team = addTeam("approved", POOL_ID);

    await expect(
      service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
        { teamSlug: team.slug, poolSlug: "pool-live", status: "approved" },
      ]),
    ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
  });

  it("still drops a team that stays in a pool drafting in turns", async () => {
    const team = addTeam("approved", LIVE_POOL_ID);

    await service.assignTeams(LEAGUE_KEY, TOURNAMENT_KEY, ORGANIZER, [
      {
        teamSlug: team.slug,
        poolSlug: "pool-live",
        status: "dropped",
        reason: "Inactive",
      },
    ]);

    expect(teamRepo.update).toHaveBeenCalledWith(team._id, {
      draftId: LIVE_POOL_ID,
      status: "dropped",
    });
  });
});

describe("HostedTournamentService teams", () => {
  const TEAM_ID = new Types.ObjectId();
  const OTHER_TEAM_ID = new Types.ObjectId();

  function buildTeam(
    id: Types.ObjectId,
    teamName: string,
    pokemonIds: string[],
  ) {
    const coach = {
      _id: new Types.ObjectId(),
      name: `${teamName} coach`,
      auth0Id: `auth0|${teamName.toLowerCase().replace(/\s+/g, "-")}`,
    };
    return {
      _id: id,
      slug: `${teamName.toLowerCase().replace(/\s+/g, "-")}-slug`,
      teamName,
      status: "approved",
      coach,
      primaryCoach: coach,
      pickLog: pokemonIds.map((pokemonId) => ({ pokemon: { id: pokemonId } })),
    };
  }

  function buildRosterTierList() {
    return buildSettingsTierList({
      pokemon: new Map([
        ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ["eevee", new TierListPokemon({ name: "Eevee", tierId: tierId("A") })],
        ["snorlax", new TierListPokemon({ name: "Snorlax", tierId: tierId("A") })],
      ]),
    });
  }

  function buildService(overrides: {
    tournament: HostedTournament;
    teams?: unknown[];
    stages?: unknown[];
    team?: unknown;
    drafts?: unknown[];
  }) {
    const tierList = buildRosterTierList();
    const tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(overrides.tournament),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    const tierListRepo = {
      findForTournament: jest.fn().mockResolvedValue(tierList),
    } as unknown as jest.Mocked<TierListRepository>;
    const teamRepo = {
      findAllByTournament: jest.fn().mockResolvedValue(overrides.teams ?? []),
      findById: jest.fn().mockResolvedValue(overrides.team),
      findBySlug: jest.fn().mockResolvedValue(overrides.team),
      isCoachSeatedInTournament: jest.fn().mockResolvedValue(false),
    } as unknown as jest.Mocked<TeamRepository>;
    const drafts = (overrides.drafts ?? []) as { _id: Types.ObjectId }[];
    const draftRepo = {
      draftPositions: jest.fn().mockResolvedValue(new Map()),
      findAllByTournament: jest.fn().mockResolvedValue(drafts),
      seatLateTeams: jest.fn().mockResolvedValue([]),
      findById: jest.fn(async (id: Types.ObjectId) =>
        drafts.find((draft) => draft._id.equals(id)) ?? null,
      ),
      findTournament: jest
        .fn()
        .mockResolvedValue(Object.assign(overrides.tournament, { tierList })),
    } as unknown as jest.Mocked<DraftRepository>;
    const stageRepo = {
      findAllByTournament: jest.fn().mockResolvedValue(overrides.stages ?? []),
      teamIdsInSeedOrder: jest.fn().mockReturnValue([]),
    } as unknown as jest.Mocked<StageRepository>;
    (teamRepo as any).findManyByIds = jest.fn().mockResolvedValue([]);
    const matchupRepo = {
      findByStages: jest.fn().mockResolvedValue([]),
      findByRoundsInStage: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueMatchupRepository>;

    const service = new HostedTournamentService(
      tournamentRepo,
      tierListRepo,
      teamRepo,
      {} as CoachRepository,
      {} as TournamentApplicationRepository,
      draftRepo,
      stageRepo,
      matchupRepo,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
    return { service, matchupRepo, stageRepo, teamRepo };
  }

  describe("listTeams", () => {
    it("returns each team's picks priced against the tier list", async () => {
      const { service } = buildService({
        tournament: buildTournament(),
        teams: [buildTeam(TEAM_ID, "Team One", ["pikachu", "eevee"])],
      });

      const result = await service.listTeams(LEAGUE_KEY, TOURNAMENT_KEY);

      expect(result.teams[0].roster).toEqual([
        { id: "pikachu", name: "Pikachu", cost: 10, tier: "S" },
        { id: "eevee", name: "Eevee", cost: 5, tier: "A" },
      ]);
    });

    it("applies the tournament's approved trades to the roster it reports", async () => {
      const tournament = buildTournament({
        rounds: [{ _id: new Types.ObjectId(), name: "Week 1" }],
        currentRoundIndex: 0,
        trades: [
          {
            side1: { team: TEAM_ID, pokemon: [{ id: "eevee" }] },
            side2: { team: OTHER_TEAM_ID, pokemon: [{ id: "snorlax" }] },
            timestamp: new Date(),
            activeRound: 0,
            status: "APPROVED",
          },
        ],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
      const { service } = buildService({
        tournament,
        teams: [buildTeam(TEAM_ID, "Team One", ["pikachu", "eevee"])],
      });

      const result = await service.listTeams(LEAGUE_KEY, TOURNAMENT_KEY);

      expect(result.teams[0].roster.map((p) => p.id)).toEqual([
        "pikachu",
        "snorlax",
      ]);
    });
  });

  describe("blind drafts", () => {
    const DRAFT_ID = new Types.ObjectId();

    function blindDraft(status = "IN_PROGRESS") {
      return {
        _id: DRAFT_ID,
        slug: "pool-a",
        name: "Pool A",
        status,
        picksVisibleTo: "ownTeam",
        allowDuplicates: true,
      };
    }

    function draftedTeam(id: Types.ObjectId, name: string, sub: string) {
      const team = buildTeam(id, name, ["pikachu"]);
      return {
        ...team,
        draftId: DRAFT_ID,
        coaches: [{ ...team.primaryCoach, auth0Id: sub }],
      };
    }

    function blindService(status?: string) {
      const own = draftedTeam(TEAM_ID, "Team One", SUB);
      const rival = draftedTeam(OTHER_TEAM_ID, "Team Two", "auth0|rival");
      return buildService({
        tournament: buildTournament(),
        teams: [own, rival],
        team: rival,
        drafts: [blindDraft(status)],
      }).service;
    }

    it("listTeams empties other teams' rosters for a coach", async () => {
      const result = await blindService().listTeams(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
      );

      expect(
        result.teams.map((team) => [team.picksHidden, team.roster.length]),
      ).toEqual([
        [false, 1],
        [true, 0],
      ]);
      expect(result.teams[1].pickCount).toBe(1);
    });

    it("listTeams hides every roster from a signed-out visitor", async () => {
      const result = await blindService().listTeams(LEAGUE_KEY, TOURNAMENT_KEY);

      expect(result.teams.every((team) => team.picksHidden)).toBe(true);
    });

    it("listTeams shows everything to an organizer and after the draft", async () => {
      const organizer = await blindService().listTeams(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "auth0|owner",
      );
      const finished = await blindService("COMPLETED").listTeams(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
      );

      expect(organizer.teams.some((team) => team.picksHidden)).toBe(false);
      expect(finished.teams.some((team) => team.picksHidden)).toBe(false);
    });

    it("listTeamsByPool hides rival rosters and reports allowDuplicates", async () => {
      const result = await blindService().listTeamsByPool(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
      );

      const group = result.pools.find((entry) => entry.poolSlug === "pool-a")!;
      expect(group.allowDuplicates).toBe(true);
      expect(
        group.teams.map((team) => [team.picksHidden, team.draft.length]),
      ).toEqual([
        [false, 1],
        [true, 0],
      ]);
    });

    it("getTeam hides a rival team's roster", async () => {
      const result = await blindService().getTeam(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "team-two-slug",
        SUB,
      );

      expect(result.picksHidden).toBe(true);
      expect(result.draft).toEqual([]);
    });
  });

  describe("pools", () => {
    const OPEN_ID = new Types.ObjectId();
    const OTHER_ID = new Types.ObjectId();
    const open = {
      _id: OPEN_ID,
      slug: "open-pool",
      name: "Open Pool",
      status: "IN_PROGRESS",
    };
    const other = {
      _id: OTHER_ID,
      slug: "other-pool",
      name: "Other Pool",
      status: "IN_PROGRESS",
      public: false,
    };

    function poolService() {
      const openTeam = {
        ...buildTeam(TEAM_ID, "Team One", ["pikachu"]),
        draftId: OPEN_ID,
      };
      const otherTeam = {
        ...buildTeam(OTHER_TEAM_ID, "Team Two", ["eevee"]),
        draftId: OTHER_ID,
      };
      return buildService({
        tournament: buildTournament(),
        teams: [openTeam, otherTeam],
        drafts: [open, other],
      }).service;
    }

    it("lists every pool and its teams to a signed-out visitor, whatever an old public flag says", async () => {
      const list = await poolService().listTeams(LEAGUE_KEY, TOURNAMENT_KEY);
      const byPool = await poolService().listTeamsByPool(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
      );

      expect(list.teams.map((team) => team.teamName)).toEqual([
        "Team One",
        "Team Two",
      ]);
      expect(byPool.pools.map((pool) => pool.poolSlug)).toEqual([
        "open-pool",
        "other-pool",
      ]);
    });
  });

  describe("getTeam", () => {
    const visibleStage ={ _id: new Types.ObjectId(), order: 0, public: true };
    const hiddenStage = { _id: new Types.ObjectId(), order: 1, public: false };
    const tournamentWithAxis = () =>
      buildTournament({
        rounds: [{ _id: new Types.ObjectId(), name: "Week 1" }],
        currentRoundIndex: 0,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

    it("leaves a hidden stage's matchups out for a coach", async () => {
      const { service, matchupRepo } = buildService({
        tournament: tournamentWithAxis(),
        team: buildTeam(TEAM_ID, "Team One", ["pikachu"]),
        stages: [visibleStage, hiddenStage],
      });

      await service.getTeam(LEAGUE_KEY, TOURNAMENT_KEY, "team-one-slug", SUB);

      expect(matchupRepo.findByStages).toHaveBeenCalledWith(
        [visibleStage._id],
        { teamIds: [TEAM_ID] },
      );
    });

    it("includes it for an organizer", async () => {
      const { service, matchupRepo } = buildService({
        tournament: tournamentWithAxis(),
        team: buildTeam(TEAM_ID, "Team One", ["pikachu"]),
        stages: [visibleStage, hiddenStage],
      });

      await service.getTeam(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "team-one-slug",
        "auth0|owner",
      );

      expect(matchupRepo.findByStages).toHaveBeenCalledWith(
        [visibleStage._id, hiddenStage._id],
        { teamIds: [TEAM_ID] },
      );
    });

    it("never returns the raw matchup documents", async () => {
      const { service, matchupRepo } = buildService({
        tournament: tournamentWithAxis(),
        team: buildTeam(TEAM_ID, "Team One", ["pikachu"]),
        stages: [visibleStage],
      });
      matchupRepo.findByStages.mockResolvedValue([
        {
          side1: {
            team: {
              _id: new Types.ObjectId(),
              primaryCoach: { auth0Id: "auth0|rival" },
            },
          },
          side2: {},
          report: { submittedBy: "auth0|rival" },
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ] as any);

      const result = await service.getTeam(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "team-one-slug",
      );

      expect(result).not.toHaveProperty("matchups");
      expect(JSON.stringify(result)).not.toContain("auth0|rival");
    });

    describe("the coach's Discord name", () => {
      const teamWithDiscord = () => {
        const team = buildTeam(TEAM_ID, "Team One", ["pikachu"]);
        team.primaryCoach = { ...team.primaryCoach, discordName: "ash" } as never;
        return team;
      };

      it("is hidden from a signed-out visitor", async () => {
        const { service, teamRepo } = buildService({
          tournament: buildTournament(),
          team: teamWithDiscord(),
        });

        const result = await service.getTeam(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          "team-one-slug",
        );

        expect(result).not.toHaveProperty("coachDiscordName");
        expect(teamRepo.isCoachSeatedInTournament).not.toHaveBeenCalled();
      });

      it("is shown to an organizer", async () => {
        const { service } = buildService({
          tournament: buildTournament(),
          team: teamWithDiscord(),
        });

        const result = await service.getTeam(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          "team-one-slug",
          "auth0|owner",
        );

        expect(result.coachDiscordName).toBe("ash");
      });

      it("is shown to a coach seated in the same tournament", async () => {
        const { service, teamRepo } = buildService({
          tournament: buildTournament(),
          team: teamWithDiscord(),
        });
        teamRepo.isCoachSeatedInTournament.mockResolvedValue(true);

        const result = await service.getTeam(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          "team-one-slug",
          "auth0|team-two",
        );

        expect(teamRepo.isCoachSeatedInTournament).toHaveBeenCalledWith(
          "tournament-1",
          "auth0|team-two",
        );
        expect(result.coachDiscordName).toBe("ash");
      });

      it("is hidden from a coach seated only in another tournament", async () => {
        const { service } = buildService({
          tournament: buildTournament(),
          team: teamWithDiscord(),
        });

        const result = await service.getTeam(
          LEAGUE_KEY,
          TOURNAMENT_KEY,
          "team-one-slug",
          "auth0|elsewhere",
        );

        expect(result).not.toHaveProperty("coachDiscordName");
      });
    });
  });

  describe("coach profile ids", () => {
    const teams = () => [
      buildTeam(TEAM_ID, "Team One", ["pikachu"]),
      buildTeam(OTHER_TEAM_ID, "Team Two", ["eevee"]),
    ];

    beforeEach(() => {
      userService.profileIdsFor.mockResolvedValue(
        new Map([["auth0|team-one", "p-one"]]),
      );
    });

    it("listTeams adds coachProfileId from one lookup", async () => {
      const { service } = buildService({
        tournament: buildTournament(),
        teams: teams(),
      });

      const result = await service.listTeams(LEAGUE_KEY, TOURNAMENT_KEY);

      expect(userService.profileIdsFor).toHaveBeenCalledTimes(1);
      expect(result.teams.map((team) => team.coachProfileId)).toEqual([
        "p-one",
        undefined,
      ]);
    });

    it("listTeamsByPool adds coachProfileId from one lookup", async () => {
      const { service } = buildService({
        tournament: buildTournament(),
        teams: teams(),
      });

      const result = await service.listTeamsByPool(LEAGUE_KEY, TOURNAMENT_KEY);

      expect(userService.profileIdsFor).toHaveBeenCalledTimes(1);
      expect(
        result.pools.flatMap((pool) =>
          pool.teams.map((team) => team.coachProfileId),
        ),
      ).toEqual(["p-one", undefined]);
    });

    it("getTeam adds coachProfileId beside the coach name", async () => {
      const { service } = buildService({
        tournament: buildTournament(),
        team: teams()[0],
      });

      const result = await service.getTeam(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "team-one-slug",
      );

      expect(userService.profileIdsFor).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        coach: "Team One coach",
        coachProfileId: "p-one",
      });
    });

    it("getCoaches adds coachProfileId for the public list in one lookup", async () => {
      const { service } = buildService({
        tournament: buildTournament(),
        teams: teams(),
      });

      const result = (await service.getCoaches(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        undefined,
      )) as { coachName: string; coachProfileId?: string }[];

      expect(userService.profileIdsFor).toHaveBeenCalledTimes(1);
      expect(
        result.map((entry) => [entry.coachName, entry.coachProfileId]),
      ).toEqual([
        ["Team One coach", "p-one"],
        ["Team Two coach", undefined],
      ]);
    });

    it("getCoaches adds profileId to each applicant on the organizer's list in one lookup", async () => {
      const applications = [
        { _id: new Types.ObjectId(), auth0Id: "auth0|team-one", name: "Ash", answers: [] },
        { _id: new Types.ObjectId(), auth0Id: "auth0|other", name: "Misty", answers: [] },
      ];
      const { service } = buildService({
        tournament: buildTournament(),
        teams: [],
        drafts: [],
      });
      (service as any).applicationRepo = {
        findAllByTournament: jest.fn().mockResolvedValue(applications),
      };
      (service as any).s3Service = { isEnabled: jest.fn().mockReturnValue(false) };

      const result = (await service.getCoaches(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "auth0|owner",
      )) as { signups: { name: string; profileId?: string }[] };

      expect(userService.profileIdsFor).toHaveBeenCalledTimes(1);
      expect(userService.profileIdsFor).toHaveBeenCalledWith([
        "auth0|team-one",
        "auth0|other",
      ]);
      expect(result.signups.map((entry) => [entry.name, entry.profileId])).toEqual([
        ["Ash", "p-one"],
        ["Misty", undefined],
      ]);
    });

    it("getCoachesDiscord checks every applicant in one lookup and lists who is in the server", async () => {
      const applicant = (name: string, discordId?: string) => ({
        _id: new Types.ObjectId(),
        auth0Id: `auth0|${name}`,
        name,
        answers: [],
        discordId,
      });
      const ash = applicant("Ash", "1");
      const { service } = buildService({
        tournament: Object.assign(buildTournament(), {
          discordSettings: { guildId: "guild-1", coachRoleId: "role-1" },
        }),
        teams: [],
        drafts: [],
      });
      (service as any).applicationRepo = {
        findAllByTournament: jest
          .fn()
          .mockResolvedValue([
            ash,
            applicant("Misty", "2"),
            applicant("Brock"),
          ]),
      };
      const findMembers = jest
        .fn()
        .mockResolvedValue(new Map([["1", { id: "1", roleIds: ["role-1"] }]]));
      (service as any).discordService = { findMembers };
      (service as any).s3Service = { isEnabled: jest.fn().mockReturnValue(false) };

      const read = () =>
        service.getCoachesDiscord(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|owner");

      expect(await read()).toEqual({
        members: [{ applicationId: ash._id.toString(), hasRole: true }],
      });

      expect(findMembers).toHaveBeenCalledTimes(1);
      expect(findMembers).toHaveBeenCalledWith("guild-1", ["1", "2", undefined]);

      findMembers.mockResolvedValue(null);
      expect(await read()).toEqual({ members: null });
    });
  });

  describe("getStandings", () => {
    const roundId = new Types.ObjectId();
    const groupStage = {
      _id: new Types.ObjectId(),
      slug: "group-phase",
      name: "Group Phase",
      type: "round-robin",
      order: 0,
      public: true,
    };
    const playoffStage = {
      _id: new Types.ObjectId(),
      slug: "playoffs",
      name: "Playoffs",
      type: "single-elimination",
      order: 1,
      public: true,
      entrants: [
        { kind: "place", sourceStage: groupStage._id, place: 1 },
        { kind: "place", sourceStage: groupStage._id, place: 2 },
      ],
    };
    const hiddenStage = {
      _id: new Types.ObjectId(),
      slug: "hidden-stage",
      name: "Hidden Stage",
      order: 2,
      public: false,
    };

    function tournamentWithAxis() {
      return buildTournament({
        rounds: [{ _id: roundId, name: "Week 1" }],
        currentRoundIndex: 0,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    }

    it("returns one view per visible stage plus an all view combining every stage's matchups", async () => {
      const teamA = buildTeam(TEAM_ID, "Team A", []);
      const teamB = buildTeam(OTHER_TEAM_ID, "Team B", []);
      const { service, matchupRepo, stageRepo, teamRepo } = buildService({
        tournament: tournamentWithAxis(),
        stages: [groupStage, playoffStage],
      });
      stageRepo.teamIdsInSeedOrder.mockReturnValue([TEAM_ID, OTHER_TEAM_ID]);
      (teamRepo as any).findManyByIds.mockResolvedValue([teamA, teamB]);

      const groupMatchup = {
        stage: groupStage._id,
        side1: { team: teamA, score: 3 },
        side2: { team: teamB, score: 1 },
        round: roundId,
        winner: "side1",
        results: [],
      };
      const playoffMatchup = {
        stage: playoffStage._id,
        side1: { team: teamB, score: 2 },
        side2: { team: teamA, score: 0 },
        round: roundId,
        winner: "side1",
        results: [],
      };
      matchupRepo.findByStages.mockResolvedValue([
        groupMatchup,
        playoffMatchup,
      ] as any);

      const result = await service.getStandings(LEAGUE_KEY, TOURNAMENT_KEY);

      expect(matchupRepo.findByStages).toHaveBeenCalledTimes(1);
      expect(matchupRepo.findByRoundsInStage).not.toHaveBeenCalled();

      expect(result.filters).toEqual([
        { value: "all", label: "All Stages" },
        {
          value: "group-phase",
          label: "Group Phase",
          type: "round-robin",
          cuts: [{ after: 2, label: "Playoffs" }],
        },
        {
          value: "playoffs",
          label: "Playoffs",
          type: "single-elimination",
          cuts: [],
        },
      ]);
      expect(result.rounds).toEqual([{ name: "Week 1" }]);

      const groupTeams = result.views["group-phase"].teamStandings.teams as any[];
      expect(groupTeams.find((t) => t.id === TEAM_ID.toString())).toMatchObject(
        { wins: 1, losses: 0 },
      );
      expect(
        groupTeams.find((t) => t.id === OTHER_TEAM_ID.toString()),
      ).toMatchObject({ wins: 0, losses: 1 });

      const playoffTeams = result.views["playoffs"].teamStandings
        .teams as any[];
      expect(
        playoffTeams.find((t) => t.id === OTHER_TEAM_ID.toString()),
      ).toMatchObject({ wins: 1, losses: 0 });
      expect(
        playoffTeams.find((t) => t.id === TEAM_ID.toString()),
      ).toMatchObject({ wins: 0, losses: 1 });

      const allTeams = result.views["all"].teamStandings.teams as any[];
      expect(allTeams.find((t) => t.id === TEAM_ID.toString())).toMatchObject({
        wins: 1,
        losses: 1,
      });
      expect(
        allTeams.find((t) => t.id === OTHER_TEAM_ID.toString()),
      ).toMatchObject({ wins: 1, losses: 1 });
    });

    it("excludes a hidden stage from filters/views for a non-organizer, includes it for an organizer", async () => {
      const { service: coachService, stageRepo: coachStageRepo } =
        buildService({
          tournament: tournamentWithAxis(),
          stages: [groupStage, hiddenStage],
        });
      coachStageRepo.teamIdsInSeedOrder.mockReturnValue([]);

      const coachResult = await coachService.getStandings(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        SUB,
      );
      expect(coachResult.filters.map((f) => f.value)).toEqual([
        "all",
        "group-phase",
      ]);
      expect(coachResult.views["hidden-stage"]).toBeUndefined();

      const { service: organizerService, stageRepo: organizerStageRepo } =
        buildService({
          tournament: tournamentWithAxis(),
          stages: [groupStage, hiddenStage],
        });
      organizerStageRepo.teamIdsInSeedOrder.mockReturnValue([]);

      const organizerResult = await organizerService.getStandings(
        LEAGUE_KEY,
        TOURNAMENT_KEY,
        "auth0|owner",
      );
      expect(organizerResult.filters.map((f) => f.value)).toEqual([
        "all",
        "group-phase",
        "hidden-stage",
      ]);
      expect(organizerResult.views["hidden-stage"]).toBeDefined();
    });
  });
});

describe("HostedTournamentService getInfo", () => {
  const TEAM_ID = new Types.ObjectId();

  let draftRepo: jest.Mocked<DraftRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let service: HostedTournamentService;

  beforeEach(() => {
    const tournament = buildTournament();
    draftRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
      seatLateTeams: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DraftRepository>;
    teamRepo = {
      findManyByIds: jest.fn(),
    } as unknown as jest.Mocked<TeamRepository>;

    service = new HostedTournamentService(
      {
        findBySlug: jest.fn().mockResolvedValue(tournament),
      } as unknown as HostedTournamentRepository,
      {} as TierListRepository,
      teamRepo,
      {
        findByAuth0Id: jest.fn().mockResolvedValue([
          { _id: new Types.ObjectId(), auth0Id: "auth0|coach", teamId: TEAM_ID },
        ]),
      } as unknown as CoachRepository,
      {} as TournamentApplicationRepository,
      draftRepo,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );

    teamRepo.findManyByIds.mockImplementation(async () => [
      {
        _id: TEAM_ID,
        tournamentId: { toString: () => tournament.id },
        status: currentStatus,
      },
    ] as never);
  });

  let currentStatus = "approved";

  it.each(["approved", "dropped", "pending"])(
    "shows every pool to a coach whose team is %s",
    async (status) => {
      currentStatus = status;
      await service.getInfo(LEAGUE_KEY, TOURNAMENT_KEY, "auth0|coach");
      expect(draftRepo.findAllByTournament).toHaveBeenCalled();
    },
  );

  it("shows every pool to a signed-out visitor", async () => {
    await service.getInfo(LEAGUE_KEY, TOURNAMENT_KEY, undefined);
    expect(draftRepo.findAllByTournament).toHaveBeenCalled();
  });

  it("reports open sign-ups before the deadline", async () => {
    const info = await serviceFor(
      buildTournament({ phase: "signups" }),
    ).getInfo(LEAGUE_KEY, TOURNAMENT_KEY, undefined);
    expect(info).toMatchObject({ phase: "signups", signUpOpen: true });
  });

  it.each(["closed", "invite"] as const)(
    "does not report %s sign-ups as open",
    async (access) => {
      const info = await serviceFor(
        buildTournament({ signUpAccess: access }),
      ).getInfo(LEAGUE_KEY, TOURNAMENT_KEY, undefined);
      expect(info.signUpOpen).toBe(false);
    },
  );

  it("reports the stored phase, not one read from the pools", async () => {
    draftRepo.findAllByTournament.mockResolvedValue([
      { slug: "a", name: "A", status: "IN_PROGRESS" },
    ] as never);
    const info = await serviceFor(
      buildTournament({ phase: "roster-locked" }),
    ).getInfo(LEAGUE_KEY, TOURNAMENT_KEY, undefined);
    expect(info.phase).toBe("roster-locked");
  });

  function serviceFor(tournament: HostedTournament) {
    return new HostedTournamentService(
      {
        findBySlug: jest.fn().mockResolvedValue(tournament),
      } as unknown as HostedTournamentRepository,
      {} as TierListRepository,
      teamRepo,
      {} as CoachRepository,
      {} as TournamentApplicationRepository,
      draftRepo,
      {} as StageRepository,
      {} as LeagueMatchupRepository,
      {} as DiscordService,
      {} as S3Service,
      {} as UploadsService,
      inlineTransactions,
      silentEvents,
      logWriter,
      identityRepo,
      userService,
      preseason,
      drops,
      history,
    );
  }
});
