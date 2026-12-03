import {
  BallotGrade,
  CountedGrade,
  CUTOFF_FALLBACK_MS,
  crowdFor,
  GradeEvent,
  gradeChanges,
  gradesAt,
  MIN_BALLOTS,
  normalizeFactors,
  oracleAccounts,
  preseasonCutoff,
  punditPools,
  spearman,
} from "./power-ranking.domain";

const grade = (account: string, team: string, value: number, own = false): CountedGrade => ({
  account,
  team,
  grade: value,
  own,
});

describe("punditPools", () => {
  const field = [
    { team: "a", pool: "p1" },
    { team: "b", pool: "p1" },
    { team: "c", pool: "p1" },
    { team: "d", pool: "p1" },
    { team: "e", pool: "p2" },
    { team: "f", pool: "p2" },
    { team: "g", pool: "p2" },
  ];

  it("counts each pool where at least half the teams were graded", () => {
    expect(punditPools(field, [grade("x", "a", 5), grade("x", "b", 5)])).toBe(1);
    expect(
      punditPools(field, [grade("x", "a", 5), grade("x", "b", 5), grade("x", "e", 3)]),
    ).toBe(1);
    expect(
      punditPools(field, [
        grade("x", "a", 5),
        grade("x", "b", 5),
        grade("x", "e", 3),
        grade("x", "f", 3),
      ]),
    ).toBe(2);
  });

  it("counts nothing with no grades", () => {
    expect(punditPools(field, [])).toBe(0);
  });
});

describe("spearman", () => {
  it("is 1 for the same order and -1 for the reverse", () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [40, 30, 20, 10])).toBeCloseTo(-1);
  });

  it("averages tied ranks", () => {
    expect(spearman([1, 1, 2, 3], [1, 2, 3, 4])).toBeCloseTo(0.9487, 3);
  });

  it("has no answer for fewer than three pairs or no spread", () => {
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([5, 5, 5], [1, 2, 3])).toBeNull();
  });
});

describe("oracleAccounts", () => {
  const placements = new Map([
    ["a", 1],
    ["b", 2],
    ["c", 3],
    ["d", 4],
  ]);
  const ballot = (account: string, values: number[], own: string | null = null) =>
    ["a", "b", "c", "d"].map((team, index) =>
      grade(account, team, values[index], team === own),
    );

  it("picks the ballot that best matches the final order, sharing ties", () => {
    expect(
      oracleAccounts(
        4,
        [
          ...ballot("sharp", [13, 10, 6, 1]),
          ...ballot("twin", [12, 9, 5, 0]),
          ...ballot("close", [13, 6, 10, 1]),
        ],
        placements,
      ).sort(),
    ).toEqual(["sharp", "twin"]);
  });

  it("needs half the field graded and leaves out a coach's own team", () => {
    expect(
      oracleAccounts(4, [grade("lazy", "a", 13), grade("lazy", "b", 1)], placements),
    ).toEqual([]);
    expect(
      oracleAccounts(
        4,
        [...ballot("coach", [13, 10, 6, 1], "a"), ...ballot("fan", [10, 13, 6, 1])],
        placements,
      ),
    ).toEqual(["coach"]);
  });

  it("names nobody when every ballot got it backwards", () => {
    expect(oracleAccounts(4, ballot("wrong", [1, 6, 10, 13]), placements)).toEqual([]);
  });
});

function counted(
  team: string,
  grades: number[],
  own = false,
): CountedGrade[] {
  return grades.map((grade, index) => ({
    account: `a${index}`,
    team,
    grade,
    own,
  }));
}

