import { hashInviteToken } from "@core/invite-token";
import { UserService } from "@modules/user/user.service";
import { Types } from "mongoose";
import { LeagueOrganizerInviteRepository } from "./league-organizer-invite.repository";
import { LeagueOrganizerService } from "./league-organizer.service";
import { LeagueRepository } from "./league.repository";

const leagueId = new Types.ObjectId();

function buildLeague(overrides: Record<string, unknown> = {}) {
  return {
    _id: leagueId,
    name: "Spring League",
    slug: "springleague",
    owner: "auth0|owner",
    organizers: [{ sub: "auth0|organizer" }],
    ...overrides,
  } as any;
}

function buildInvite(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    leagueId,
    createdBy: "auth0|owner",
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  } as any;
}

describe("LeagueOrganizerService", () => {
  let leagueRepo: jest.Mocked<LeagueRepository>;
  let inviteRepo: jest.Mocked<LeagueOrganizerInviteRepository>;
  let userService: jest.Mocked<UserService>;
  let service: LeagueOrganizerService;

  beforeEach(() => {
    leagueRepo = {
      findBySlug: jest.fn().mockResolvedValue(buildLeague()),
      addOrganizer: jest.fn().mockResolvedValue(true),
      removeOrganizer: jest.fn().mockResolvedValue(undefined),
      transferOwnership: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<LeagueRepository>;
    inviteRepo = {
      create: jest.fn().mockResolvedValue(buildInvite()),
      countPendingByLeague: jest.fn().mockResolvedValue(0),
      findPendingByLeague: jest.fn().mockResolvedValue([]),
      findByTokenHash: jest.fn().mockResolvedValue(buildInvite()),
      claim: jest.fn().mockResolvedValue(buildInvite()),
      release: jest.fn().mockResolvedValue(undefined),
      deletePending: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<LeagueOrganizerInviteRepository>;
    const displayNames: Record<string, string> = {
      "auth0|owner": "Oak",
      "auth0|organizer": "Brock",
    };
    userService = {
      profileIdsFor: jest.fn().mockResolvedValue(new Map()),
      displayNamesFor: jest.fn(async (ids: string[]) =>
        new Map(ids.map((id) => [id, displayNames[id] ?? "Deleted Account"])),
      ),
    } as unknown as jest.Mocked<UserService>;
    service = new LeagueOrganizerService(leagueRepo, inviteRepo, userService);
  });

  it("lists the owner first, then the organizers, and hides pending invites from organizers", async () => {
    const result = await service.getOrganizers("springleague", "auth0|organizer");

    expect(result.canEdit).toBe(false);
    expect(result.organizers).toEqual([
      { sub: "auth0|owner", name: "Oak", isOwner: true, isYou: false },
      { sub: "auth0|organizer", name: "Brock", isOwner: false, isYou: true },
    ]);
    expect(inviteRepo.findPendingByLeague).not.toHaveBeenCalled();
  });

  it("names everyone by their current display name in one lookup", async () => {
    await service.getOrganizers("springleague", "auth0|owner");

    expect(userService.displayNamesFor).toHaveBeenCalledTimes(1);
    expect(userService.displayNamesFor).toHaveBeenCalledWith([
      "auth0|owner",
      "auth0|organizer",
    ]);
  });

  it("adds each organizer's profile id from one batched lookup", async () => {
    userService.profileIdsFor.mockResolvedValue(
      new Map([["auth0|organizer", "p-brock"]]),
    );

    const result = await service.getOrganizers("springleague", "auth0|owner");

    expect(userService.profileIdsFor).toHaveBeenCalledTimes(1);
    expect(userService.profileIdsFor).toHaveBeenCalledWith([
      "auth0|owner",
      "auth0|organizer",
    ]);
    expect(result.organizers.map((organizer) => organizer.profileId)).toEqual([
      undefined,
      "p-brock",
    ]);
  });

  it("keeps the organizer list from anyone outside the league", async () => {
    await expect(
      service.getOrganizers("springleague", "auth0|stranger"),
    ).rejects.toMatchObject({ code: "LR-005" });
  });

  it("only lets the owner create invites, storing just the token hash", async () => {
    await expect(
      service.createInvite("springleague", "auth0|organizer"),
    ).rejects.toMatchObject({ code: "LR-004" });

    const result = await service.createInvite("springleague", "auth0|owner");

    const stored = inviteRepo.create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(hashInviteToken(result.created.token));
    expect(stored).not.toHaveProperty("token");
  });

  it("caps pending invites", async () => {
    inviteRepo.countPendingByLeague.mockResolvedValue(10);

    await expect(
      service.createInvite("springleague", "auth0|owner"),
    ).rejects.toMatchObject({ code: "LR-007" });
  });

  it("adds the person who accepts by account only", async () => {
    const result = await service.acceptInvite(
      "springleague",
      "auth0|misty",
      "token",
    );

    expect(result).toEqual({ leagueSlug: "springleague" });
    expect(leagueRepo.addOrganizer).toHaveBeenCalledWith(leagueId, {
      sub: "auth0|misty",
    });
  });

  it("refuses an invite for another league or one that expired", async () => {
    inviteRepo.findByTokenHash.mockResolvedValue(
      buildInvite({ leagueId: new Types.ObjectId() }),
    );
    await expect(
      service.acceptInvite("springleague", "auth0|misty", "token"),
    ).rejects.toMatchObject({ code: "LR-006" });

    inviteRepo.findByTokenHash.mockResolvedValue(
      buildInvite({ expiresAt: new Date(Date.now() - 1) }),
    );
    await expect(
      service.acceptInvite("springleague", "auth0|misty", "token"),
    ).rejects.toMatchObject({ code: "LR-006" });
    expect(leagueRepo.addOrganizer).not.toHaveBeenCalled();
  });

  it("refuses the owner or an existing organizer", async () => {
    await expect(
      service.acceptInvite("springleague", "auth0|owner", "token"),
    ).rejects.toMatchObject({ code: "LR-008" });
    await expect(
      service.acceptInvite("springleague", "auth0|organizer", "token"),
    ).rejects.toMatchObject({ code: "LR-008" });
    expect(inviteRepo.claim).not.toHaveBeenCalled();
  });

  it("releases the invite when the add loses a race", async () => {
    leagueRepo.addOrganizer.mockResolvedValue(false);

    await expect(
      service.acceptInvite("springleague", "auth0|misty", "token"),
    ).rejects.toMatchObject({ code: "LR-008" });
    expect(inviteRepo.release).toHaveBeenCalled();
  });

  it("lets the owner remove an organizer and an organizer leave, but not remove others", async () => {
    await service.removeOrganizer(
      "springleague",
      "auth0|owner",
      "auth0|organizer",
    );
    expect(leagueRepo.removeOrganizer).toHaveBeenCalledWith(
      leagueId,
      "auth0|organizer",
    );

    await expect(
      service.removeOrganizer(
        "springleague",
        "auth0|organizer",
        "auth0|organizer",
      ),
    ).resolves.toEqual({ left: true });

    leagueRepo.findBySlug.mockResolvedValue(
      buildLeague({
        organizers: [{ sub: "auth0|organizer" }, { sub: "auth0|other" }],
      }),
    );
    await expect(
      service.removeOrganizer("springleague", "auth0|organizer", "auth0|other"),
    ).rejects.toMatchObject({ code: "LR-004" });
  });

  it("never removes the owner", async () => {
    await expect(
      service.removeOrganizer("springleague", "auth0|owner", "auth0|owner"),
    ).rejects.toMatchObject({ code: "LR-010" });
  });

  it("hands ownership to an organizer and keeps the old owner as one", async () => {
    leagueRepo.findBySlug
      .mockResolvedValueOnce(buildLeague())
      .mockResolvedValueOnce(
        buildLeague({
          owner: "auth0|organizer",
          organizers: [{ sub: "auth0|owner" }],
        }),
      );

    const result = await service.transferOwnership(
      "springleague",
      "auth0|owner",
      "auth0|organizer",
    );

    expect(leagueRepo.transferOwnership).toHaveBeenCalledWith(
      leagueId,
      "auth0|owner",
      "auth0|organizer",
    );
    expect(result.canEdit).toBe(false);
    expect(result.organizers).toEqual([
      { sub: "auth0|organizer", name: "Brock", isOwner: true, isYou: false },
      { sub: "auth0|owner", name: "Oak", isOwner: false, isYou: true },
    ]);
  });

  it("only lets the owner transfer, and only to an organizer", async () => {
    await expect(
      service.transferOwnership(
        "springleague",
        "auth0|organizer",
        "auth0|organizer",
      ),
    ).rejects.toMatchObject({ code: "LR-004" });
    await expect(
      service.transferOwnership("springleague", "auth0|owner", "auth0|owner"),
    ).rejects.toMatchObject({ code: "LR-010" });
    await expect(
      service.transferOwnership("springleague", "auth0|owner", "auth0|misty"),
    ).rejects.toMatchObject({ code: "LR-009" });
    expect(leagueRepo.transferOwnership).not.toHaveBeenCalled();
  });

  it("refuses when the league changed under the transfer", async () => {
    leagueRepo.transferOwnership.mockResolvedValue(false);

    await expect(
      service.transferOwnership(
        "springleague",
        "auth0|owner",
        "auth0|organizer",
      ),
    ).rejects.toMatchObject({ code: "LR-012" });
  });
});
