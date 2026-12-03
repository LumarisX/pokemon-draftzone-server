import { CountedGrade, crowdFor } from "./power-ranking.domain";
import {
  correlations,
  MetricsTeam,
  normalizedCrowd,
  placementShare,
  pokemonRows,
  raterScales,
  TeamResult,
  teamRow,
  TEAM_COLUMNS,
  toCsv,
  winRate,
} from "./ranking-metrics";

function grade(account: string, team: string, value: number, own = false): CountedGrade {
  return { account, team, grade: value, own };
}

function result(overrides: Partial<TeamResult> = {}): TeamResult {
  return { wins: 0, losses: 0, draws: 0, place: null, of: null, champion: false, ...overrides };
}

function team(
  id: string,
  crowdMean: number,
  outcome: TeamResult,
  roster: string[] = [],
  ballots = 5,
): MetricsTeam {
  return {
    tournament: "league/season",
    cutoff: "preseason",
    cutoffAt: new Date("2026-01-01T00:00:00Z"),
    pool: "Pool A",
    teamId: id,
    team: `Team ${id}`,
    coachId: null,
    coach: null,
    roster: roster.map((pokemon, index) => ({
      id: pokemon,
      name: pokemon,
      scores: { power: index, bulk: index, speed: index, overall: index },
    })),
    crowd: {
      team: id,
      ballots,
      mean: crowdMean,
      median: crowdMean,
      distribution: [],
      factors: {},
      rank: null,
    },
    normalized: { mean: null, raters: 0 },
    result: outcome,
    completed: outcome.place !== null,
  };
}

describe("raterScales", () => {
  it("measures each rater against their own grades once they have enough", () => {
    const grades = [
      grade("harsh", "t1", 2),
      grade("harsh", "t2", 4),
      grade("kind", "t1", 10),
      grade("kind", "t2", 12),
      grade("few", "t1", 8),
    ];
    const scales = raterScales(grades, 2);
    expect(scales.get("harsh")).toEqual({ mean: 3, sd: 1 });
    expect(scales.get("kind")).toEqual({ mean: 11, sd: 1 });
    expect(scales.has("few")).toBe(false);
  });

  it("skips own-team grades and raters who give everything the same grade", () => {
    const grades = [
      grade("flat", "t1", 6),
      grade("flat", "t2", 6),
      grade("homer", "t1", 13, true),
      grade("homer", "t2", 1),
    ];
    const scales = raterScales(grades, 2);
    expect(scales.has("flat")).toBe(false);
    expect(scales.has("homer")).toBe(false);
  });
});

describe("normalizedCrowd", () => {
  it("puts a harsh and a kind rater on the same scale", () => {
    const grades = [
      grade("harsh", "t1", 4),
      grade("harsh", "t2", 2),
      grade("kind", "t1", 12),
      grade("kind", "t2", 10),
    ];
    const normalized = normalizedCrowd(["t1", "t2", "t3"], grades, raterScales(grades, 2));
    expect(normalized.get("t1")).toEqual({ mean: 1, raters: 2 });
    expect(normalized.get("t2")).toEqual({ mean: -1, raters: 2 });
    expect(normalized.get("t3")).toEqual({ mean: null, raters: 0 });
  });
});

describe("results", () => {
  it("counts a draw as half a win", () => {
    expect(winRate(result({ wins: 3, losses: 1, draws: 2 }))).toBe(4 / 6);
    expect(winRate(result())).toBeNull();
  });

  it("scores the champion 1 and last place 0", () => {
    expect(placementShare(result({ place: 1, of: 8 }))).toBe(1);
    expect(placementShare(result({ place: 8, of: 8 }))).toBe(0);
    expect(placementShare(result({ place: 1, of: 1 }))).toBeNull();
  });
});

describe("pokemonRows", () => {
  it("averages the crowd and results of every team that drafted a Pokémon", () => {
    const rows = pokemonRows([
      team("t1", 10, result({ wins: 4 }), ["garchomp", "rotom"]),
      team("t2", 6, result({ losses: 4 }), ["garchomp"]),
    ]);
    const garchomp = rows.find((row) => row.id === "garchomp")!;
    expect(garchomp).toMatchObject({ teams: 2, crowdMean: 8, winRate: 0.5, placement: null });
    expect(rows.map((row) => row.id)).toEqual(["garchomp", "rotom"]);
  });
});

describe("correlations", () => {
  it("compares crowd and results only for teams with enough grades", () => {
    const teams = [
      team("t1", 12, result({ wins: 5, place: 1, of: 4 })),
      team("t2", 9, result({ wins: 3, losses: 2, place: 2, of: 4 })),
      team("t3", 6, result({ wins: 1, losses: 4, place: 3, of: 4 })),
      team("t4", 3, result({ losses: 5, place: 4, of: 4 })),
      team("t5", 13, result({ losses: 5, place: 4, of: 4 }), [], 2),
    ];
    const byLabel = new Map(correlations(teams).map((entry) => [entry.label, entry]));
    expect(byLabel.get("crowd mean vs win rate")).toMatchObject({ rho: 1, teams: 4 });
    expect(byLabel.get("crowd mean vs final placement")).toMatchObject({ rho: 1, teams: 4 });
    expect(byLabel.get("normalized crowd vs win rate")).toMatchObject({ rho: null, teams: 0 });
  });
});

describe("toCsv", () => {
  it("writes one header and quotes text that needs it", () => {
    const row = teamRow({
      ...team("t1", 8.5, result({ wins: 1 }), ["garchomp"]),
      team: 'The "Best", Team',
      crowd: crowdFor(["t1"], [grade("a", "t1", 8), grade("b", "t1", 9)])[0],
    });
    const [header, line] = toCsv(TEAM_COLUMNS, [row]).trim().split("\n");
    expect(header.split(",")).toHaveLength(TEAM_COLUMNS.length);
    expect(line).toContain('"The ""Best"", Team"');
    expect(line).toContain(",8.5000,");
  });
});
