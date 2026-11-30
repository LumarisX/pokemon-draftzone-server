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
    ownerName: "Oak",
    organizers: [{ sub: "auth0|organizer", name: "Brock" }],
    ...overrides,
  } as any;
}

function buildInvite(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    leagueId,
    name: "Misty",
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
      setOrganizerName: jest.fn().mockResolvedValue(undefined),
      setOwnerName: jest.fn().mockResolvedValue(undefined),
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
    userService = {
      profileIdsFor: jest.fn().mockResolvedValue(new Map()),
      displayNameOf: jest.fn().mockResolvedValue("Misty Display"),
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

  it("falls back to the owner's display name when the league has no owner name", async () => {
    leagueRepo.findBySlug.mockResolvedValue(buildLeague({ ownerName: undefined }));

    const result = await service.getOrganizers("springleague", "auth0|owner");

    expect(result.organizers[0].name).toBe("Misty Display");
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
      service.createInvite("springleague", "auth0|organizer", "Misty"),
    ).rejects.toMatchObject({ code: "LR-004" });

    const result = await service.createInvite(
      "springleague",
      "auth0|owner",
      "Misty",
    );

    const stored = inviteRepo.create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(hashInviteToken(result.created.token));
    expect(stored).not.toHaveProperty("token");
  });

  it("caps pending invites", async () => {
    inviteRepo.countPendingByLeague.mockResolvedValue(10);

    await expect(
      service.createInvite("springleague", "auth0|owner", "Misty"),
    ).rejects.toMatchObject({ code: "LR-007" });
  });

  it("adds the person who accepts under the name they chose", async () => {
    const result = await service.acceptInvite(
      "springleague",
      "auth0|misty",
      "token",
      "Misty W",
    );

    expect(result).toEqual({ leagueSlug: "springleague" });
    expect(leagueRepo.addOrganizer).toHaveBeenCalledWith(leagueId, {
      sub: "auth0|misty",
      name: "Misty W",
    });
  });

  it("uses the display name of someone who accepts without a nickname", async () => {
    await service.acceptInvite("springleague", "auth0|misty", "token");

    expect(leagueRepo.addOrganizer).toHaveBeenCalledWith(leagueId, {
      sub: "auth0|misty",
      name: "Misty Display",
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
        organizers: [
          { sub: "auth0|organizer", name: "Brock" },
          { sub: "auth0|other", name: "Misty" },
        ],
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

  it("stores the owner's nickname on the league and an organizer's on their seat", async () => {
    await service.renameOrganizer(
      "springleague",
      "auth0|owner",
      "auth0|owner",
      "Professor",
    );
    expect(leagueRepo.setOwnerName).toHaveBeenCalledWith(leagueId, "Professor");

    await service.renameOrganizer(
      "springleague",
      "auth0|organizer",
      "auth0|organizer",
      "Rock",
    );
    expect(leagueRepo.setOrganizerName).toHaveBeenCalledWith(
      leagueId,
      "auth0|organizer",
      "Rock",
    );
  });

  it("lets an organizer rename only themselves", async () => {
    await expect(
      service.renameOrganizer(
        "springleague",
        "auth0|organizer",
        "auth0|owner",
        "Gary",
      ),
    ).rejects.toMatchObject({ code: "LR-004" });
  });
});
