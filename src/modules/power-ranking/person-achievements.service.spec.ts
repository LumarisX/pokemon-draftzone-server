import { GradeEvent } from "./power-ranking.domain";
import { StoredSnapshot } from "./power-ranking.repository";
import { PersonAchievementsService } from "./person-achievements.service";

const CUTOFF = new Date(Date.UTC(2026, 9, 10));
const COMPLETED = new Date(Date.UTC(2026, 11, 1));
const TEAMS = ["a", "b", "c", "d"];

function snapshot(): StoredSnapshot {
  return {
    kind: "preseason",
    cutoff: CUTOFF,
    takenAt: CUTOFF,
    teams: TEAMS.map((team) => ({
      team,
      pool: "p1",
      roster: [],
      ballots: 0,
      mean: null,
      median: null,
      distribution: [],
      factors: {},
      rank: null,
    })),
  };
}

function event(account: string, team: string, grade: number, day = 5): GradeEvent {
  return {
    account,
    team,
    pool: "p1",
    grade,
    own: false,
    at: new Date(Date.UTC(2026, 9, day)),
  };
}

function build(options: { completed: boolean; mine: GradeEvent[]; all: GradeEvent[] }) {
  const tournament = {
    id: "t1",
    completedAt: options.completed ? COMPLETED : null,
  };
  return new PersonAchievementsService(
    {
      findEventsByAccount: jest.fn(async () =>
        options.mine.map((entry) => ({ ...entry, tournament: "t1" })),
      ),
      findEventsUntil: jest.fn(async () => options.all),
    } as any,
    { snapshot: jest.fn(async () => snapshot()) } as any,
    { findManyByIds: jest.fn(async () => [tournament]) } as any,
    {
      findAllByTournament: jest.fn(async () =>
        TEAMS.map((team, index) => ({
          _id: team,
          outcome: { placement: index + 1 },
        })),
      ),
    } as any,
  );
}

describe("PersonAchievementsService", () => {
  const sharp = [
    event("me", "a", 13),
    event("me", "b", 9),
    event("me", "c", 5),
    event("me", "d", 1),
  ];
  const off = [
    event("them", "a", 1),
    event("them", "b", 13),
    event("them", "c", 9),
    event("them", "d", 5),
  ];

  it("gives Pundit for a pool graded before the cutoff and Oracle to the best ballot", async () => {
    const service = build({ completed: true, mine: sharp, all: [...sharp, ...off] });
    expect(await service.forAccount("me")).toEqual([
      expect.objectContaining({ id: "pundit", rarity: "bronze", earnedAt: CUTOFF }),
      expect.objectContaining({ id: "oracle", rarity: "gold", earnedAt: COMPLETED }),
    ]);
  });

  it("ignores grades given after the cutoff", async () => {
    const late = sharp.map((entry) => ({ ...entry, at: new Date(Date.UTC(2026, 9, 20)) }));
    const service = build({ completed: true, mine: late, all: [...late, ...off] });
    expect(await service.forAccount("me")).toEqual([]);
  });

  it("names no Oracle until the tournament is completed", async () => {
    const service = build({ completed: false, mine: sharp, all: [...sharp, ...off] });
    expect((await service.forAccount("me")).map((entry) => entry.id)).toEqual(["pundit"]);
  });
});
