import { CoachRepository } from "@modules/coach/coach.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { Types } from "mongoose";
import { DiscordNameSyncService } from "./discord-name-sync.service";
import { DisplayNameSyncService } from "./display-name-sync.service";

const ACCOUNT = "65f0c0ffee0000000000abcd";

describe("DisplayNameSyncService", () => {
  const followed = { _id: new Types.ObjectId(), name: "Ash" };
  const nicknamed = { _id: new Types.ObjectId(), name: "Red" };
  const pending = { _id: new Types.ObjectId(), name: "Ash" };

  let running: jest.Mocked<DiscordNameSyncService>;
  let coachRepo: jest.Mocked<CoachRepository>;
  let applicationRepo: jest.Mocked<TournamentApplicationRepository>;
  let service: DisplayNameSyncService;

  beforeEach(() => {
    running = {
      findRunningSignUps: jest.fn().mockResolvedValue({
        coaches: [followed, nicknamed],
        applications: [pending],
      }),
    } as unknown as jest.Mocked<DiscordNameSyncService>;
    coachRepo = {
      setName: jest.fn().mockResolvedValue(1),
    } as unknown as jest.Mocked<CoachRepository>;
    applicationRepo = {
      setName: jest.fn().mockResolvedValue(1),
    } as unknown as jest.Mocked<TournamentApplicationRepository>;
    service = new DisplayNameSyncService(running, coachRepo, applicationRepo);
  });

  it("renames running sign-ups still on the old display name and leaves nicknames alone", async () => {
    await service.followDisplayName({
      accountId: ACCOUNT,
      previous: "Ash",
      next: "Ash K",
    });

    expect(running.findRunningSignUps).toHaveBeenCalledWith(ACCOUNT);
    expect(coachRepo.setName).toHaveBeenCalledWith([followed._id], "Ash K");
    expect(applicationRepo.setName).toHaveBeenCalledWith(
      [pending._id],
      "Ash K",
    );
  });

  it("logs and swallows a failure so the profile save is unaffected", async () => {
    running.findRunningSignUps.mockRejectedValue(new Error("db down"));

    await expect(
      service.onDisplayNameChanged({
        accountId: ACCOUNT,
        previous: "Ash",
        next: "Ash K",
      }),
    ).resolves.toBeUndefined();
  });
});
