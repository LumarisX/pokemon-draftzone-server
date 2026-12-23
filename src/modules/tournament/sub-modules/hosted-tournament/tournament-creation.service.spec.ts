import { DEFAULT_POOL_RULES } from "@modules/draft/domain/pool-rules";
import { TransactionRunner } from "@core/database/transaction-runner";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueRepository } from "@modules/league/league.repository";
import { TierListAccessService } from "@modules/tier-list/tier-list-access.service";
import { Tier, TierList } from "@modules/tier-list/tier-list.domain";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { Types } from "mongoose";
import { CreateTournamentDto } from "./hosted-tournament.dto";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { SignUpQuestionEntity } from "./hosted-tournament.schema";
import { HostingAccessService } from "./hosting-access.service";
import {
  carriedQuestions,
  DEFAULT_DRAFT_COUNT,
  TournamentCreationService,
} from "./tournament-creation.service";

const leagueId = new Types.ObjectId();
const tierId = new Types.ObjectId();
const sourceTierListId = new Types.ObjectId();
const createdTournamentId = new Types.ObjectId();

function question(
  id: string,
  overrides: Partial<SignUpQuestionEntity> = {},
): SignUpQuestionEntity {
  return {
    id,
    label: id,
    type: "short",
    options: [],
    required: false,
    archived: false,
    ...overrides,
  };
}

function buildSource(overrides: Record<string, unknown> = {}) {
  return {
    name: "Season 1",
    slug: "season1",
    league: leagueId,
    description: "Season one",
    rules: [{ title: "Be nice", body: "" }],
    signUpQuestions: [question("q1")],
    maxTeams: 16,
    forfeit: { gameDiff: 2, pokemonDiff: 6 },
    diffMode: "game",
    draftCount: { min: 10, max: 12 },
    pointTotal: 100,
    tierList: sourceTierListId,
    tierRequirements: [{ tierId, required: 1 }],
    discordSettings: { guildId: "guild" },
    signUpToken: "secret",
    signUpAccess: "invite",
    advertised: true,
    platforms: ["champions", "scarlet-violet"],
    ...overrides,
  } as any;
}

function sourceTierList(
  overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {},
) {
  return new TierList({
    id: sourceTierListId.toString(),
    slug: "season1list",
    name: "Season 1 list",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
    pokemon: new Map(),
    tiers: [new Tier({ id: tierId.toString(), name: "S", cost: 20 })],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    version: 3,
    ...overrides,
  });
}

function dto(overrides: Partial<CreateTournamentDto> = {}): CreateTournamentDto {
  return {
    name: "Season 2",
    signUpDeadline: new Date("2026-10-01"),
    diffMode: "pokemon",
    draftCount: { min: 8, max: 10 },
    ...overrides,
  };
}

