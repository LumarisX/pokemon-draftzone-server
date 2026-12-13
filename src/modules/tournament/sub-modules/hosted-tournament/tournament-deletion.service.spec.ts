import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueRepository } from "@modules/league/league.repository";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { Types } from "mongoose";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { TournamentDeletionRepository } from "./tournament-deletion.repository";
import {
  TournamentDeletionService,
  tournamentDeletable,
} from "./tournament-deletion.service";

const OWNER = "auth0|owner";
const ORGANIZER = "auth0|organizer";

type Tournament = {
  id: string;
  name: string;
  phase: TournamentPhase;
  owner: string;
};

function tournament(overrides: Partial<Tournament> = {}): Tournament {
  return {
    id: new Types.ObjectId().toString(),
    name: "Season 1",
    phase: "setup",
    owner: OWNER,
    ...overrides,
  };
}

function setup(
  tournaments: Tournament[],
  pools: { tournamentId: string; status: string }[] = [],
) {
  const league = { _id: new Types.ObjectId(), owner: OWNER };
  const deletion = {
    deleteTournaments: jest.fn().mockResolvedValue(undefined),
    deleteLeague: jest.fn().mockResolvedValue(undefined),
  };
  const service = new TournamentDeletionService(
    {
      findBySlug: jest.fn().mockResolvedValue(tournaments[0]),
      findAllByLeague: jest.fn().mockResolvedValue(tournaments),
    } as unknown as HostedTournamentRepository,
    {
      findBySlug: jest.fn().mockResolvedValue(league),
    } as unknown as LeagueRepository,
    {
      findAllByTournaments: jest.fn().mockResolvedValue(
        pools.map((pool) => ({
          tournamentId: new Types.ObjectId(pool.tournamentId),
          status: pool.status,
        })),
      ),
    } as unknown as DraftRepository,
    deletion as unknown as TournamentDeletionRepository,
  );
  return { service, deletion, league };
}

describe("tournamentDeletable", () => {
  it.each<[TournamentPhase, boolean]>([
    ["setup", true],
    ["signups", true],
    ["roster-locked", true],
    ["drafting", false],
    ["matches", false],
    ["completed", false],
  ])("%s → %s with no pool started", (phase, expected) => {
    expect(tournamentDeletable({ phase }, [{ status: "PRE_DRAFT" }])).toBe(
      expected,
    );
  });

  it("refuses once any pool has started drafting", () => {
    expect(
      tournamentDeletable({ phase: "roster-locked" }, [
        { status: "PRE_DRAFT" },
        { status: "IN_PROGRESS" },
      ]),
    ).toBe(false);
  });
});

describe("TournamentDeletionService.deleteTournament", () => {
  it("deletes a tournament nobody has drafted in", async () => {
    const target = tournament({ phase: "signups" });
    const { service, deletion } = setup([target], [
      { tournamentId: target.id, status: "PRE_DRAFT" },
    ]);

    await service.deleteTournament("league", "season-1", OWNER);

    expect(deletion.deleteTournaments).toHaveBeenCalledWith([target.id]);
  });

  it("refuses an organizer who isn't the owner", async () => {
    const { service, deletion } = setup([tournament()]);

    await expect(
      service.deleteTournament("league", "season-1", ORGANIZER),
    ).rejects.toMatchObject({ code: ErrorCodes.LEAGUE.NOT_OWNER.code });
    expect(deletion.deleteTournaments).not.toHaveBeenCalled();
  });

  it("refuses once a pool has started drafting", async () => {
    const target = tournament({ phase: "roster-locked" });
    const { service, deletion } = setup([target], [
      { tournamentId: target.id, status: "PAUSED" },
    ]);

    await expect(
      service.deleteTournament("league", "season-1", OWNER),
    ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.NOT_DELETABLE.code });
    expect(deletion.deleteTournaments).not.toHaveBeenCalled();
  });
});

describe("TournamentDeletionService.deleteLeague", () => {
  it("deletes the league and every tournament when none has drafted", async () => {
    const first = tournament();
    const second = tournament({ phase: "signups", name: "Season 2" });
    const { service, deletion, league } = setup([first, second]);

    await service.deleteLeague("league", OWNER);

    expect(deletion.deleteLeague).toHaveBeenCalledWith(league._id, OWNER, [
      first.id,
      second.id,
    ]);
  });

  it("names the seasons that block it", async () => {
    const played = tournament({ phase: "completed", name: "Season 1" });
    const fresh = tournament({ name: "Season 2" });
    const { service, deletion } = setup([played, fresh]);

    await expect(service.deleteLeague("league", OWNER)).rejects.toMatchObject({
      code: ErrorCodes.LEAGUE.NOT_DELETABLE.code,
      details: { tournaments: ["Season 1"] },
    });
    expect(deletion.deleteLeague).not.toHaveBeenCalled();
  });

  it("only offers deletion to the owner", async () => {
    const { service, league } = setup([tournament()]);

    await expect(
      service.leagueDeletion(league, [tournament()], ORGANIZER),
    ).resolves.toEqual({
      allowed: false,
      reason: "Only the league owner can delete it.",
    });
    await expect(
      service.leagueDeletion(league, [tournament()], OWNER),
    ).resolves.toEqual({ allowed: true, reason: null });
  });

  it("says which season is in the way", async () => {
    const { service, league } = setup([]);

    await expect(
      service.leagueDeletion(
        league,
        [tournament({ phase: "matches", name: "Season 4: Singles" })],
        OWNER,
      ),
    ).resolves.toEqual({
      allowed: false,
      reason: "Not after a season starts drafting (Season 4: Singles).",
    });
  });
});
