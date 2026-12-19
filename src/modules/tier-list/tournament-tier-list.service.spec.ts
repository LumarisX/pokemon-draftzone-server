import { TransactionRunner } from "@core/database/transaction-runner";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { DraftRepository } from "@modules/draft/draft.repository";
import { Types } from "mongoose";
import { TierListAccessService } from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { DraftRulesLockService } from "./draft-rules-lock.service";
import { Tier, TierList, TierListPokemon } from "./tier-list.domain";
import { TierListRepository } from "./tier-list.repository";
import { TierListService } from "./tier-list.service";
import { tierId } from "./tier-list.test-ids";
import { applyState, diffStates, toState } from "./tier-list.state";
import { UpdateTournamentTierListDto } from "./tournament-tier-list.dto";
import { TournamentTierListService } from "./tournament-tier-list.service";

const ORGANIZER = "auth0|organizer";
const CURRENT_ID = new Types.ObjectId().toString();
const SOURCE_ID = new Types.ObjectId().toString();
const CREATED_ID = new Types.ObjectId().toString();
const TOURNAMENT_ID = new Types.ObjectId().toString();

function list(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: CURRENT_ID,
    slug: "current",
    name: "Current List",
    createdBy: ORGANIZER,
    owner: overrides.createdBy ?? ORGANIZER,
    pokemon: new Map(),
    tiers: [],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    ...overrides,
  });
}

const POOL_ID = new Types.ObjectId();

function draftedTeam(
  teamName: string,
  drafted: string[],
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: new Types.ObjectId(),
    teamName,
    coaches: [],
    pickLog: drafted.map((id) => ({ pokemon: { id } })),
    picks: [],
    ...overrides,
  };
}

function tournament(overrides: Record<string, unknown> = {}) {
  return {
    id: TOURNAMENT_ID,
    slug: "spring-cup",
    leagueId: "league-1",
    leagueSlug: "league",
    name: "Spring Cup",
    owner: "auth0|league-owner",
    staff: [{ sub: ORGANIZER, role: "organizer" }],
    tierListId: CURRENT_ID,
    tierRequirements: [
      { tierId: tierId("S"), required: 1 },
      { tierId: tierId("A"), required: 2, max: 3 },
    ],
    signUpAccess: "open",
    completed: false,
    ...overrides,
  } as unknown as HostedTournament;
}

