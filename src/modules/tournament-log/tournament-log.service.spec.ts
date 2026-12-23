import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { UserService } from "@modules/user/user.service";
import { TournamentLogRepository } from "./tournament-log.repository";
import { TournamentLogService } from "./tournament-log.service";

function tournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "tournament-1",
    slug: "spring-cup",
    owner: "auth0|owner",
    staff: [{ sub: "auth0|organizer", role: "organizer" }],
    ...overrides,
  } as unknown as HostedTournament;
}

function entry(seq: number) {
  return {
    seq,
    createdAt: new Date("2026-10-01"),
    actor: "auth0|organizer",
    type: "tier-list.edited",
    summary: "Moved 1 Pokémon",
  };
}

describe("TournamentLogService", () => {
  let logRepo: jest.Mocked<TournamentLogRepository>;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let teamRepo: jest.Mocked<TeamRepository>;
  let service: TournamentLogService;

  beforeEach(() => {
    logRepo = {
      list: jest.fn().mockResolvedValue([entry(3), entry(2), entry(1)]),
      typesIn: jest.fn().mockResolvedValue(["tier-list.edited"]),
      actorsIn: jest
        .fn()
        .mockResolvedValue(["auth0|organizer", "auth0|owner"]),
    } as unknown as jest.Mocked<TournamentLogRepository>;
    const displayNames: Record<string, string> = {
      "auth0|organizer": "Erika",
      "auth0|owner": "Brock",
    };
    const userService = {
      displayNamesFor: jest.fn(async (ids: string[]) =>
        new Map(ids.map((id) => [id, displayNames[id] ?? "Deleted Account"])),
      ),
    } as unknown as UserService;
    tournamentRepo = {
      findBySlug: jest.fn().mockResolvedValue(tournament()),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    teamRepo = {
      findAllByTournament: jest.fn().mockResolvedValue([
        {
          _id: "team-1",
          status: "approved",
          coaches: [{ _id: "coach-1", auth0Id: "auth0|coach" }],
        },
        {
          _id: "team-2",
          status: "pending",
          coaches: [{ _id: "coach-2", auth0Id: "auth0|applicant" }],
        },
      ]),
    } as unknown as jest.Mocked<TeamRepository>;
    service = new TournamentLogService(
      logRepo,
      tournamentRepo,
      teamRepo,
      userService,
    );
  });

  it("opens the log to everyone at their own level", async () => {
    await expect(service.list("l", "t", "auth0|organizer", {})).resolves.toMatchObject({
      reader: "organizer",
    });
    await expect(service.list("l", "t", "auth0|coach", {})).resolves.toMatchObject({
      reader: "coach",
    });
    await expect(service.list("l", "t", "auth0|applicant", {})).resolves.toMatchObject({
      reader: "public",
    });
    await expect(service.list("l", "t", undefined, {})).resolves.toMatchObject({
      reader: "public",
    });
  });

  it("credits what the site did by itself to DraftZone", async () => {
    logRepo.list.mockResolvedValue([{ ...entry(1), actor: "system" }] as never);

    const { entries } = await service.list("l", "t", undefined, {});
    expect(entries[0].actorName).toBe("DraftZone");
  });

  it("pages newest first and never exposes who acted by account", async () => {
    const result = await service.list("l", "t", "auth0|coach", { limit: 2 });

    expect(logRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({ tournamentId: "tournament-1", limit: 3 }),
    );
    expect(result.entries.map((view) => view.seq)).toEqual([3, 2]);
    expect(result.next).toBe(2);
    expect(JSON.stringify(result)).not.toContain("auth0|organizer");
    expect(result.entries[0].actorName).toBe("Erika");
  });

  it("filters by tag through the type map and ignores tags it doesn't know", async () => {
    await service.list("l", "t", "auth0|coach", {
      tags: ["unlock", "nonsense"],
    });

    expect(logRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({ types: ["settings.unlocked"] }),
    );
  });

  it("matches any of several tags", async () => {
    await service.list("l", "t", "auth0|coach", { tags: ["tier-list", "unlock"] });

    const { types } = logRepo.list.mock.calls[0][0];
    expect(types).toEqual(
      expect.arrayContaining(["tier-list.edited", "tier-list.swapped", "settings.unlocked"]),
    );
    expect(types).not.toContain("settings.changed");
  });

  it("passes the search through", async () => {
    await service.list("l", "t", "auth0|coach", { search: "Garchomp" });

    expect(logRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({ search: "Garchomp", searchActors: [] }),
    );
  });

  it("finds entries by the actor's current display name", async () => {
    await service.list("l", "t", "auth0|coach", { search: "eri" });

    expect(logRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({ search: "eri", searchActors: ["auth0|organizer"] }),
    );
  });

  it("shows each reader only the entries their level allows", async () => {
    const typesFor = async (sub: string | undefined) => {
      logRepo.list.mockClear();
      const result = await service.list("l", "t", sub, {});
      return { types: logRepo.list.mock.calls[0][0].types!, reader: result.reader };
    };

    const stranger = await typesFor(undefined);
    expect(stranger.reader).toBe("public");
    expect(stranger.types).toContain("settings.changed");
    expect(stranger.types).not.toContain("signup.approved");
    expect(stranger.types).not.toContain("signup.denied");

    const coach = await typesFor("auth0|coach");
    expect(coach.reader).toBe("coach");
    expect(coach.types).toContain("signup.approved");
    expect(coach.types).not.toContain("signup.denied");

    const organizer = await typesFor("auth0|organizer");
    expect(organizer.reader).toBe("organizer");
    expect(organizer.types).toContain("signup.denied");
  });

  it("finds nothing when a tag holds only entries above the reader", async () => {
    await service.list("l", "t", undefined, { tags: ["sign-ups"] });

    expect(logRepo.list).toHaveBeenCalledWith(expect.objectContaining({ types: [] }));
  });

  it("hides tags whose entries the reader cannot see", async () => {
    logRepo.typesIn.mockResolvedValue(["settings.changed", "signup.denied"]);

    const result = await service.list("l", "t", "auth0|coach", {});

    expect(result.tags.map((tag) => tag.id)).toEqual(["settings"]);
  });

  it("tags each entry and lists only the tags this log has", async () => {
    logRepo.typesIn.mockResolvedValue(["settings.unlocked", "retired.type" as never]);

    const result = await service.list("l", "t", "auth0|coach", {});

    expect(result.entries[0].tags).toEqual(["tier-list"]);
    expect(result.tags).toEqual([
      { id: "settings", label: "Settings" },
      { id: "unlock", label: "Unlocks", attention: true },
    ]);
  });
});
