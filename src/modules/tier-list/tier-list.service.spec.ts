import { TransactionRunner } from "@core/database/transaction-runner";
import { LeagueRepository } from "@modules/league/league.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { HostedTournamentDocument } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { TournamentAudienceService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-audience.service";
import { Model, Types } from "mongoose";
import { DraftRulesLockService } from "./draft-rules-lock.service";
import { TierListAccessService } from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { TierListRevisionRepository } from "./tier-list-revision.repository";
import { Tier, TierList, TierListPokemon } from "./tier-list.domain";
import { UpdateTierListDto, UpdateTierListSettingsDto } from "./tier-list.dto";
import { TierListMapper } from "./tier-list.mapper";
import { TierListRepository } from "./tier-list.repository";
import { TierListService } from "./tier-list.service";
import { emptyState, toState } from "./tier-list.state";
import { tierId } from "./tier-list.test-ids";

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    description: "desc",
    createdBy: "auth0|owner",
    owner: { kind: "user", sub: overrides.createdBy ?? "auth0|owner" },
    pokemon: new Map(),
    tiers: [],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

const LEAGUE_ID = "64b000000000000000000001";

const KANTO = {
  _id: LEAGUE_ID,
  slug: "kanto",
  name: "Kanto League",
  owner: "auth0|league-owner",
  organizers: [{ sub: "auth0|organizer" }],
};

function organizedBy(sub: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "tournament-1",
    slug: "spring-cup",
    leagueSlug: "league",
    name: "Spring Cup",
    owner: "auth0|league-owner",
    staff: [{ sub, role: "organizer" }],
    tierListId: "tierlist-1",
    phase: "drafting",
    visibility: "public",
    viewers: [],
    tierRequirements: [],
    signUpAccess: "open",
    completed: false,
    ...overrides,
  } as unknown as HostedTournament;
}

