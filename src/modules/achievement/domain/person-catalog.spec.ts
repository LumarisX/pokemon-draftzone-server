import { personAchievements, PersonEvent } from "./person-catalog";

const day = (n: number) => new Date(Date.UTC(2026, 9, n));
const events = (count: number, tournament = "t1", from = 1): PersonEvent[] =>
  Array.from({ length: count }, (_, index) => ({
    at: day(from + index),
    tournament,
  }));

describe("personAchievements", () => {
  it("tiers Pundit by pools graded and counts the tournaments behind it", () => {
    expect(
      personAchievements({
        pundit: [...events(3, "t1"), ...events(2, "t2", 10)],
        oracle: [],
      }),
    ).toEqual([
      {
        id: "pundit",
        name: "Pundit",
        icon: "how_to_vote",
        rarity: "silver",
        count: 5,
        seasons: 2,
        earnedAt: day(11),
      },
    ]);
  });

  it("awards Oracle once a tournament is called right", () => {
    expect(personAchievements({ pundit: [], oracle: events(1) })).toEqual([
      expect.objectContaining({ id: "oracle", rarity: "gold", seasons: 1 }),
    ]);
  });

  it("returns nothing for someone who never graded", () => {
    expect(personAchievements({ pundit: [], oracle: [] })).toEqual([]);
  });
});