describe("TournamentCreationService", () => {
  let leagueRepo: jest.Mocked<LeagueRepository>;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let hosting: jest.Mocked<HostingAccessService>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let access: jest.Mocked<TierListAccessService>;
  let service: TournamentCreationService;

  beforeEach(() => {
    hosting = {
      assertCanCreateTournament: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostingAccessService>;
    leagueRepo = {
      findBySlug: jest
        .fn()
        .mockResolvedValue({ _id: leagueId, owner: "auth0|owner" }),
    } as unknown as jest.Mocked<LeagueRepository>;
    tournamentRepo = {
      findPlainInLeague: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockResolvedValue({ _id: createdTournamentId, slug: "created" }),
      updateSettings: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    draftRepo = {
      create: jest.fn().mockResolvedValue({ slug: "pool" }),
    } as unknown as jest.Mocked<DraftRepository>;
    tierListRepo = {
      findForTournament: jest.fn().mockResolvedValue(sourceTierList()),
      create: jest.fn(),
      updateSettings: jest.fn().mockResolvedValue(undefined),
      incrementUseCount: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TierListRepository>;
    access = {
      resolve: jest.fn().mockResolvedValue({
        tierList: sourceTierList(),
        access: "view",
        tournament: null,
      }),
    } as unknown as jest.Mocked<TierListAccessService>;
    service = new TournamentCreationService(
      leagueRepo,
      tournamentRepo,
      tierListRepo,
      hosting,
      { run: (work: () => Promise<unknown>) => work() } as TransactionRunner,
      draftRepo,
      access,
    );
  });

  it("leaves organizers on the league instead of the new tournament", async () => {
    await service.createTournament("league", "auth0|owner", dto());

    const created = tournamentRepo.create.mock.calls[0][0];
    expect(created).not.toHaveProperty("staff");
    expect(created).not.toHaveProperty("ownerName");
  });

  it("gives a new tournament one draft pool so its pool settings are reachable", async () => {
    await service.createTournament("league", "auth0|owner", dto());

    expect(draftRepo.create).toHaveBeenCalledWith({
      tournamentId: createdTournamentId,
      name: "Draft Pool",
      rules: DEFAULT_POOL_RULES,
    });
  });

  it("only lets the league owner or an organizer create a tournament", async () => {
    await expect(
      service.createTournament("league", "auth0|other", dto()),
    ).rejects.toMatchObject({ code: "LR-005" });
    expect(tournamentRepo.create).not.toHaveBeenCalled();
  });

  it("lets a league organizer create a tournament without the hosting role, credited to their account", async () => {
    leagueRepo.findBySlug.mockResolvedValue({
      _id: leagueId,
      owner: "auth0|owner",
      organizers: [{ sub: "auth0|organizer" }],
    } as never);
    tournamentRepo.findPlainInLeague.mockResolvedValue(buildSource());

    await service.createTournament(
      "league",
      "auth0|organizer",
      dto({ copyFrom: "season1" }),
    );

    expect(hosting.assertCanCreateTournament).not.toHaveBeenCalled();
    expect(tournamentRepo.create).toHaveBeenCalled();
    expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
      createdTournamentId,
      expect.objectContaining({ tierList: sourceTierListId }),
    );
  });

  it("stops a league owner who can't host", async () => {
    hosting.assertCanCreateTournament.mockRejectedValue(
      new PDZError(ErrorCodes.TOURNAMENT.CREATION_RESTRICTED),
    );

    await expect(
      service.createTournament("league", "auth0|owner", dto()),
    ).rejects.toMatchObject({ code: "TRN-022" });
    expect(hosting.assertCanCreateTournament).toHaveBeenCalledWith(
      "auth0|owner",
    );
    expect(tournamentRepo.create).not.toHaveBeenCalled();
  });

  it("creates a blank tournament with sign-ups closed", async () => {
    const result = await service.createTournament(
      "league",
      "auth0|owner",
      dto(),
    );

    expect(result).toEqual({ tournamentSlug: "created" });
    expect(tournamentRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Season 2",
        league: leagueId,
        signUpAccess: "closed",
        forfeit: { gameDiff: 0, pokemonDiff: 0 },
        diffMode: "pokemon",
        draftCount: { min: 8, max: 10 },
        tierRequirements: [],
        platforms: ["showdown"],
      }),
    );
    expect(tierListRepo.create).not.toHaveBeenCalled();
    expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
  });

  it("keeps a copied tournament's platforms cleared but fills in ones never set", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(
      buildSource({ platforms: [] }),
    );
    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ copyFrom: "season1" }),
    );
    tournamentRepo.findPlainInLeague.mockResolvedValue(
      buildSource({ platforms: undefined }),
    );
    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ copyFrom: "season1" }),
    );

    const [cleared, unset] = tournamentRepo.create.mock.calls.map(
      ([created]) => created.platforms,
    );
    expect(cleared).toEqual([]);
    expect(unset).toEqual(["showdown"]);
  });

  it("fills in a deadline, differential and roster size when none are given", async () => {
    const before = Date.now();
    await service.createTournament(
      "league",
      "auth0|owner",
      dto({
        signUpDeadline: undefined,
        diffMode: undefined,
        draftCount: undefined,
      }),
    );

    const created = tournamentRepo.create.mock.calls[0][0] as {
      signUpDeadline: Date;
      diffMode: string;
      draftCount: { min: number; max: number };
    };
    expect(created.diffMode).toBe("pokemon");
    expect(created.draftCount).toEqual(DEFAULT_DRAFT_COUNT);
    expect(created.signUpDeadline.getTime()).toBeGreaterThan(before);
  });

  it("rejects an inverted draft count", async () => {
    await expect(
      service.createTournament(
        "league",
        "auth0|owner",
        dto({ draftCount: { min: 12, max: 10 } }),
      ),
    ).rejects.toMatchObject({ code: "TRN-003" });
  });

  it("refuses to copy from a tournament outside the league", async () => {
    await expect(
      service.createTournament(
        "league",
        "auth0|owner",
        dto({ copyFrom: "elsewhere" }),
      ),
    ).rejects.toMatchObject({ code: "TRN-021" });
    expect(tournamentRepo.findPlainInLeague).toHaveBeenCalledWith(
      leagueId,
      "elsewhere",
    );
  });

  it("copies settings and uses the same tier list version, but not Discord or access", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(buildSource());

    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ copyFrom: "season1", diffMode: undefined, draftCount: undefined }),
    );

    expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
      createdTournamentId,
      {
        tierList: sourceTierListId,
        tierListPin: { version: 3, format: "Singles", ruleset: "Gen9 NatDex" },
      },
    );
    expect(tierListRepo.create).not.toHaveBeenCalled();
    const created = tournamentRepo.create.mock.calls[0][0];
    expect(created).toEqual(
      expect.objectContaining({
        name: "Season 2",
        description: "Season one",
        rules: [{ title: "Be nice", body: "" }],
        maxTeams: 16,
        forfeit: { gameDiff: 2, pokemonDiff: 6 },
        diffMode: "game",
        draftCount: { min: 10, max: 12 },
        pointTotal: 100,
        tierRequirements: [{ tierId, required: 1 }],
        signUpAccess: "closed",
        platforms: ["champions", "scarlet-violet"],
      }),
    );
    expect(created).not.toHaveProperty("advertised");
    expect(created).not.toHaveProperty("discordSettings");
    expect(created).not.toHaveProperty("signUpToken");
  });

  it("lets the form override the copied draft count", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(buildSource());

    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ copyFrom: "season1", draftCount: { min: 6, max: 8 } }),
    );

    expect(tournamentRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ draftCount: { min: 6, max: 8 } }),
    );
  });

  it("drops tier requirements when the source's tier list is gone", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(buildSource());
    tierListRepo.findForTournament.mockRejectedValue(
      new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND),
    );

    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ copyFrom: "season1" }),
    );

    expect(tierListRepo.create).not.toHaveBeenCalled();
    expect(tournamentRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ tierRequirements: [] }),
    );
    expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
  });

  it("uses any list the creator can see without changing who can edit it", async () => {
    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ tierListSlug: "public-list" }),
    );

    expect(access.resolve).toHaveBeenCalledWith(
      "public-list",
      "auth0|owner",
      "view",
    );
    expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
      createdTournamentId,
      expect.objectContaining({ tierList: sourceTierListId }),
    );
    expect(tierListRepo.updateSettings).not.toHaveBeenCalled();
    expect(tierListRepo.incrementUseCount).toHaveBeenCalledWith(
      sourceTierListId.toString(),
    );
    expect(tournamentRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ tierRequirements: [] }),
    );
  });

  it("lets the league's organizers edit a picked list only when its owner asks", async () => {
    const request = dto({
      tierListSlug: "public-list",
      organizersCanEditTierList: true,
    });
    await expect(
      service.createTournament("league", "auth0|owner", request),
    ).rejects.toMatchObject({ code: "LR-TIER-004" });

    access.resolve.mockResolvedValue({
      tierList: sourceTierList(),
      access: "manage",
      tournament: null,
      league: null,
    });
    await service.createTournament("league", "auth0|owner", request);
    expect(tierListRepo.updateSettings).toHaveBeenCalledWith(
      sourceTierListId.toString(),
      { editableBy: leagueId.toString() },
    );
  });

  it("uses a past tournament's tier list without copying the other settings", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(buildSource());

    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ tierListFrom: "season1" }),
    );

    expect(tournamentRepo.findPlainInLeague).toHaveBeenCalledWith(
      leagueId,
      "season1",
    );
    expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
      createdTournamentId,
      {
        tierList: sourceTierListId,
        tierListPin: { version: 3, format: "Singles", ruleset: "Gen9 NatDex" },
      },
    );
    const created = tournamentRepo.create.mock.calls[0][0];
    expect(created).toEqual(
      expect.objectContaining({
        diffMode: "pokemon",
        draftCount: { min: 8, max: 10 },
        tierRequirements: [],
      }),
    );
    expect(created).not.toHaveProperty("rules");
  });

  it("copies settings but skips the tier list when asked", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(buildSource());

    await service.createTournament(
      "league",
      "auth0|owner",
      dto({ copyFrom: "season1", tierListFrom: null }),
    );

    expect(tierListRepo.findForTournament).not.toHaveBeenCalled();
    expect(tournamentRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        rules: [{ title: "Be nice", body: "" }],
        tierRequirements: [],
      }),
    );
    expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
  });

  it("refuses to branch from a tournament with no tier list", async () => {
    tournamentRepo.findPlainInLeague.mockResolvedValue(
      buildSource({ tierList: undefined }),
    );

    await expect(
      service.createTournament(
        "league",
        "auth0|owner",
        dto({ tierListFrom: "season1" }),
      ),
    ).rejects.toMatchObject({ code: "TRN-021" });
    expect(tournamentRepo.create).not.toHaveBeenCalled();
  });
});

describe("carriedQuestions", () => {
  it("drops archived questions and dependencies that pointed at them", () => {
    const result = carriedQuestions([
      question("keep"),
      question("gone", { archived: true }),
      question("child", { dependsOn: { questionId: "gone", equals: "yes" } }),
      question("linked", { dependsOn: { questionId: "keep", equals: "yes" } }),
    ]);

    expect(result.map((q) => q.id)).toEqual(["keep", "child", "linked"]);
    expect(result[1].dependsOn).toBeUndefined();
    expect(result[2].dependsOn).toEqual({ questionId: "keep", equals: "yes" });
  });
});
