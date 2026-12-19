import { TransactionRunner } from "@core/database/transaction-runner";
import { LeagueRepository } from "@modules/league/league.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TournamentAudienceService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-audience.service";
import { Types } from "mongoose";
import { DraftRulesLockService } from "./draft-rules-lock.service";
import { TierListAccessService } from "./tier-list-access.service";
import { TierListHistoryService } from "./tier-list-history.service";
import { TierListRevisionRepository } from "./tier-list-revision.repository";
import { Tier, TierList, TierListPokemon } from "./tier-list.domain";
import { UpdateTierListDto, UpdateTierListSettingsDto } from "./tier-list.dto";
import {
  MAX_SAVED_TIER_LISTS,
  TierListSaveRepository,
} from "./tier-list-save.repository";
import { TierListMapper } from "./tier-list.mapper";
import { TierListRepository } from "./tier-list.repository";
import { TierListService } from "./tier-list.service";
import { toState } from "./tier-list.state";
import { tierId } from "./tier-list.test-ids";

function buildTierList(overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {}) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    description: "desc",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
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
  let saves: jest.Mocked<TierListSaveRepository>;
  let service: TierListService;
  let coachRepo: { findByAuth0Id: jest.Mock };
  let applicationRepo: { findAllByApplicant: jest.Mock };
  let audienceTeamRepo: { findManyByIds: jest.Mock };

  beforeEach(() => {
    coachRepo = { findByAuth0Id: jest.fn().mockResolvedValue([]) };
    applicationRepo = { findAllByApplicant: jest.fn().mockResolvedValue([]) };
    audienceTeamRepo = { findManyByIds: jest.fn().mockResolvedValue([]) };
    tierListRepo = {
      findById: jest.fn(),
      findForTournament: jest.fn(),
      deleteById: jest.fn().mockResolvedValue(undefined),
      hide: jest.fn().mockResolvedValue(undefined),
      updateSettings: jest.fn(),
      saveContent: jest.fn().mockImplementation(async (_list, expected: number) => expected + 1),
    } as unknown as jest.Mocked<TierListRepository>;
    tierListRepo.updateSettings.mockImplementation(async () => buildTierList());
    tournamentRepo = {
      findById: jest.fn(),
      findBySlugCached: jest.fn(),
      updateSettings: jest.fn().mockResolvedValue(undefined),
      findUsingTierLists: jest.fn().mockResolvedValue([]),
      isTierListUsed: jest.fn().mockResolvedValue(false),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    revisionRepo = {
      create: jest.fn().mockResolvedValue(undefined),
      find: jest.fn(),
      deleteForTierList: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TierListRevisionRepository>;
    logWriter = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TournamentLogWriter>;
    leagueRepo = {
      findById: jest.fn().mockResolvedValue(KANTO),
      findBySlug: jest.fn().mockResolvedValue(KANTO),
      findManagedBy: jest.fn().mockResolvedValue([]),
      findManyByIds: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<LeagueRepository>;
    saves = {
      savedBy: jest.fn().mockResolvedValue(new Set()),
      save: jest.fn().mockResolvedValue(undefined),
      unsave: jest.fn().mockResolvedValue(undefined),
      deleteForTierList: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TierListSaveRepository>;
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
      { run: (work: () => Promise<unknown>) => work() } as TransactionRunner,
      new DraftRulesLockService(draftModel, logWriter),
      tournamentRepo,
      saves,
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

  describe("the version a tournament uses", () => {
    const pinned = (overrides: Record<string, unknown> = {}) =>
      organizedBy("auth0|organizer", {
        hasTierList: true,
        tierListVersion: 3,
        ...overrides,
      });

    it("shows a private list inside the tournament that uses it", async () => {
      tournamentRepo.findBySlugCached.mockResolvedValue(pinned());
      tierListRepo.findForTournament.mockResolvedValue(
        buildTierList({ visibility: "private", version: 3 }),
      );

      const view = await service.getForTournament("league", "spring-cup", undefined);

      expect(view.meta).toMatchObject({ access: "none", version: 3 });
      expect(view.meta.tournament).toMatchObject({
        latestVersion: null,
        behind: false,
        shared: null,
      });
    });

    it("stays hidden with a private tournament", async () => {
      tournamentRepo.findBySlugCached.mockResolvedValue(
        pinned({ visibility: "private" }),
      );
      tierListRepo.findForTournament.mockResolvedValue(buildTierList());

      await expect(
        service.getForTournament("league", "spring-cup", "auth0|stranger"),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
    });

    it("opens for editing at the tournament's version and says what is in the way", async () => {
      const list = buildTierList({ version: 5, editableBy: LEAGUE_ID });
      list.version = 3;
      tournamentRepo.findBySlugCached.mockResolvedValue(pinned());
      tierListRepo.findForTournament.mockResolvedValue(list);

      const view = await service.getForTournament(
        "league",
        "spring-cup",
        "auth0|organizer",
        true,
      );

      expect(view.untiered).toBeDefined();
      expect(view.meta.tournament).toMatchObject({
        completed: false,
        latestVersion: 5,
        behind: true,
        shared: "public",
      });
    });

    it("won't open for editing without access to the list itself", async () => {
      tournamentRepo.findBySlugCached.mockResolvedValue(pinned());
      tierListRepo.findForTournament.mockResolvedValue(buildTierList({ version: 3 }));

      await expect(
        service.getForTournament("league", "spring-cup", "auth0|organizer", true),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
    });

    it("stays put when a list is edited outside any tournament", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 3 }));
      await service.updateTierList("tierlist-1", "auth0|owner", {
        tiers: [{ name: "S", cost: 30, pokemon: [] }],
        version: 3,
      } as unknown as UpdateTierListDto);
      expect(tournamentRepo.updateSettings).not.toHaveBeenCalled();
    });
  });

  describe("visibility", () => {
    it("hides a private list from strangers as if it didn't exist", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "private" }));

      await expect(
        service.getTierList("tierlist-1", "auth0|stranger", false),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
    });

    describe("a private tournament's list", () => {
      const tournament = (visibility: string) =>
        organizedBy("auth0|organizer", {
          hasTierList: true,
          visibility,
          viewers: ["auth0|viewer"],
        });

      beforeEach(() => {
        tierListRepo.findForTournament.mockResolvedValue(
          buildTierList({ visibility: "private" }),
        );
        tournamentRepo.findBySlugCached.mockResolvedValue(tournament("private"));
      });

      it("is hidden from a stranger and a signed-out viewer on every read route", async () => {
        for (const sub of ["auth0|stranger", undefined]) {
          const reads = [
            service.getForTournament("league", "spring-cup", sub),
            service.settingsForTournament("league", "spring-cup", sub),
            service.legalityForTournament("league", "spring-cup", sub),
            service.exportForTournament("league", "spring-cup", sub),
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
            service.getForTournament("league", "spring-cup", sub),
          ).resolves.toBeDefined();
      });

      it("is open to everyone once the tournament is public", async () => {
        tournamentRepo.findBySlugCached.mockResolvedValue(tournament("public"));

        await expect(
          service.getForTournament("league", "spring-cup", undefined),
        ).resolves.toBeDefined();
      });
    });

    it("lets the chosen league's organizers edit a list, and hides it from everyone else", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ visibility: "private", editableBy: LEAGUE_ID }),
      );

      const organizer = await service.getTierList("tierlist-1", "auth0|organizer", true);
      const leagueOwner = await service.getTierList("tierlist-1", "auth0|league-owner", true);
      const owner = await service.getTierList("tierlist-1", "auth0|owner", true);

      expect(organizer.meta.access).toBe("edit");
      expect(leagueOwner.meta.access).toBe("edit");
      expect(owner.meta.access).toBe("manage");
      expect(leagueRepo.findById).toHaveBeenCalledWith(LEAGUE_ID);
      for (const { meta } of [organizer, owner]) {
        expect(meta.editableBy).toEqual({ slug: "kanto", name: "Kanto League" });
        expect(meta.authorName).toBe("auth0|owner");
      }
      await expect(
        service.getTierList("tierlist-1", "auth0|stranger", false),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
    });

    it("doesn't tell other viewers which league can edit a public list", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ editableBy: LEAGUE_ID }));

      for (const sub of ["auth0|stranger", undefined]) {
        const { meta } = await service.getTierList("tierlist-1", sub, false);
        expect(meta.access).toBe("view");
        expect(meta.editableBy).toBeNull();
      }
    });

    it("names only the tournaments the viewer may see", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList());
      tournamentRepo.findUsingTierLists.mockResolvedValue([
        organizedBy("auth0|organizer"),
        organizedBy("auth0|organizer", {
          id: "tournament-2",
          name: "Secret Cup",
          slug: "secret",
          visibility: "private",
        }),
      ]);
      const names = async (sub: string | undefined) =>
        (await service.getTierList("tierlist-1", sub, false)).meta.usedBy.map(
          (tournament) => tournament.name,
        );

      expect(await names(undefined)).toEqual(["Spring Cup"]);
      expect(await names("auth0|owner")).toEqual(["Spring Cup"]);
      expect(await names("auth0|organizer")).toEqual(["Spring Cup", "Secret Cup"]);
    });

    it("hides a private list from organizers once their league is gone", async () => {
      leagueRepo.findById.mockRejectedValue(new Error("not found"));
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ visibility: "private", editableBy: LEAGUE_ID }),
      );

      await expect(
        service.getTierList("tierlist-1", "auth0|organizer", false),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });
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

    it("saves a changed ruleset as a new version", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 4 }));

      await service.updateSettings("tierlist-1", "auth0|owner", {
        ruleset: "Paldea Dex",
      } as UpdateTierListSettingsDto);

      expect(tierListRepo.saveContent).toHaveBeenCalledWith(
        expect.objectContaining({
          ruleset: expect.objectContaining({ name: "Paldea Dex" }),
        }),
        4,
      );
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 5,
          summary: "Changed the ruleset to Paldea Dex",
          state: expect.objectContaining({
            format: "Singles",
            ruleset: "Paldea Dex",
          }),
        }),
      );
    });

    it("leaves the version alone when only the name changes", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 4 }));

      await service.updateSettings("tierlist-1", "auth0|owner", {
        name: "New Name",
        ruleset: "Gen9 NatDex",
      } as UpdateTierListSettingsDto);

      expect(tierListRepo.saveContent).not.toHaveBeenCalled();
      expect(revisionRepo.create).not.toHaveBeenCalled();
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

    it("lets organizers with editing on change the rules but not the sharing", async () => {
      tierListRepo.findById.mockImplementation(async () =>
        buildTierList({ visibility: "private", editableBy: LEAGUE_ID, version: 4 }),
      );

      await service.updateSettings("tierlist-1", "auth0|organizer", {
        ruleset: "Paldea Dex",
      } as UpdateTierListSettingsDto);
      expect(tierListRepo.saveContent).toHaveBeenCalled();

      tierListRepo.updateSettings.mockClear();
      for (const dto of [
        { visibility: "public" },
        { tags: ["ou"] },
        { editableBy: null },
      ] as UpdateTierListSettingsDto[])
        await expect(
          service.updateSettings("tierlist-1", "auth0|organizer", dto),
        ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("lets the owner turn organizer editing on for a league they run, and off again", async () => {
      tierListRepo.findById.mockImplementation(async () =>
        buildTierList({ createdBy: "auth0|organizer" }),
      );

      await service.updateSettings("tierlist-1", "auth0|organizer", {
        editableBy: "kanto",
      } as UpdateTierListSettingsDto);
      expect(tierListRepo.updateSettings).toHaveBeenLastCalledWith("tierlist-1", {
        editableBy: LEAGUE_ID,
      });

      await service.updateSettings("tierlist-1", "auth0|organizer", {
        editableBy: null,
      } as UpdateTierListSettingsDto);
      expect(tierListRepo.updateSettings).toHaveBeenLastCalledWith("tierlist-1", {
        editableBy: null,
      });
    });

    it("refuses organizer editing for a league the owner doesn't run", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList());

      await expect(
        service.updateSettings("tierlist-1", "auth0|owner", {
          editableBy: "kanto",
        } as UpdateTierListSettingsDto),
      ).rejects.toMatchObject({ code: "LR-TIER-004" });
      expect(tierListRepo.updateSettings).not.toHaveBeenCalled();
    });

    it("credits a personal list to its owner's current display name", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "public" }));

      const view = await service.getTierList("tierlist-1", undefined, false);

      expect(view.meta.authorName).toBe("auth0|owner");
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

    it("keeps the first snapshot a legacy list already has", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ version: 0 }));
      revisionRepo.find.mockResolvedValue({ version: 0 } as never);

      await service.updateTierList("tierlist-1", "auth0|owner", {
        tiers: [{ name: "S", cost: 30, pokemon: [] }],
        version: 0,
      } as unknown as UpdateTierListDto);

      expect(revisionRepo.create).toHaveBeenCalledTimes(1);
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ version: 1 }),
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
    });

    it("creates a list its maker owns and their league's organizers can edit", async () => {
      await service.create(
        {
          name: "House List",
          format: "Singles",
          ruleset: "Gen9 NatDex",
          editableBy: "kanto",
        },
        "auth0|organizer",
      );

      expect(tierListRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: "auth0|organizer",
          editableBy: LEAGUE_ID,
          createdBy: "auth0|organizer",
        }),
      );
      expect(revisionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ actor: "auth0|organizer" }),
      );
    });

    it("refuses to open a new list to a league the caller doesn't run", async () => {
      await expect(
        service.create(
          { name: "House List", format: "Singles", ruleset: "Gen9 NatDex", editableBy: "kanto" },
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
        expect.objectContaining({ owner: "auth0|owner", editableBy: undefined }),
      );
    });

    it("makes a copy the copier owns, without the source's organizers", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({
          id: new Types.ObjectId().toString(),
          createdBy: "auth0|someone",
          editableBy: LEAGUE_ID,
        }),
      );

      await service.fork("tierlist-1", {}, "auth0|copier");

      expect(tierListRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ owner: "auth0|copier", editableBy: undefined }),
      );
    });

    it("names the owner and the league of a list organizers can edit", async () => {
      leagueRepo.findManagedBy.mockResolvedValue([KANTO] as never);
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          { slug: "house", owner: "auth0|brock", editableBy: LEAGUE_ID, access: "edit" },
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
        authorName: "auth0|brock",
        editableBy: { slug: "kanto", name: "Kanto League" },
      });
      expect(leagueRepo.findManyByIds).not.toHaveBeenCalled();
    });

    it("never returns the owner's account or a league the viewer doesn't run", async () => {
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          { slug: "house", owner: "auth0|brock", editableBy: LEAGUE_ID, access: "view" },
          { slug: "orphan", owner: "", access: "view" },
        ],
        total: 2,
      });

      const { tierLists } = await service.browse({}, undefined);

      expect(tierLists).toEqual([
        {
          slug: "house",
          authorName: "auth0|brock",
          editableBy: null,
          access: "view",
          saved: false,
        },
        {
          slug: "orphan",
          authorName: undefined,
          editableBy: null,
          access: "view",
          saved: false,
        },
      ]);
      expect(leagueRepo.findManyByIds).not.toHaveBeenCalled();
    });

    it("filters to official lists and can list them first", async () => {
      tierListRepo.browse = jest.fn().mockResolvedValue({ rows: [], total: 0 });

      await service.browse({ official: "true", officialFirst: "true" }, undefined);

      expect(tierListRepo.browse).toHaveBeenCalledWith(
        expect.objectContaining({ official: true, officialFirst: true }),
      );
    });

    it("needs a sign-in to list league or saved lists", async () => {
      for (const scope of ["leagues", "saved"] as const)
        await expect(service.browse({ scope }, undefined)).rejects.toMatchObject({
          code: expect.any(String),
        });
    });

    it("says which tournaments use your lists, and only those you may see", async () => {
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          { id: "tierlist-1", slug: "house", owner: "auth0|owner", access: "manage" },
          { id: "tierlist-2", slug: "spare", owner: "auth0|owner", access: "manage" },
        ],
        total: 2,
      });
      tournamentRepo.findUsingTierLists.mockResolvedValue([
        organizedBy("auth0|organizer"),
        organizedBy("auth0|organizer", {
          id: "tournament-2",
          name: "Secret Cup",
          visibility: "private",
        }),
      ]);

      const { tierLists } = await service.browse({ scope: "mine" }, "auth0|owner");

      expect(tierLists.map((list) => list.usedBy)).toEqual([
        [{ name: "Spring Cup", leagueSlug: "league", tournamentSlug: "spring-cup" }],
        [],
      ]);
    });

    it("marks the public lists the viewer saved", async () => {
      saves.savedBy.mockResolvedValue(new Set(["tierlist-1"]));
      tierListRepo.browse = jest.fn().mockResolvedValue({
        rows: [
          { id: "tierlist-1", owner: "auth0|owner", access: "view" },
          { id: "tierlist-2", owner: "auth0|owner", access: "view" },
        ],
        total: 2,
      });

      const { tierLists } = await service.browse({}, "auth0|stranger");

      expect(tierLists.map((list) => list.saved)).toEqual([true, false]);
      expect(tierLists[0]).not.toHaveProperty("usedBy");
    });
  });

  describe("saving someone else's list", () => {
    it("saves a list the viewer can open, once", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "unlisted" }));

      await expect(
        service.saveForLater("tierlist-1", "auth0|stranger"),
      ).resolves.toEqual({ saved: true });
      expect(saves.save).toHaveBeenCalledWith("auth0|stranger", "tierlist-1");

      saves.savedBy.mockResolvedValue(new Set(["tierlist-1"]));
      await service.saveForLater("tierlist-1", "auth0|stranger");
      expect(saves.save).toHaveBeenCalledTimes(1);
      const view = await service.getTierList("tierlist-1", "auth0|stranger", false);
      expect(view.meta.saved).toBe(true);
    });

    it("refuses a private list, your own list, and more than the limit", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "private" }));
      await expect(
        service.saveForLater("tierlist-1", "auth0|stranger"),
      ).rejects.toMatchObject({ code: "LR-TIER-001" });

      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "public" }));
      await expect(
        service.saveForLater("tierlist-1", "auth0|owner"),
      ).rejects.toMatchObject({ code: "LR-TIER-002" });

      saves.savedBy.mockResolvedValue(
        new Set(Array.from({ length: MAX_SAVED_TIER_LISTS }, (_, i) => `list-${i}`)),
      );
      await expect(
        service.saveForLater("tierlist-1", "auth0|stranger"),
      ).rejects.toMatchObject({ code: "LR-TIER-002" });
      expect(saves.save).not.toHaveBeenCalled();
    });

    it("lets go of a list that has since gone private", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList({ visibility: "private" }));

      await expect(
        service.unsave("tierlist-1", "auth0|stranger"),
      ).resolves.toEqual({ saved: false });
      expect(saves.unsave).toHaveBeenCalledWith("auth0|stranger", "tierlist-1");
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

    it("refuses to make a private list official", async () => {
      tierListRepo.findById.mockResolvedValueOnce(buildTierList({ visibility: "private" }));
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
    it("lets only the owner delete a list organizers can edit", async () => {
      const id = new Types.ObjectId().toString();
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ id, editableBy: LEAGUE_ID }),
      );

      await expect(service.remove(id, "auth0|organizer")).rejects.toMatchObject({
        code: "LR-TIER-004",
      });
      expect(tierListRepo.deleteById).not.toHaveBeenCalled();

      await service.remove(id, "auth0|owner");
      expect(tierListRepo.deleteById).toHaveBeenCalledWith(id);
      expect(saves.deleteForTierList).toHaveBeenCalledWith(id);
    });

    it("hides a list a tournament uses and says nothing about the tournament", async () => {
      tierListRepo.findById.mockResolvedValue(buildTierList());
      tournamentRepo.isTierListUsed.mockResolvedValue(true);

      await expect(service.remove("tierlist-1", "auth0|owner")).resolves.toEqual({
        message: "Tier list deleted.",
      });
      expect(tierListRepo.hide).toHaveBeenCalledWith("tierlist-1");
      expect(saves.deleteForTierList).toHaveBeenCalledWith("tierlist-1");
      expect(tierListRepo.deleteById).not.toHaveBeenCalled();
      expect(revisionRepo.deleteForTierList).not.toHaveBeenCalled();
    });

    it("hides a deleted list from everyone, its owner included", async () => {
      tierListRepo.findById.mockResolvedValue(
        buildTierList({ deletedAt: new Date(), editableBy: LEAGUE_ID }),
      );

      for (const sub of ["auth0|owner", "auth0|organizer", undefined])
        await expect(
          service.getTierList("tierlist-1", sub, false),
        ).rejects.toMatchObject({ code: "LR-TIER-001" });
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
