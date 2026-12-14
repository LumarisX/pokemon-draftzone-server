import { CoachRepository } from "@modules/coach/coach.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import {
  AudienceSubject,
  TournamentAudienceService,
} from "./tournament-audience.service";

function tournament(overrides: Partial<AudienceSubject> = {}): AudienceSubject {
  return {
    id: "t-public",
    phase: "drafting",
    visibility: "public",
    viewers: [],
    owner: "owner",
    staff: [{ sub: "organizer", role: "organizer" }],
    ...overrides,
  };
}

describe("TournamentAudienceService", () => {
  let coaches: jest.Mock;
  let applications: jest.Mock;
  let teams: jest.Mock;
  let service: TournamentAudienceService;

  beforeEach(() => {
    coaches = jest.fn().mockResolvedValue([]);
    applications = jest.fn().mockResolvedValue([]);
    teams = jest.fn().mockResolvedValue([]);
    service = new TournamentAudienceService(
      { findByAuth0Id: coaches } as unknown as CoachRepository,
      { findManyByIds: teams } as unknown as TeamRepository,
      { findAllByApplicant: applications } as unknown as TournamentApplicationRepository,
    );
  });

  const all = [
    tournament(),
    tournament({ id: "t-setup", phase: "setup" }),
    tournament({ id: "t-private", visibility: "private", viewers: ["friend"] }),
  ];

  it("shows strangers only announced public tournaments", async () => {
    expect(await service.visibleIds(all, undefined)).toEqual(
      new Set(["t-public"]),
    );
    expect(await service.visibleIds(all, "stranger")).toEqual(
      new Set(["t-public"]),
    );
  });

  it("shows organizers everything", async () => {
    expect(await service.visibleIds(all, "organizer")).toEqual(
      new Set(["t-public", "t-setup", "t-private"]),
    );
  });

  it("shows a private tournament to link viewers, coaches and applicants", async () => {
    expect((await service.visibleIds(all, "friend")).has("t-private")).toBe(true);

    coaches.mockResolvedValue([{ teamId: "team-1" }]);
    teams.mockResolvedValue([{ tournamentId: "t-private" }]);
    expect(await service.canView(all[2], "coach")).toBe(true);

    coaches.mockResolvedValue([]);
    applications.mockResolvedValue([{ tournamentId: "t-private" }]);
    expect(await service.canView(all[2], "applicant")).toBe(true);
  });

  it("skips the membership lookup when nothing is private", async () => {
    await service.visibleIds([tournament()], "stranger");
    expect(coaches).not.toHaveBeenCalled();
  });

  it("filters a list in order", async () => {
    expect(
      (await service.visible(all, "stranger")).map((entry) => entry.id),
    ).toEqual(["t-public"]);
  });
});