describe("crowdFor", () => {
  it("averages grades and leaves out a coach's own team", () => {
    const [row] = crowdFor(["t1"], [
      ...counted("t1", [8, 10]),
      { account: "coach", team: "t1", grade: 13, own: true },
    ]);
    expect(row.ballots).toBe(2);
    expect(row.mean).toBe(9);
    expect(row.median).toBe(9);
    expect(row.distribution[8]).toBe(1);
    expect(row.distribution[10]).toBe(1);
    expect(row.distribution[13]).toBe(0);
  });

  it("ranks only teams with enough ballots, by median then mean", () => {
    const enough = (team: string, grades: number[]) =>
      counted(team, grades.slice(0, MIN_BALLOTS));
    const rows = crowdFor(
      ["low", "high", "thin", "tie"],
      [
        ...enough("low", [5, 5, 5, 5, 5]),
        ...enough("high", [10, 10, 10, 9, 13]),
        ...counted("thin", [13]),
        ...enough("tie", [10, 10, 10, 9, 12]),
      ],
    );
    const rank = (team: string) => rows.find((row) => row.team === team)!.rank;
    expect(rank("high")).toBe(1);
    expect(rank("tie")).toBe(2);
    expect(rank("low")).toBe(3);
    expect(rank("thin")).toBeNull();
  });

  it("shares a rank when median and mean match", () => {
    const rows = crowdFor(
      ["a", "b"],
      [...counted("a", [7, 7, 7, 7, 7]), ...counted("b", [7, 7, 7, 7, 7])],
    );
    expect(rows.map((row) => row.rank)).toEqual([1, 1]);
  });

  it("averages each factor over the grades that rated it", () => {
    const [row] = crowdFor(
      ["t1"],
      [
        { account: "a", team: "t1", grade: 5, own: false, factors: { speed: 4 } },
        { account: "b", team: "t1", grade: 5, own: false, factors: { speed: 2, hazards: 5 } },
        { account: "c", team: "t1", grade: 5, own: false },
      ],
    );
    expect(row.factors).toEqual({ speed: 3, hazards: 5 });
  });
});

describe("gradeChanges", () => {
  const grade = (team: string, value: number, extra: Partial<BallotGrade> = {}) => ({
    team,
    pool: "p",
    grade: value,
    order: 0,
    ...extra,
  });

  it("records new, changed and removed grades but not order or notes", () => {
    const changes = gradeChanges(
      [grade("same", 5), grade("moved", 5), grade("gone", 3), grade("noted", 4)],
      [
        grade("same", 5, { order: 3 }),
        grade("moved", 9),
        grade("noted", 4, { note: "nice" }),
        grade("new", 1),
      ],
    );
    expect(changes).toEqual([
      { team: "moved", pool: "p", grade: 9, factors: undefined },
      { team: "new", pool: "p", grade: 1, factors: undefined },
      { team: "gone", pool: "p", grade: null },
    ]);
  });

  it("records a factor change", () => {
    const changes = gradeChanges(
      [grade("t", 5, { factors: { speed: 2 } })],
      [grade("t", 5, { factors: { speed: 3 } })],
    );
    expect(changes).toHaveLength(1);
  });

  it("treats an entry with factors but no grade as ungraded", () => {
    const changes = gradeChanges(
      [grade("was", 5), grade("draft", 0, { grade: null, factors: { speed: 2 } })],
      [
        grade("was", 0, { grade: null, factors: { speed: 4 } }),
        grade("draft", 0, { grade: null, factors: { speed: 3 } }),
        grade("fresh", 0, { grade: null, note: "later" }),
      ],
    );
    expect(changes).toEqual([{ team: "was", pool: "p", grade: null }]);
  });
});

describe("gradesAt", () => {
  const event = (
    account: string,
    team: string,
    grade: number | null,
    day: number,
  ): GradeEvent => ({
    account,
    team,
    pool: "p",
    grade,
    own: false,
    at: new Date(2026, 0, day),
  });

  it("keeps each person's latest grade before the cutoff", () => {
    const grades = gradesAt(
      [
        event("a", "t", 3, 1),
        event("a", "t", 7, 2),
        event("a", "t", 13, 9),
        event("b", "t", 5, 1),
        event("b", "t", null, 3),
        event("c", "t", 4, 2),
      ],
      new Date(2026, 0, 5),
    );
    expect(grades).toEqual([
      { account: "a", team: "t", grade: 7, factors: undefined, own: false },
      { account: "c", team: "t", grade: 4, factors: undefined, own: false },
    ]);
  });
});

describe("preseasonCutoff", () => {
  it("uses the first round's match deadline", () => {
    const deadline = new Date("2026-02-01T00:00:00Z");
    expect(
      preseasonCutoff([{ matchDeadline: deadline }, {}], new Date("2026-01-01")),
    ).toEqual(deadline);
  });

  it("falls back to the first result plus the grace period", () => {
    const first = new Date("2026-01-10T00:00:00Z");
    expect(preseasonCutoff([{}], first)).toEqual(
      new Date(first.getTime() + CUTOFF_FALLBACK_MS),
    );
  });

  it("is unknown before a deadline or a result", () => {
    expect(preseasonCutoff([], null)).toBeNull();
  });
});

describe("normalizeFactors", () => {
  it("keeps known factors with whole values from 1 to 5", () => {
    expect(
      normalizeFactors({ speed: 5, hazards: 0, defense: 2.5, other: 3, coverage: 1 }),
    ).toEqual({ speed: 5, coverage: 1 });
  });

  it("drops an empty set", () => {
    expect(normalizeFactors({ speed: 9 })).toBeUndefined();
  });
});