describe("TierListService", () => {
  let tierListRepo: jest.Mocked<TierListRepository>;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let leagueRepo: jest.Mocked<LeagueRepository>;
  let poolStatuses: string[];
  let revisionRepo: jest.Mocked<TierListRevisionRepository>;
  let logWriter: jest.Mocked<TournamentLogWriter>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let service: TierListService;
  let tournamentModel: Model<HostedTournamentDocument>;
  let coachRepo: { findByAuth0Id: jest.Mock };
  let applicationRepo: { findAllByApplicant: jest.Mock };
  let audienceTeamRepo: { findManyByIds: jest.Mock };

  beforeEach(() => {
    coachRepo = { findByAuth0Id: jest.fn().mockResolvedValue([]) };
    applicationRepo = { findAllByApplicant: jest.fn().mockResolvedValue([]) };
    audienceTeamRepo = { findManyByIds: jest.fn().mockResolvedValue([]) };
    tierListRepo = {
      findById: jest.fn(),
      deleteById: jest.fn().mockResolvedValue(undefined),
      updateSettings: jest.fn(),
      saveContent: jest.fn().mockImplementation(async (_list, expected: number) => expected + 1),
    } as unknown as jest.Mocked<TierListRepository>;
    tierListRepo.updateSettings.mockImplementation(async () => buildTierList());
    tournamentRepo = {
      findById: jest.fn(),
      findManyByIds: jest.fn(async (ids: string[]) =>
        ids.map((id) => organizedBy("auth0|organizer", { id: id.toString() })),
      ),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    revisionRepo = {
      create: jest.fn().mockResolvedValue(undefined),
      find: jest.fn(),
      deleteForTierList: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TierListRevisionRepository>;
    logWriter = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TournamentLogWriter>;
    teamRepo = {
      countApprovedByTournaments: jest.fn().mockResolvedValue(new Map()),
    } as unknown as jest.Mocked<TeamRepository>;
    tournamentModel = {
      find: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      }),
    } as unknown as Model<HostedTournamentDocument>;
    leagueRepo = {
      findById: jest.fn().mockResolvedValue(KANTO),
      findBySlug: jest.fn().mockResolvedValue(KANTO),
      findManagedBy: jest.fn().mockResolvedValue([]),
      findManyByIds: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueRepository>;
    poolStatuses = [];
    const draftModel = {
      find: jest.fn(() => ({
        select: () => ({
          lean: () => ({
            exec: async () => poolStatuses.map((status) => ({ status })),
          }),
        }),
      })),
    } as never;
    const access = new TierListAccessService(
      tierListRepo,
      tournamentRepo,
      leagueRepo,
      {
        displayNamesFor: jest.fn(
          async (ids: string[]) => new Map(ids.map((id) => [id, id])),
        ),
      } as never,
      new TournamentAudienceService(
        coachRepo as never,
        audienceTeamRepo as never,
        applicationRepo as never,
      ),
    );
    service = new TierListService(
      tierListRepo,
      access,
      new TierListHistoryService(tierListRepo, revisionRepo),
      revisionRepo,
      teamRepo,
      logWriter,
      { run: (work: () => Promise<unknown>) => work() } as TransactionRunner,
      tournamentModel,
      new DraftRulesLockService(draftModel, logWriter),
    );
  });

  describe("getTierList", () => {
    it("throws FORBIDDEN when editing and the caller can't edit", async () => {
      const tierList = buildTierList({ createdBy: "auth0|owner" });
      tierListRepo.findById.mockResolvedValue(tierList);

      await expect(
        service.getTierList("tierlist-1", "auth0|stranger", true),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
    });

    it("doesn't check edit permission in view-only mode", async () => {
      const tierList = buildTierList({ createdBy: "auth0|owner" });
      tierListRepo.findById.mockResolvedValue(tierList);

      await expect(
        service.getTierList("tierlist-1", "auth0|stranger", false),
      ).resolves.toBeDefined();
    });

    describe("reusing a built view", () => {
      const named = (name: string, version: number, ruleset = "Gen9 NatDex") =>
        buildTierList({
          version,
          ruleset,
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
          pokemon: new Map([
            ["pikachu", new TierListPokemon({ name, tierId: tierId("S") })],
          ]),
        });
      const read = async (edit = false) =>
        (await service.getTierList("tierlist-1", "auth0|owner", edit)).tierList;

      it("hands back the same view while the version is unchanged", async () => {
        tierListRepo.findById.mockImplementation(async () => named("Sparky", 3));
        expect(await read()).toBe(await read());
      });

      it("shows an edit on the very next request", async () => {
        tierListRepo.findById.mockResolvedValueOnce(named("Sparky", 3));
        tierListRepo.findById.mockResolvedValueOnce(named("Zappy", 4));
        expect((await read())[0].pokemon[0].name).toBe("Sparky");
        expect((await read())[0].pokemon[0].name).toBe("Zappy");
      });

      it("rebuilds when the ruleset changes", async () => {
        tierListRepo.findById.mockResolvedValueOnce(named("Sparky", 3));
        tierListRepo.findById.mockResolvedValueOnce(named("Sparky", 3, "Paldea Dex"));
        expect(await read()).not.toBe(await read());
      });

      it("keeps the editor's view apart from the reader's", async () => {
        tierListRepo.findById.mockImplementation(async () => named("Sparky", 3));
        await read();
        const editing = await service.getTierList("tierlist-1", "auth0|owner", true);
        const reading = await service.getTierList("tierlist-1", "auth0|owner", false);
        expect(editing.untiered).toBeDefined();
        expect(reading.untiered).toBeUndefined();
      });

      it("still refuses someone who loses access", async () => {
        tierListRepo.findById.mockResolvedValueOnce(named("Sparky", 3));
        await read();
        const hidden = named("Sparky", 3);
        hidden.visibility = "private";
        tierListRepo.findById.mockResolvedValueOnce(hidden);
        await expect(
          service.getTierList("tierlist-1", "auth0|stranger", false),
        ).rejects.toMatchObject({ code: "LR-TIER-001" });
      });
    });

    it("assembles the tier list view with tiered Pokemon mapped to their stored display name", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Sparky", tierId: tierId("S") })],
        ]),
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      expect(result.ruleset).toBe("Gen9 NatDex");
      expect(result.name).toBe("Spring Tier List");
      expect(result.description).toBe("desc");
      expect(result.tierList).toEqual([
        {
          id: tierId("S"),
          name: "S",
          cost: 30,
          pokemon: [
            expect.objectContaining({ id: "pikachu", name: "Sparky" }),
          ],
        },
      ]);
    });

    it("filters banned moves down to ones the Pokemon can actually learn", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ]),
        banned: { moves: ["thunderbolt", "flamethrower"], abilities: [] },
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      const pikachuView = result.tierList[0].pokemon[0] as any;
      expect(pikachuView.banned.moves).toEqual(["thunderbolt"]);
    });

    it("filters banned abilities down to ones the Pokemon actually has", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ]),
        banned: { moves: [], abilities: ["Lightning Rod", "Levitate"] },
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      const pikachuView = result.tierList[0].pokemon[0] as any;
      expect(pikachuView.banned.abilities).toEqual(["Lightning Rod"]);
    });

    it("shows a Pokemon's own ability bans beside the list-wide ones", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          [
            "pikachu",
            new TierListPokemon({
              name: "Pikachu",
              tierId: tierId("S"),
              bannedAbilities: ["Static"],
            }),
          ],
          ["raichu", new TierListPokemon({ name: "Raichu", tierId: tierId("S") })],
        ]),
        banned: { moves: [], abilities: ["Lightning Rod"] },
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      const [pikachu, raichu] = result.tierList[0].pokemon;
      expect(result.bannedAbilities).toEqual(["Lightning Rod"]);
      expect(pikachu.bannedAbilities).toEqual(["Static"]);
      expect(pikachu.banned?.abilities).toEqual(["Lightning Rod", "Static"]);
      expect(raichu.bannedAbilities).toBeUndefined();
      expect(raichu.banned?.abilities).toEqual(["Lightning Rod"]);
    });

    it("omits the banned field entirely when no banned move/ability applies", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ]),
        banned: { moves: ["flamethrower"], abilities: ["Levitate"] },
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      const pikachuView = result.tierList[0].pokemon[0] as any;
      expect(pikachuView.banned).toBeUndefined();
    });

    it.each([
      ["view", false],
      ["edit", true],
    ])("moves banned Pokemon out of their tier into the banned list in %s mode", async (_mode, edit) => {
      const tierList = buildTierList({
        createdBy: "auth0|owner",
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S"), banned: true })],
          ["raichu", new TierListPokemon({ name: "Raichu", tierId: tierId("S") })],
          [
            "bulbasaur",
            new TierListPokemon({ name: "Bulbasaur", tierId: undefined, banned: true }),
          ],
        ]),
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", "auth0|owner", edit);

      expect(result.tierList.map((t) => t.name)).toEqual(["S"]);
      expect(result.tierList[0].pokemon.map((p) => p.id)).toEqual(["raichu"]);
      expect(result.banned.map((p) => p.id).sort()).toEqual(["bulbasaur", "pikachu"]);
    });

    it("returns an empty banned list when nothing is banned", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
        ]),
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      expect(result.banned).toEqual([]);
    });

    it("returns a tier the owner named Banned as an ordinary tier", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("Banned"), name: "Banned", cost: 5 })],
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("Banned") })],
        ]),
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      expect(result.tierList).toEqual([
        expect.objectContaining({ id: tierId("Banned"), name: "Banned", cost: 5 }),
      ]);
      expect(result.banned).toEqual([]);
    });

    it("includes addons only when present and non-empty", async () => {
      const tierList = buildTierList({
        tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        pokemon: new Map([
          [
            "pikachu",
            new TierListPokemon({
              name: "Pikachu",
              tierId: tierId("S"),
              addons: [{ name: "Light Ball", cost: 5 }],
            }),
          ],
          ["raichu", new TierListPokemon({ name: "Raichu", tierId: tierId("S") })],
        ]),
      });
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getTierList("tierlist-1", undefined, false);

      const views = result.tierList[0].pokemon as any[];
      expect(views.find((p) => p.id === "pikachu").addons).toEqual([
        { name: "Light Ball", cost: 5 },
      ]);
      expect(views.find((p) => p.id === "raichu").addons).toBeUndefined();
    });

    describe("edit mode", () => {
      it("lists every species outside a tier and the banned list as untiered", async () => {
        const tierList = buildTierList({
          createdBy: "auth0|owner",
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
          pokemon: new Map([
            ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
            ["raichu", new TierListPokemon({ name: "Raichu", banned: true })],
            ["mew", new TierListPokemon({ name: "Mew", tierId: tierId("gone") })],
          ]),
        });
        tierListRepo.findById.mockResolvedValue(tierList);

        const result = await service.getTierList("tierlist-1", "auth0|owner", true);

        const untieredIds = result.untiered!.map((p) => p.id);
        expect(untieredIds).not.toContain("pikachu");
        expect(untieredIds).not.toContain("raichu");
        expect(untieredIds).toContain("mew");
        expect(untieredIds).toContain("bulbasaur");
        expect(result.tierList.map((t) => t.name)).toEqual(["S"]);
      });

      it("scores against the ruleset so an empty list still ranks its Pokémon", async () => {
        const tierList = buildTierList({
          createdBy: "auth0|owner",
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        });
        tierListRepo.findById.mockResolvedValue(tierList);

        const result = await service.getTierList("tierlist-1", "auth0|owner", true);

        const overall = new Set(result.untiered!.map((p) => p.scores.overall));
        expect(overall.size).toBeGreaterThan(1);
      });

      it("leaves untiered out in view mode", async () => {
        const tierList = buildTierList({ tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })] });
        tierListRepo.findById.mockResolvedValue(tierList);

        const result = await service.getTierList("tierlist-1", undefined, false);

        expect(result).not.toHaveProperty("untiered");
      });
    });
  });

  describe("visibility", () => {
    it("hides a private list from strangers as if it didn't exist", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "private" }));

      await expect(
        service.getTierList("tierlist-1", "auth0|stranger", false),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
    });

    it("lets organizers edit their tournament's copy, and nobody else", async () => {
      const copy = buildTierList({ tournamentId: "tournament-1", createdBy: "auth0|creator" });
      tierListRepo.findById.mockResolvedValue(copy);
      tournamentRepo.findById.mockResolvedValue(organizedBy("auth0|organizer"));

      await expect(
        service.getTierList("tierlist-1", "auth0|organizer", true),
      ).resolves.toBeDefined();
      await expect(
        service.getTierList("tierlist-1", "auth0|creator", true),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
    });

    describe("a private tournament's copy", () => {
      const privateTournament = () =>
        organizedBy("auth0|organizer", { visibility: "private", viewers: ["auth0|viewer"] });

      beforeEach(() => {
        tierListRepo.findById.mockResolvedValue(
          buildTierList({ tournamentId: "tournament-1", createdBy: "auth0|creator" }),
        );
        tournamentRepo.findById.mockResolvedValue(privateTournament());
      });

      it("is hidden from a stranger and a signed-out viewer on every read route", async () => {
        for (const sub of ["auth0|stranger", undefined]) {
          const reads = [
            service.getTierList("tierlist-1", sub, false),
            service.getSettings("tierlist-1", sub),
            service.revisions("tierlist-1", sub),
            service.legality("tierlist-1", sub),
            service.export("tierlist-1", sub),
            service.compare("tierlist-1", sub, { other: "tierlist-1" } as never),
          ];
          for (const read of reads)
            await expect(read).rejects.toMatchObject({ code: "LR-TIER-001" });
        }
      });

      it("stays readable to organizers, link viewers, coaches and applicants", async () => {
        audienceTeamRepo.findManyByIds.mockResolvedValue([
          { tournamentId: { toString: () => "tournament-1" } },
        ]);
        coachRepo.findByAuth0Id.mockImplementation(async (sub: string) =>
          sub === "auth0|coach" ? [{ teamId: "team-1" }] : [],
        );
        applicationRepo.findAllByApplicant.mockImplementation(async (sub: string) =>
          sub === "auth0|applicant"
            ? [{ tournamentId: { toString: () => "tournament-1" } }]
            : [],
        );

        for (const sub of [
          "auth0|organizer",
          "auth0|viewer",
          "auth0|coach",
          "auth0|applicant",
        ])
          await expect(
            service.getTierList("tierlist-1", sub, false),
          ).resolves.toBeDefined();
      });

      it("is open to everyone once the tournament is public", async () => {
        tournamentRepo.findById.mockResolvedValue(
          organizedBy("auth0|organizer", { visibility: "public" }),
        );

        await expect(
          service.getTierList("tierlist-1", undefined, false),
        ).resolves.toBeDefined();
      });
    });

    it("lets the league's organizers manage its list, and hides it from everyone else", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          visibility: "private",
          createdBy: "auth0|organizer",
          owner: { kind: "league", leagueId: LEAGUE_ID },
        }),
      );

      const organizer = await service.getTierList("tierlist-1", "auth0|organizer", true);
      const owner = await service.getTierList("tierlist-1", "auth0|league-owner", true);

      expect(organizer.meta.access).toBe("manage");
      expect(owner.meta.access).toBe("manage");
      expect(leagueRepo.findById).toHaveBeenCalledWith(LEAGUE_ID);
      expect(organizer.meta.owner).toEqual({
        kind: "league",
        slug: "kanto",
        name: "Kanto League",
      });
      expect(organizer.meta.authorName).toBe("Kanto League");
      await expect(
        service.getTierList("tierlist-1", "auth0|stranger", false),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
    });

    it("hides a private league list once its league is gone", async () => {
      leagueRepo.findById.mockRejectedValue(new Error("not found"));
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          visibility: "private",
          owner: { kind: "league", leagueId: LEAGUE_ID },
        }),
      );

      await expect(
        service.getTierList("tierlist-1", "auth0|organizer", false),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
    });

    it("freezes a tournament's copy once it is replaced", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ tournamentId: "tournament-1", retiredAt: new Date() }),
      );
      tournamentRepo.findById.mockResolvedValue(organizedBy("auth0|organizer"));

      await expect(
        service.getTierList("tierlist-1", "auth0|organizer", true),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
    });
  });

  describe("getSettings", () => {
    it("returns the settings with the viewer's access", async () => {
      const tierList = buildTierList();
      tierListRepo.findById.mockResolvedValue(tierList);

      const result = await service.getSettings("tierlist-1", "auth0|owner");

      expect(tierListRepo.findById).toHaveBeenCalledWith("tierlist-1", undefined);
      expect(result).toEqual({
        ...TierListMapper.toSettingsPayload(tierList),
        access: "manage",
      });
    });
  });

  describe("updateSettings", () => {
    it("throws FORBIDDEN when the caller can't edit", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ createdBy: "auth0|owner" }));

      await expect(
        service.updateSettings("tierlist-1", "auth0|stranger", {} as UpdateTierListSettingsDto),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("only includes explicitly provided fields in the update", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ createdBy: "auth0|owner" }));

      const result = await service.updateSettings("tierlist-1", "auth0|owner", {
        name: "New Name",
      } as UpdateTierListSettingsDto);

      expect(tierListRepo.updateSettings).toHaveBeenCalledWith("tierlist-1", {
        name: "New Name",
      });
      expect(result.message).toBe("Tier list settings saved.");
    });

    it("shares a list without asking for an author name", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "private" }));

      await service.updateSettings("tierlist-1", "auth0|owner", {
        visibility: "public",
      } as UpdateTierListSettingsDto);
      expect(tierListRepo.updateSettings).toHaveBeenCalledWith("tierlist-1", {
        visibility: "public",
      });
    });

    it("credits a personal list to its owner's current display name", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "public" }));

      const view = await service.getTierList("tierlist-1", undefined, false);

      expect(view.meta.authorName).toBe("auth0|owner");
    });

    it("keeps sharing settings off a tournament's copy", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ tournamentId: "tournament-1" }));
      tournamentRepo.findById.mockResolvedValue(organizedBy("auth0|organizer"));

      await expect(
        service.updateSettings("tierlist-1", "auth0|organizer", {
          visibility: "public",
        } as UpdateTierListSettingsDto),
      ).rejects.toMatchObject({ code: "LR-TIER-008" });
    });
  });

  describe("updateTierList", () => {
    it("throws FORBIDDEN when the caller can't edit", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ createdBy: "auth0|owner" }));

      await expect(
        service.updateTierList("tierlist-1", "auth0|stranger", { tiers: [] } as UpdateTierListDto),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.saveContent).not.toHaveBeenCalled();
    });

    it("saves the change and records a revision with a summary", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 4 }));
      const dto = {
        tiers: [
          { name: "S", cost: 30, pokemon: [{ id: "garchomp", name: "Garchomp" }] },
        ],
        version: 4,
      } as UpdateTierListDto;

      const result = await service.updateTierList("tierlist-1", "auth0|owner", dto);

      expect(tierListRepo.saveContent).toHaveBeenCalledWith(expect.any(TierList), 4);
      expect(result.version).toBe(5);
      expect(result.summary).toBe("Added 1 Pokémon, added tier S");
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 5,
          actor: "auth0|owner",
          kind: "edit",
          summary: "Added 1 Pokémon, added tier S",
        }),
      );
    });

    it("refuses a save that started from an older version", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 6 }));

      await expect(
        service.updateTierList("tierlist-1", "auth0|owner", {
          tiers: [{ name: "S", cost: 30, pokemon: [] }],
          version: 5,
        } as UpdateTierListDto),
      ).rejects.toMatchObject({ code: "LR-TIER-005" });
      expect(tierListRepo.saveContent).not.toHaveBeenCalled();
    });

    describe("a save that started from an older version", () => {
      const tiers = () => [
        new Tier({ id: tierId("S"), name: "S", cost: 30 }),
        new Tier({ id: tierId("A"), name: "A", cost: 20 }),
      ];
      const listWith = (version: number, placement: Record<string, string>) =>
        buildTierList({
          version,
          tiers: tiers(),
          pokemon: new Map(
            Object.entries(placement).map(([id, tier]) => [
              id,
              new TierListPokemon({ name: id, tierId: tierId(tier) }),
            ]),
          ),
        });
      const mine = (
        a: { id: string; name: string; notes?: string }[],
        s: { id: string; name: string }[] = [],
        aCost = 20,
      ) =>
        ({
          version: 5,
          tiers: [
            { id: tierId("S"), name: "S", cost: 30, pokemon: s },
            { id: tierId("A"), name: "A", cost: aCost, pokemon: a },
          ],
        }) as UpdateTierListDto;

      beforeEach(() => {
        revisionRepo.find.mockResolvedValue({
          state: toState(listWith(5, { garchomp: "S", kingambit: "A" })),
        } as never);
      });

      it("merges it when nobody changed the same thing", async () => {
        tierListRepo.findById.mockResolvedValue(
          listWith(6, { garchomp: "S", kingambit: "S" }),
        );

        const result = await service.updateTierList(
          "tierlist-1",
          "auth0|owner",
          mine([
            { id: "garchomp", name: "garchomp" },
            { id: "kingambit", name: "kingambit" },
          ]),
        );

        expect(result.merged).toBe(true);
        expect(tierListRepo.saveContent).toHaveBeenCalledWith(expect.any(TierList), 6);
        const saved = tierListRepo.saveContent.mock.calls[0][0] as TierList;
        expect(saved.pokemon.get("garchomp")?.tierId).toBe(tierId("A"));
        expect(saved.pokemon.get("kingambit")?.tierId).toBe(tierId("S"));
      });

      it("refuses it and names the Pokémon both people changed", async () => {
        tierListRepo.findById.mockResolvedValue(
          listWith(6, { garchomp: "S", kingambit: "S" }),
        );

        await expect(
          service.updateTierList(
            "tierlist-1",
            "auth0|owner",
            mine([{ id: "kingambit", name: "kingambit", notes: "no Supreme Overlord" }], [
              { id: "garchomp", name: "garchomp" },
            ]),
          ),
        ).rejects.toMatchObject({
          code: "LR-TIER-005",
          details: { conflicts: ["kingambit"] },
        });
        expect(tierListRepo.saveContent).not.toHaveBeenCalled();
      });

      it("refuses it when both people repriced the same tier", async () => {
        const theirs = listWith(6, { garchomp: "S", kingambit: "A" });
        theirs.tiers = [
          theirs.tiers[0],
          new Tier({ id: tierId("A"), name: "A", cost: 18 }),
          ...theirs.tiers.slice(2),
        ];
        tierListRepo.findById.mockResolvedValue(theirs);

        await expect(
          service.updateTierList(
            "tierlist-1",
            "auth0|owner",
            mine([{ id: "kingambit", name: "kingambit" }], [{ id: "garchomp", name: "garchomp" }], 22),
          ),
        ).rejects.toMatchObject({ code: "LR-TIER-005", details: { conflicts: ["A"] } });
      });
    });

    it("keeps the state before history started as version 0", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 0 }));

      await service.updateTierList("tierlist-1", "auth0|owner", {
        tiers: [{ name: "S", cost: 30, pokemon: [] }],
      } as UpdateTierListDto);

      expect(revisionRepo.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ version: 0, summary: "Before history started" }),
      );
      expect(revisionRepo.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ version: 1 }),
      );
    });

    it("writes nothing when the save changes nothing", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 2 }));

      const result = await service.updateTierList("tierlist-1", "auth0|owner", {
        tiers: [],
      } as unknown as UpdateTierListDto);

      expect(result.version).toBe(2);
      expect(tierListRepo.saveContent).not.toHaveBeenCalled();
      expect(revisionRepo.create).not.toHaveBeenCalled();
    });

    it("logs an organizer's edit to a live tournament's list", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          tournamentId: "tournament-1",
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
          version: 3,
        }),
      );
      tournamentRepo.findById.mockResolvedValue(organizedBy("auth0|organizer"));

      await service.updateTierList("tierlist-1", "auth0|organizer", {
        tiers: [{ id: tierId("S"), name: "S", cost: 25, pokemon: [] }],
        version: 3,
        reason: "Fixing a typo",
      } as UpdateTierListDto);

      expect(logWriter.record).toHaveBeenCalledWith(
        expect.objectContaining({ id: "tournament-1" }),
        "auth0|organizer",
        expect.objectContaining({
          type: "tier-list.edited",
          summary: "Repriced S 30 → 25",
          reason: "Fixing a typo",
        }),
      );
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ actor: "auth0|organizer" }),
      );
    });

    describe("draft rules lock", () => {
      const lockedList = () =>
        buildTierList({
          tournamentId: "tournament-1",
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
          version: 3,
        });
      const repriced = (extra: Partial<UpdateTierListDto> = {}) =>
        ({
          tiers: [{ id: tierId("S"), name: "S", cost: 25, pokemon: [] }],
          version: 3,
          ...extra,
        }) as UpdateTierListDto;

      beforeEach(() => {
        poolStatuses = ["IN_PROGRESS"];
        tierListRepo.findById.mockResolvedValue(lockedList());
        tournamentRepo.findById.mockResolvedValue(organizedBy("auth0|organizer"));
      });

      it("refuses an edit once a pool has started", async () => {
        await expect(
          service.updateTierList("tierlist-1", "auth0|organizer", repriced()),
        ).rejects.toMatchObject({ code: "LR-TIER-011" });
        expect(revisionRepo.create).not.toHaveBeenCalled();
      });

      it("saves an unlocked edit and logs the unlock with its note", async () => {
        await service.updateTierList(
          "tierlist-1",
          "auth0|organizer",
          repriced({ unlocked: true, reason: "Rebalance" }),
        );

        expect(logWriter.record).toHaveBeenCalledWith(
          expect.objectContaining({ id: "tournament-1" }),
          "auth0|organizer",
          expect.objectContaining({ type: "settings.unlocked", reason: "Rebalance" }),
        );
        expect(logWriter.record).toHaveBeenCalledWith(
          expect.anything(),
          "auth0|organizer",
          expect.objectContaining({ type: "tier-list.edited", reason: "Rebalance" }),
        );
      });

      it("logs no unlock when the unlocked save changes nothing", async () => {
        await service.updateTierList(
          "tierlist-1",
          "auth0|organizer",
          {
            tiers: [{ id: tierId("S"), name: "S", cost: 30, pokemon: [] }],
            version: 3,
            unlocked: true,
          } as UpdateTierListDto,
        );

        expect(logWriter.record).not.toHaveBeenCalled();
      });

      it("refuses a format change once the draft has started", async () => {
        await expect(
          service.updateSettings("tierlist-1", "auth0|organizer", { format: "VGC" }),
        ).rejects.toMatchObject({ code: "LR-TIER-011" });
        expect(tierListRepo.updateSettings).not.toHaveBeenCalled();
      });

      it("still renames a locked list without an unlock", async () => {
        await service.updateSettings("tierlist-1", "auth0|organizer", { name: "Spring" });

        expect(tierListRepo.updateSettings).toHaveBeenCalled();
      });

      it("tells the editor the list is locked", async () => {
        const result = await service.getTierList("tierlist-1", "auth0|organizer", true);

        expect(result.meta.locked).toBe(true);
      });

      it("never saves into a completed tournament's list, unlocked or not", async () => {
        const completed = organizedBy("auth0|organizer", { completed: true });

        await expect(
          service.save(
            { tierList: lockedList(), access: "edit", tournament: completed, league: null },
            "auth0|organizer",
            { next: emptyState(), expectedVersion: 3, kind: "pull", unlocked: true },
          ),
        ).rejects.toMatchObject({ code: "TRN-005" });
        expect(revisionRepo.create).not.toHaveBeenCalled();
      });

      it("leaves a list outside any tournament unlocked", async () => {
        tierListRepo.findById.mockResolvedValue(
          buildTierList({ tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })], version: 3 }),
        );

        await service.updateTierList("tierlist-1", "auth0|owner", repriced());

        expect(revisionRepo.create).toHaveBeenCalled();
      });
    });

    it("logs edits before sign-ups open", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          tournamentId: "tournament-1",
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        }),
      );
      tournamentRepo.findById.mockResolvedValue(
        organizedBy("auth0|organizer", { signUpAccess: "closed" }),
      );

      await service.updateTierList("tierlist-1", "auth0|organizer", {
        tiers: [{ id: tierId("S"), name: "S", cost: 25, pokemon: [] }],
      } as UpdateTierListDto);

      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        "auth0|organizer",
        expect.objectContaining({ type: "tier-list.edited" }),
      );
    });

    it("reports requirements left pointing at a deleted tier", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          tournamentId: "tournament-1",
          tiers: [new Tier({ id: tierId("S"), name: "S", cost: 30 })],
        }),
      );
      tournamentRepo.findById.mockResolvedValue(
        organizedBy("auth0|organizer", {
          tierRequirements: [{ tierId: tierId("S"), required: 2 }],
        }),
      );

      const result = await service.updateTierList("tierlist-1", "auth0|organizer", {
        tiers: [],
      } as unknown as UpdateTierListDto);

      expect(result.orphanedRequirements).toEqual([
        { tournament: "Spring Cup", requirements: 1 },
      ]);
    });
  });

  describe("revert", () => {
    it("restores an old version as a new revision", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ version: 5, tiers: [new Tier({ id: tierId("A"), name: "A", cost: 10 })] }),
      );
      revisionRepo.find.mockResolvedValue({
        version: 2,
        state: {
          tiers: [{ id: tierId("S"), name: "S", cost: 30 }],
          pokemon: {},
          banned: { moves: [], abilities: [] },
        },
      } as never);

      const result = await service.revert("tierlist-1", "auth0|owner", 2, { version: 5 });

      expect(result.version).toBe(6);
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "revert", restoredFrom: 2, version: 6 }),
      );
    });
  });

  describe("owners", () => {
    beforeEach(() => {
      tierListRepo.create = jest.fn().mockImplementation(async (input) =>
        buildTierList({
          id: new Types.ObjectId().toString(),
          name: input.name,
          createdBy: input.createdBy,
          owner: input.owner,
        }),
      );
      tierListRepo.incrementForkCount = jest.fn().mockResolvedValue(undefined);
      tierListRepo.moveToLeague = jest.fn().mockResolvedValue(true);
    });

    it("creates a list in a league its organizer runs, credited to the league", async () => {
      const result = await service.create(
        {
          name: "House List",
          format: "Singles",
          ruleset: "Gen9 NatDex",
          league: "kanto",
        },
        "auth0|organizer",
      );

      expect(tierListRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: { kind: "league", leagueId: LEAGUE_ID },
          createdBy: "auth0|organizer",
        }),
      );
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ actor: "auth0|organizer" }),
      );
      expect(result.league).toBe("kanto");
    });

    it("refuses to create a list in a league the caller doesn't run", async () => {
      await expect(
        service.create(
          { name: "House List", format: "Singles", ruleset: "Gen9 NatDex", league: "kanto" },
          "auth0|stranger",
        ),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.create).not.toHaveBeenCalled();
    });

    it("keeps a new list personal when no league is named", async () => {
      await service.create(
        { name: "Mine", format: "Singles", ruleset: "Gen9 NatDex" },
        "auth0|owner",
      );

      expect(tierListRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ owner: { kind: "user", sub: "auth0|owner" } }),
      );
    });

    it("copies a public list into a league", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ id: new Types.ObjectId().toString(), createdBy: "auth0|someone" }),
      );

      await service.fork("tierlist-1", { league: "kanto" }, "auth0|organizer");

      expect(tierListRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ owner: { kind: "league", leagueId: LEAGUE_ID } }),
      );
    });

    it("moves the owner's personal list into a league", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ createdBy: "auth0|organizer" }),
      );

      const result = await service.moveToLeague("tierlist-1", "auth0|organizer", "kanto");

      expect(tierListRepo.moveToLeague).toHaveBeenCalledWith(
        "tierlist-1",
        "auth0|organizer",
        LEAGUE_ID,
      );
      expect(result).toEqual({ slug: "tierlist1", league: "kanto" });
    });

    it("refuses a move by anyone but the list's owner", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ createdBy: "auth0|owner", visibility: "public" }),
      );

      await expect(
        service.moveToLeague("tierlist-1", "auth0|organizer", "kanto"),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.moveToLeague).not.toHaveBeenCalled();
    });

    it("refuses a move into a league the owner doesn't run", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ createdBy: "auth0|owner" }));

      await expect(
        service.moveToLeague("tierlist-1", "auth0|owner", "kanto"),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.moveToLeague).not.toHaveBeenCalled();
    });

    it("lists the caller's leagues' lists, named after their league", async () => {
      leagueRepo.findManagedBy.mockResolvedValue([KANTO] as never);
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          {
            slug: "house",
            owner: { kind: "league", id: LEAGUE_ID, slug: null, name: null },
          },
        ],
        total: 1,
      });

      const result = await service.browse({ scope: "leagues" }, "auth0|organizer");

      expect(tierListRepo.browse).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "leagues",
          leagueRoles: new Map([[LEAGUE_ID, "organizer"]]),
        }),
      );
      expect(result.tierLists[0]).toMatchObject({
        authorName: "Kanto League",
        owner: { kind: "league", id: LEAGUE_ID, slug: "kanto", name: "Kanto League" },
      });
      expect(leagueRepo.findManyByIds).not.toHaveBeenCalled();
    });

    it("looks up the league behind a public league list the viewer doesn't run", async () => {
      leagueRepo.findManyByIds.mockResolvedValue([KANTO] as never);
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          { slug: "house", owner: { kind: "league", id: LEAGUE_ID, slug: null, name: null } },
          { slug: "solo", owner: { kind: "user", sub: "auth0|brock" } },
        ],
        total: 2,
      });

      const result = await service.browse({}, undefined);

      expect(leagueRepo.findManyByIds).toHaveBeenCalledWith([LEAGUE_ID]);
      expect(result.tierLists[0].owner).toMatchObject({ slug: "kanto" });
      expect(result.tierLists[1]).toMatchObject({
        authorName: "auth0|brock",
        owner: { kind: "user" },
      });
      expect(result.tierLists[1].owner).toEqual({ kind: "user" });
    });

    it("filters to official lists and can list them first", async () => {
      tierListRepo.browse = jest.fn().mockResolvedValue({ rows: [], total: 0 });

      await service.browse({ official: "true", officialFirst: "true" }, undefined);

      expect(tierListRepo.browse).toHaveBeenCalledWith(
        expect.objectContaining({ official: true, officialFirst: true }),
      );
    });

    it("offers lists from live advertised tournaments, credited to the tournament", async () => {
      const open = new Types.ObjectId();
      const preparing = new Types.ObjectId();
      const inviteOnlyWithTeams = new Types.ObjectId();
      leagueRepo.findManyByIds.mockResolvedValue([KANTO] as never);
      (tournamentModel.find as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          { _id: open, name: "Spring Cup", slug: "spring", league: LEAGUE_ID, signUpAccess: "open" },
          { _id: preparing, name: "Fall Cup", slug: "fall", league: LEAGUE_ID, signUpAccess: "closed" },
          {
            _id: inviteOnlyWithTeams,
            name: "Winter Cup",
            slug: "winter",
            league: LEAGUE_ID,
            signUpAccess: "closed",
          },
        ]),
      });
      teamRepo.countApprovedByTournaments.mockResolvedValue(
        new Map([[inviteOnlyWithTeams.toString(), 3]]),
      );
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          {
            slug: "spring-list",
            owner: { kind: "league", id: LEAGUE_ID, slug: null, name: null },
            tournament: { id: open.toString(), name: null, tournamentSlug: null, leagueSlug: null },
          },
        ],
        total: 1,
      });

      const result = await service.browse({}, undefined);

      expect(tournamentModel.find).toHaveBeenCalledWith({
        advertised: true,
        visibility: { $ne: "private" },
      });
      expect(tierListRepo.browse).toHaveBeenCalledWith(
        expect.objectContaining({
          publicTournamentIds: [open.toString(), inviteOnlyWithTeams.toString()],
        }),
      );
      expect(result.tierLists[0]).toMatchObject({
        authorName: "Spring Cup",
        tournament: { name: "Spring Cup", tournamentSlug: "spring", leagueSlug: "kanto" },
      });
    });

    it("leaves private tournaments' lists out of the public browse unless the viewer can see them", async () => {
      const open = new Types.ObjectId();
      const hidden = new Types.ObjectId();
      leagueRepo.findManyByIds.mockResolvedValue([KANTO] as never);
      (tournamentModel.find as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          { _id: open, name: "Spring Cup", slug: "spring", league: LEAGUE_ID, signUpAccess: "open" },
          { _id: hidden, name: "Secret Cup", slug: "secret", league: LEAGUE_ID, signUpAccess: "open" },
        ]),
      });
      tournamentRepo.findManyByIds = jest.fn().mockResolvedValue([
        organizedBy("auth0|organizer", { id: open.toString() }),
        organizedBy("auth0|organizer", {
          id: hidden.toString(),
          visibility: "private",
          viewers: ["auth0|viewer"],
        }),
      ]);
      tierListRepo.browse = jest.fn().mockResolvedValue({ rows: [], total: 0 });

      for (const [sub, expected] of [
        [undefined, [open]],
        ["auth0|stranger", [open]],
        ["auth0|viewer", [open, hidden]],
        ["auth0|organizer", [open, hidden]],
      ] as const) {
        await service.browse({}, sub);
        expect(tierListRepo.browse).toHaveBeenLastCalledWith(
          expect.objectContaining({
            publicTournamentIds: expected.map((id) => id.toString()),
          }),
        );
      }
    });

    it("looks for no tournaments outside the public scope", async () => {
      tierListRepo.browse = jest.fn().mockResolvedValue({ rows: [], total: 0 });

      await service.browse({ scope: "mine" }, "auth0|owner");

      expect(tournamentModel.find).not.toHaveBeenCalled();
      expect(tierListRepo.browse).toHaveBeenCalledWith(
        expect.objectContaining({ publicTournamentIds: [] }),
      );
    });

    it("needs a sign-in to list league lists", async () => {
      await expect(service.browse({ scope: "leagues" }, undefined)).rejects.toMatchObject({
        code: expect.any(String),
      });
    });
  });

  describe("setOfficial", () => {
    beforeEach(() => {
      tierListRepo.setOfficial = jest.fn().mockResolvedValue(undefined);
    });

    it("marks a public list official", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "public" }));

      await expect(service.setOfficial("tierlist-1", true)).resolves.toEqual({ official: true });
      expect(tierListRepo.setOfficial).toHaveBeenCalledWith("tierlist-1", true);
    });

    it("refuses to make a private list or a tournament copy official", async () => {
      tierListRepo.findById.mockResolvedValueOnce(buildTierList({ visibility: "private" }));
      await expect(service.setOfficial("tierlist-1", true)).rejects.toBeDefined();

      tierListRepo.findById.mockResolvedValueOnce(
        buildTierList({ visibility: "public", tournamentId: "tournament-1" }),
      );
      await expect(service.setOfficial("tierlist-1", true)).rejects.toBeDefined();
      expect(tierListRepo.setOfficial).not.toHaveBeenCalled();
    });

    it("always lets staff take the tag off", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "private" }));

      await service.setOfficial("tierlist-1", false);

      expect(tierListRepo.setOfficial).toHaveBeenCalledWith("tierlist-1", false);
    });
  });

  describe("remove", () => {
    it("refuses to delete a tournament's copy", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ tournamentId: "tournament-1" }));
      tournamentRepo.findById.mockResolvedValue(organizedBy("auth0|owner"));

      await expect(service.remove("tierlist-1", "auth0|owner")).rejects.toMatchObject({
        code: "LR-TIER-008",
      });
    });

    it("lets any of the league's organizers delete its list", async () => {
      const id = new Types.ObjectId().toString();
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          id,
          createdBy: "auth0|league-owner",
          owner: { kind: "league", leagueId: LEAGUE_ID },
        }),
      );

      await service.remove(id, "auth0|organizer");

      expect(tierListRepo.deleteById).toHaveBeenCalledWith(id);
    });

    it("refuses a delete by someone who can only view the list", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ createdBy: "auth0|owner", visibility: "public" }),
      );

      await expect(service.remove("tierlist-1", "auth0|stranger")).rejects.toMatchObject({
        code: "LR-TIER-004",
      });
      expect(tierListRepo.deleteById).not.toHaveBeenCalled();
    });
  });
});
