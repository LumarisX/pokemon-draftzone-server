import {
  BallotGrade,
  CountedGrade,
  crowdFor,
  GradeEvent,
  gradeChanges,
  gradesAt,
  MIN_BALLOTS,
  normalizeFactors,
  oracleAccounts,
  preseasonCutoff,
  punditPools,
  rankCrowd,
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
          ...ballot("sharp", [5, 4, 2, 1]),
          ...ballot("twin", [4, 3, 1, 0]),
          ...ballot("close", [5, 2, 4, 1]),
        ],
        placements,
      ).sort(),
    ).toEqual(["sharp", "twin"]);
  });

  it("needs half the field graded and leaves out a coach's own team", () => {
    expect(
      oracleAccounts(4, [grade("lazy", "a", 5), grade("lazy", "b", 1)], placements),
    ).toEqual([]);
    expect(
      oracleAccounts(
        4,
        [...ballot("coach", [5, 4, 2, 1], "a"), ...ballot("fan", [4, 5, 2, 1])],
        placements,
      ),
    ).toEqual(["coach"]);
  });

  it("names nobody when every ballot got it backwards", () => {
    expect(oracleAccounts(4, ballot("wrong", [1, 2, 4, 5]), placements)).toEqual([]);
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
      ...counted("t1", [2, 4]),
      { account: "coach", team: "t1", grade: 5, own: true },
    ]);
    expect(row.ballots).toBe(2);
    expect(row.mean).toBe(3);
    expect(row.median).toBe(3);
    expect(row.distribution).toEqual([0, 0, 1, 0, 1, 0]);
  });

  it("ranks every graded team by median then mean", () => {
    const rows = crowdFor(
      ["low", "high", "thin", "tie", "none"],
      [
        ...counted("low", [2, 2, 2, 2, 2]),
        ...counted("high", [4, 4, 4, 3, 5]),
        ...counted("thin", [5]),
        ...counted("tie", [4, 4, 4, 3, 4]),
      ],
    );
    const rank = (team: string) => rows.find((row) => row.team === team)!.rank;
    expect(rank("thin")).toBe(1);
    expect(rank("high")).toBe(2);
    expect(rank("tie")).toBe(3);
    expect(rank("low")).toBe(4);
    expect(rank("none")).toBeNull();
  });

  it("reranks only teams with enough ballots when asked", () => {
    const rows = crowdFor(
      ["thin", "a", "b"],
      [
        ...counted("thin", [5]),
        ...counted("a", [4, 4, 4, 4, 4].slice(0, MIN_BALLOTS)),
        ...counted("b", [3, 3, 3, 3, 3].slice(0, MIN_BALLOTS)),
      ],
    );
    const ranks = rankCrowd(rows, MIN_BALLOTS).map((row) => row.rank);
    expect(ranks).toEqual([null, 1, 2]);
  });

  it("shares a rank when median and mean match", () => {
    const rows = crowdFor(
      ["a", "b"],
      [...counted("a", [3, 3, 3, 3, 3]), ...counted("b", [3, 3, 3, 3, 3])],
    );
    expect(rows.map((row) => row.rank)).toEqual([1, 1]);
  });

  it("averages each factor over the grades that rated it", () => {
    const [row] = crowdFor(
      ["t1"],
      [
        { account: "a", team: "t1", grade: 5, own: false, factors: { speed: 4 } },
        { account: "b", team: "t1", grade: 5, own: false, factors: { speed: 2, utility: 5 } },
        { account: "c", team: "t1", grade: 5, own: false },
      ],
    );
    expect(row.factors).toEqual({ speed: 3, utility: 5 });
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
        grade("moved", 2),
        grade("noted", 4, { note: "nice" }),
        grade("new", 1),
      ],
    );
    expect(changes).toEqual([
      { team: "moved", pool: "p", grade: 2, factors: undefined },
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
        event("a", "t", 1, 1),
        event("a", "t", 3, 2),
        event("a", "t", 5, 9),
        event("b", "t", 5, 1),
        event("b", "t", null, 3),
        event("c", "t", 4, 2),
      ],
      new Date(2026, 0, 5),
    );
    expect(grades).toEqual([
      { account: "a", team: "t", grade: 3, factors: undefined, own: false },
      { account: "c", team: "t", grade: 4, factors: undefined, own: false },
    ]);
  });
});

describe("preseasonCutoff", () => {
  it("closes just before the first result was submitted", () => {
    const first = new Date("2026-01-10T00:00:00Z");
    expect(preseasonCutoff(first)).toEqual(new Date(first.getTime() - 1));
  });

  it("is unknown before any result", () => {
    expect(preseasonCutoff(null)).toBeNull();
  });
});

describe("normalizeFactors", () => {
  it("keeps known factors with whole values from 1 to 5", () => {
    expect(
      normalizeFactors({ speed: 5, utility: 0, defense: 2.5, hazards: 3, coverage: 1 }),
    ).toEqual({ speed: 5, coverage: 1 });
  });

  it("drops an empty set", () => {
    expect(normalizeFactors({ speed: 9 })).toBeUndefined();
  });
});
