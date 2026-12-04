import { GradeEvent, gradesAt } from "./power-ranking.domain";
import { PersonAchievementsService } from "./person-achievements.service";
import { LockedCrowd } from "./preseason.service";

const CUTOFF = new Date(Date.UTC(2026, 9, 10));
const COMPLETED = new Date(Date.UTC(2026, 11, 1));
const TEAMS = ["a", "b", "c", "d"];

function locked(all: GradeEvent[]): LockedCrowd {
  return {
    cutoff: CUTOFF,
    grades: gradesAt(all, CUTOFF),
    teams: TEAMS.map((team) => ({
      team,
      pool: "p1",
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
    } as any,
    {
      field: jest.fn(async () => ({})),
      locked: jest.fn(async () => locked(options.all)),
    } as any,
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
    event("me", "a", 5),
    event("me", "b", 4),
    event("me", "c", 2),
    event("me", "d", 1),
  ];
  const off = [
    event("them", "a", 1),
    event("them", "b", 5),
    event("them", "c", 4),
    event("them", "d", 2),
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