describe("TournamentTierListService", () => {
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let tierListRepo: jest.Mocked<TierListRepository>;
  let tierListService: jest.Mocked<TierListService>;
  let access: jest.Mocked<TierListAccessService>;
  let history: jest.Mocked<TierListHistoryService>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let logWriter: jest.Mocked<TournamentLogWriter>;
  let draftRepo: jest.Mocked<DraftRepository>;
  let service: TournamentTierListService;

  const current = list({
    version: 3,
    tiers: [
      new Tier({ id: tierId("S"), name: "S", cost: 20 }),
      new Tier({ id: tierId("A"), name: "A", cost: 15 }),
    ],
    pokemon: new Map([
      ["garchomp", new TierListPokemon({ name: "Garchomp", tierId: tierId("S") })],
    ]),
  });
  const incomingProps = {
    id: SOURCE_ID,
    slug: "incoming",
    name: "Incoming List",
    createdBy: "auth0|someone",
    visibility: "public" as const,
    version: 6,
    tiers: [
      new Tier({ id: tierId("X"), name: "s", cost: 22 }),
      new Tier({ id: tierId("Y"), name: "B", cost: 10 }),
    ],
    pokemon: new Map([
      ["garchomp", new TierListPokemon({ name: "Garchomp", tierId: tierId("X") })],
    ]),
  };
  const incoming = list(incomingProps);

  beforeEach(() => {
    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament()),
      isTierListUsed: jest.fn().mockResolvedValue(false),
      updateSettings: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    tierListRepo = {
      findById: jest.fn().mockImplementation(async (id: string) =>
        id === CURRENT_ID ? current : incoming,
      ),
      findForTournament: jest.fn().mockResolvedValue(current),
      create: jest.fn().mockImplementation(async ({ name }: { name: string }) =>
        list({ id: CREATED_ID, slug: "created", name, version: 1 }),
      ),
      updateSettings: jest.fn().mockImplementation(async () => current),
      incrementUseCount: jest.fn().mockResolvedValue(undefined),
      incrementForkCount: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TierListRepository>;
    tierListService = {
      legalityReport: jest.fn().mockResolvedValue({}),
    } as unknown as jest.Mocked<TierListService>;
    access = {
      resolve: jest.fn().mockResolvedValue({ tierList: incoming, access: "view", tournament: null }),
      accessTo: jest.fn().mockImplementation(async (tierList: TierList) => ({
        tierList,
        access: "edit",
        tournament: null,
      })),
      sharedBeyond: jest.fn().mockResolvedValue(null),
      authorOf: jest.fn().mockResolvedValue("Brock"),
      leagueRunBy: jest.fn().mockImplementation(async (_sub: string, league?: string) =>
        league ? { id: "league-1", slug: league, name: "Kanto League" } : null,
      ),
    } as unknown as jest.Mocked<TierListAccessService>;
    history = {
      recordCreated: jest.fn().mockResolvedValue(undefined),
      saveState: jest.fn().mockImplementation(async ({ tierList, next }) => {
        const changes = diffStates(toState(tierList), next);
        applyState(tierList, next);
        if (changes.length) tierList.version += 1;
        return { version: tierList.version, changes, summary: "Repriced S 20 → 25" };
      }),
    } as unknown as jest.Mocked<TierListHistoryService>;
    teamRepo = {
      findAllByTournament: jest
        .fn()
        .mockResolvedValue([draftedTeam("Cinnabar Blaze", ["garchomp"])]),
    } as unknown as jest.Mocked<TeamRepository>;
    draftRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<DraftRepository>;
    logWriter = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TournamentLogWriter>;
    const draftModel = {
      find: () => ({
        select: () => ({
          lean: () => ({
            exec: () => draftRepo.findAllByTournament("tournament"),
          }),
        }),
      }),
    } as never;
    service = new TournamentTierListService(
      tournamentRepo,
      tierListRepo,
      tierListService,
      access,
      history,
      teamRepo,
      logWriter,
      { run: (work: () => Promise<unknown>) => work() } as TransactionRunner,
      draftModel,
      new DraftRulesLockService(draftModel, logWriter),
    );
  });

  function blindPool(overrides: Record<string, unknown> = {}) {
    return {
      _id: POOL_ID,
      picksVisibleTo: "ownTeam",
      status: "IN_PROGRESS",
      ...overrides,
    } as any;
  }

  const recordedPicks = () =>
    (
      logWriter.record.mock.calls.find(([, , event]) =>
        event.type.startsWith("tier-list."),
      )![2].details as any
    ).affectedPicks;

  it("only lets organizers swap the list", async () => {
    await expect(
      service.attach("league", "spring-cup", "auth0|coach", { tierListSlug: "incoming" }),
    ).rejects.toMatchObject({ code: "AUTH-002" });
  });

  it("previews requirements kept by tier name and picks whose cost changes", async () => {
    const preview = await service.preview("league", "spring-cup", ORGANIZER, "incoming");

    expect(preview.requirements).toEqual([
      { tierName: "S", required: 1, kept: true },
      { tierName: "A", required: 2, max: 3, kept: false },
    ]);
    expect(preview.draftStarted).toBe(true);
    expect(preview.affectedPicks).toEqual([
      { team: "Cinnabar Blaze", pokemonId: "garchomp", name: "Garchomp", from: 20, to: 22 },
    ]);
  });

  it("never reports a queued Pokémon that is not drafted", async () => {
    teamRepo.findAllByTournament.mockResolvedValue([
      draftedTeam("Cinnabar Blaze", [], {
        picks: [[{ pokemonId: "garchomp" }]],
      }),
    ] as any);

    const preview = await service.preview("league", "spring-cup", ORGANIZER, "incoming");
    expect(preview.draftStarted).toBe(false);
    expect(preview.affectedPicks).toEqual([]);

    await service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "incoming" });
    expect(recordedPicks()).toEqual([]);
  });

  it("reports a drafted Pokémon whose cost changes with from and to", async () => {
    const preview = await service.preview("league", "spring-cup", ORGANIZER, "incoming");

    expect(preview.draftStarted).toBe(true);
    expect(preview.affectedPicks).toEqual([
      { team: "Cinnabar Blaze", pokemonId: "garchomp", name: "Garchomp", from: 20, to: 22 },
    ]);
  });

  it("marks the draft started when a pool is past pre-draft", async () => {
    teamRepo.findAllByTournament.mockResolvedValue([]);
    draftRepo.findAllByTournament.mockResolvedValue([blindPool()]);

    const preview = await service.preview("league", "spring-cup", ORGANIZER, "incoming");
    expect(preview.draftStarted).toBe(true);

    draftRepo.findAllByTournament.mockResolvedValue([blindPool({ status: "PRE_DRAFT" })]);
    const before = await service.preview("league", "spring-cup", ORGANIZER, "incoming");
    expect(before.draftStarted).toBe(false);
  });

  it("leaves the team name off the log for a blind pool but keeps it in the organizer preview", async () => {
    teamRepo.findAllByTournament.mockResolvedValue([
      draftedTeam("Cinnabar Blaze", ["garchomp"], { draftId: POOL_ID }),
    ] as any);
    draftRepo.findAllByTournament.mockResolvedValue([blindPool()]);

    const preview = await service.preview("league", "spring-cup", ORGANIZER, "incoming");
    expect(preview.affectedPicks[0]).toMatchObject({ team: "Cinnabar Blaze" });

    await service.attach("league", "spring-cup", ORGANIZER, {
      tierListSlug: "incoming",
      unlocked: true,
    });
    expect(recordedPicks()).toEqual([
      { pokemonId: "garchomp", name: "Garchomp", from: 20, to: 22 },
    ]);
    expect(JSON.stringify(logWriter.record.mock.calls)).not.toContain("Cinnabar Blaze");
  });

  it("keeps the team name in the log once the pool's picks are public", async () => {
    teamRepo.findAllByTournament.mockResolvedValue([
      draftedTeam("Cinnabar Blaze", ["garchomp"], { draftId: POOL_ID }),
    ] as any);
    draftRepo.findAllByTournament.mockResolvedValue([
      blindPool({ picksVisibleTo: "everyone" }),
    ]);

    await service.attach("league", "spring-cup", ORGANIZER, {
      tierListSlug: "incoming",
      unlocked: true,
    });
    expect(recordedPicks()).toEqual([
      expect.objectContaining({ team: "Cinnabar Blaze", pokemonId: "garchomp" }),
    ]);
  });

  it("hides the team from the log when the pool cannot be resolved", async () => {
    teamRepo.findAllByTournament.mockResolvedValue([
      draftedTeam("Cinnabar Blaze", ["garchomp"], { draftId: POOL_ID }),
    ] as any);
    draftRepo.findAllByTournament.mockRejectedValue(new Error("down"));

    await service.attach("league", "spring-cup", ORGANIZER, {
      tierListSlug: "incoming",
      unlocked: true,
    });
    expect(recordedPicks()[0]).not.toHaveProperty("team");
  });

  it("swaps to the chosen list's version, remaps requirements and logs it", async () => {
    const result = await service.attach("league", "spring-cup", ORGANIZER, {
      tierListSlug: "incoming",
      reason: "League vote",
    });

    expect(tierListRepo.create).not.toHaveBeenCalled();
    expect(tierListRepo.updateSettings).not.toHaveBeenCalled();
    expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(TOURNAMENT_ID, {
      tierList: new Types.ObjectId(SOURCE_ID),
      tierListPin: {
        version: 6,
        format: "Singles",
        ruleset: "Gen9 NatDex",
      },
      tierRequirements: [{ tierId: tierId("X"), required: 1 }],
    });
    expect(tierListRepo.incrementUseCount).toHaveBeenCalledWith(SOURCE_ID);
    expect(logWriter.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: TOURNAMENT_ID }),
      ORGANIZER,
      expect.objectContaining({
        type: "tier-list.swapped",
        reason: "League vote",
        details: expect.objectContaining({
          requirementsKept: ["S"],
          requirementsCleared: ["A"],
          affectedPicks: [expect.objectContaining({ pokemonId: "garchomp", from: 20, to: 22 })],
        }),
      }),
    );
    expect(result.message).toBe("Tier list replaced.");
  });

  it("logs the first list as attached", async () => {
    tournamentRepo.findBySlug.mockResolvedValue(tournament({ tierListId: "", tierRequirements: [] }));

    await service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "incoming" });

    expect(logWriter.record).toHaveBeenCalledWith(
      expect.anything(),
      ORGANIZER,
      expect.objectContaining({ type: "tier-list.attached" }),
    );
  });

  it("starts a blank list for the tournament", async () => {
    tournamentRepo.findBySlug.mockResolvedValue(tournament({ tierListId: "", tierRequirements: [] }));

    await service.attach("league", "spring-cup", ORGANIZER, {
      blank: { name: "Spring List", format: "Singles", ruleset: "Gen9 NatDex" },
    });

    expect(access.resolve).not.toHaveBeenCalled();
    expect(tierListRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Spring List",
        ruleset: "Gen9 NatDex",
        owner: ORGANIZER,
        editableBy: "league-1",
      }),
    );
    expect(tierListRepo.create.mock.calls[0][0]).not.toHaveProperty("copiedFrom");
  });

  it("attaches the reviewed version, not a newer one", async () => {
    tierListRepo.findForTournament.mockImplementation(async (ref) =>
      ref.tierListVersion === 5 ? list({ ...incomingProps, version: 5 }) : current,
    );

    const result = await service.attach("league", "spring-cup", ORGANIZER, {
      tierListSlug: "incoming",
      version: 5,
    });

    expect(result.version).toBe(5);
    expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
      TOURNAMENT_ID,
      expect.objectContaining({ tierListPin: expect.objectContaining({ version: 5 }) }),
    );
  });

  it("turns on organizer editing only for the list's owner", async () => {
    const request = { tierListSlug: "incoming", organizersCanEdit: true };
    await expect(
      service.attach("league", "spring-cup", ORGANIZER, request),
    ).rejects.toMatchObject({ code: "LR-TIER-004" });

    access.resolve.mockResolvedValue({
      tierList: incoming,
      access: "manage",
      tournament: null,
      league: null,
    });
    await service.attach("league", "spring-cup", ORGANIZER, request);
    expect(tierListRepo.updateSettings).toHaveBeenCalledWith(SOURCE_ID, {
      editableBy: "league-1",
    });
  });

  describe("another version of the same list", () => {
    const newer = list({
      version: 5,
      tiers: [
        new Tier({ id: tierId("S"), name: "Top", cost: 25 }),
        new Tier({ id: tierId("Z"), name: "S", cost: 1 }),
      ],
    });

    beforeEach(() => {
      access.resolve.mockResolvedValue({
        tierList: newer,
        access: "view",
        tournament: null,
        league: null,
      });
    });

    it("matches requirements by tier before name and logs the version change", async () => {
      await service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "current" });

      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(
        TOURNAMENT_ID,
        expect.objectContaining({
          tierRequirements: [{ tierId: tierId("S"), required: 1 }],
        }),
      );
      expect(tierListRepo.incrementUseCount).not.toHaveBeenCalled();
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        ORGANIZER,
        expect.objectContaining({
          type: "tier-list.updated",
          summary: "Changed the tier list from version 3 to version 5",
        }),
      );
    });

    it("refuses the version it already uses", async () => {
      access.resolve.mockResolvedValue({
        tierList: current,
        access: "view",
        tournament: null,
        league: null,
      });

      await expect(
        service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "current" }),
      ).rejects.toMatchObject({ code: "VAL-002" });
    });
  });

  describe("copying the list for the tournament", () => {
    it("copies the version in use, keeps requirements and switches to it", async () => {
      const result = await service.copy("league", "spring-cup", ORGANIZER);

      expect(tierListRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Spring Cup Tier List",
          owner: ORGANIZER,
          editableBy: "league-1",
          copiedFrom: new Types.ObjectId(CURRENT_ID),
          copiedFromVersion: 3,
          state: toState(current),
        }),
      );
      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(TOURNAMENT_ID, {
        tierList: new Types.ObjectId(CREATED_ID),
        tierListPin: { version: 1, format: "Singles", ruleset: "Gen9 NatDex" },
      });
      expect(result).toEqual({
        slug: "created",
        name: "Spring Cup Tier List",
        version: 1,
      });
    });

    it("refuses when the tournament moved past the version the editor started from", async () => {
      await expect(
        service.copy("league", "spring-cup", ORGANIZER, { version: 2 }),
      ).rejects.toMatchObject({ code: "LR-TIER-005" });
      expect(tierListRepo.create).not.toHaveBeenCalled();
    });

    it("works without access to the list itself, but not for coaches or once completed", async () => {
      access.accessTo.mockResolvedValue({ tierList: current, access: "none" } as never);
      await expect(
        service.copy("league", "spring-cup", ORGANIZER),
      ).resolves.toBeDefined();
      await expect(
        service.copy("league", "spring-cup", "auth0|coach"),
      ).rejects.toMatchObject({ code: "AUTH-002" });

      tournamentRepo.findBySlug.mockResolvedValue(tournament({ completed: true }));
      await expect(
        service.copy("league", "spring-cup", ORGANIZER),
      ).rejects.toMatchObject({ code: "TRN-005" });
    });
  });

  describe("editing from the tournament", () => {
    const repriced = (extra: Partial<UpdateTournamentTierListDto> = {}) =>
      ({
        tiers: [{ id: tierId("S"), name: "S", cost: 25, pokemon: [] }],
        version: 3,
        ...extra,
      }) as UpdateTournamentTierListDto;
    const save = (extra?: Partial<UpdateTournamentTierListDto>) =>
      service.update("league", "spring-cup", ORGANIZER, repriced(extra));

    beforeEach(() => {
      tournamentRepo.findBySlug.mockResolvedValue(tournament({ tierListVersion: 3 }));
      tierListRepo.findById.mockImplementation(async () =>
        list({ version: 3, tiers: current.tiers, pokemon: current.pokemon }),
      );
    });

    it("saves a version, moves the tournament to it, logs it and reports lost requirements", async () => {
      const result = await save({ reason: "Fixing a typo" });

      expect(result).toMatchObject({ version: 4, orphanedRequirements: 1 });
      expect(tournamentRepo.updateSettings).toHaveBeenCalledWith(TOURNAMENT_ID, {
        tierListPin: { version: 4, format: "Singles", ruleset: "Gen9 NatDex" },
      });
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        ORGANIZER,
        expect.objectContaining({ type: "tier-list.edited", reason: "Fixing a typo" }),
      );
    });

    it("needs access to the list itself", async () => {
      access.accessTo.mockResolvedValue({ tierList: current, access: "view" } as never);
      await expect(save()).rejects.toMatchObject({ code: "LR-TIER-004" });
    });

    it("stops when the list has moved past the tournament's version", async () => {
      tierListRepo.findById.mockResolvedValue(list({ version: 5 }));

      await expect(save({ shared: true })).rejects.toMatchObject({
        code: "LR-TIER-012",
      });
      expect(history.saveState).not.toHaveBeenCalled();
    });

    it("asks before changing a list used outside the tournament", async () => {
      access.sharedBeyond.mockResolvedValue("public");

      await expect(save()).rejects.toMatchObject({ code: "LR-TIER-013" });
      await expect(save({ shared: true })).resolves.toMatchObject({ version: 4 });
    });

    it("needs an unlock once a pool has started, and logs it", async () => {
      draftRepo.findAllByTournament.mockResolvedValue([blindPool()]);

      await expect(save()).rejects.toMatchObject({ code: "LR-TIER-011" });
      await save({ unlocked: true, reason: "Rebalance" });
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        ORGANIZER,
        expect.objectContaining({ type: "settings.unlocked", reason: "Rebalance" }),
      );
    });

    it("never saves into a completed tournament", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(tournament({ completed: true }));
      await expect(save({ unlocked: true })).rejects.toMatchObject({ code: "TRN-005" });
    });

    it("moves the version for a changed ruleset but not for a new name", async () => {
      await service.updateSettings("league", "spring-cup", ORGANIZER, {
        ruleset: "Paldea Dex",
      });
      expect(history.saveState).toHaveBeenCalledWith(
        expect.objectContaining({
          next: expect.objectContaining({ ruleset: "Paldea Dex" }),
        }),
      );
      expect(tournamentRepo.updateSettings).toHaveBeenCalledTimes(1);

      draftRepo.findAllByTournament.mockResolvedValue([blindPool()]);
      const renamed = await service.updateSettings("league", "spring-cup", ORGANIZER, {
        name: "Spring",
      });
      expect(renamed.version).toBe(3);
      expect(tournamentRepo.updateSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe("draft rules lock", () => {
    beforeEach(() => {
      draftRepo.findAllByTournament.mockResolvedValue([blindPool()]);
    });

    it("refuses a swap once a pool has started unless Draft Rules was unlocked", async () => {
      await expect(
        service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "incoming" }),
      ).rejects.toMatchObject({ code: "LR-TIER-011" });
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("logs the unlock with the note when a locked swap goes through", async () => {
      await service.attach("league", "spring-cup", ORGANIZER, {
        tierListSlug: "incoming",
        unlocked: true,
        reason: "League vote",
      });

      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        ORGANIZER,
        expect.objectContaining({
          type: "settings.unlocked",
          target: expect.objectContaining({ id: "draft" }),
          reason: "League vote",
        }),
      );
    });

    it("stays open when only the dates have passed and no pool has started", async () => {
      draftRepo.findAllByTournament.mockResolvedValue([]);
      tournamentRepo.findBySlug.mockResolvedValue(
        tournament({
          draftStart: new Date(Date.now() - 60_000),
          seasonStart: new Date(Date.now() - 30_000),
        }),
      );

      await expect(
        service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "incoming" }),
      ).resolves.toBeDefined();
    });

    it("never swaps a completed tournament's list, unlocked or not", async () => {
      tournamentRepo.findBySlug.mockResolvedValue(tournament({ completed: true }));

      await expect(
        service.attach("league", "spring-cup", ORGANIZER, {
          tierListSlug: "incoming",
          unlocked: true,
        }),
      ).rejects.toMatchObject({ code: "TRN-005" });
    });

    it("swaps freely before the draft starts", async () => {
      draftRepo.findAllByTournament.mockResolvedValue([
        blindPool({ status: "PRE_DRAFT" }),
      ]);
      teamRepo.findAllByTournament.mockResolvedValue([]);

      await service.attach("league", "spring-cup", ORGANIZER, { tierListSlug: "incoming" });

      expect(tournamentRepo.updateSettings).toHaveBeenCalled();
      expect(logWriter.record).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ type: "settings.unlocked" }),
      );
    });
  });
});
