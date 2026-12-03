import {
  CountedGrade,
  FACTORS,
  MIN_BALLOTS,
  spearman,
  TeamCrowd,
} from "./power-ranking.domain";

export const MIN_RATER_GRADES = 10;

export type RaterScale = { mean: number; sd: number };

export type StatLine = {
  power: number;
  bulk: number;
  speed: number;
  overall: number;
};

export type TeamResult = {
  wins: number;
  losses: number;
  draws: number;
  place: number | null;
  of: number | null;
  champion: boolean;
};

export type MetricsPokemon = {
  id: string;
  name: string;
  scores: StatLine | null;
};

export type MetricsTeam = {
  tournament: string;
  cutoff: string;
  cutoffAt: Date;
  pool: string;
  teamId: string;
  team: string;
  coachId: string | null;
  coach: string | null;
  roster: MetricsPokemon[];
  crowd: TeamCrowd;
  normalized: { mean: number | null; raters: number };
  result: TeamResult;
  completed: boolean;
};

export type MetricsPokemonRow = {
  cutoff: string;
  id: string;
  name: string;
  teams: number;
  crowdMean: number | null;
  normalizedMean: number | null;
  winRate: number | null;
  placement: number | null;
  overall: number | null;
};

export type Correlation = {
  tournament: string;
  cutoff: string;
  label: string;
  rho: number | null;
  teams: number;
};

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function present(values: readonly (number | null)[]): number[] {
  return values.filter((value): value is number => value !== null);
}

export function raterScales(
  grades: readonly CountedGrade[],
  minimum = MIN_RATER_GRADES,
): Map<string, RaterScale> {
  const byAccount = new Map<string, number[]>();
  for (const grade of grades) {
    if (grade.own) continue;
    byAccount.set(grade.account, [
      ...(byAccount.get(grade.account) ?? []),
      grade.grade,
    ]);
  }
  const scales = new Map<string, RaterScale>();
  for (const [account, values] of byAccount) {
    if (values.length < minimum) continue;
    const mean = average(values)!;
    const sd = Math.sqrt(average(values.map((value) => (value - mean) ** 2))!);
    if (sd > 0) scales.set(account, { mean, sd });
  }
  return scales;
}

export function normalizedCrowd(
  teamIds: readonly string[],
  grades: readonly CountedGrade[],
  scales: ReadonlyMap<string, RaterScale>,
): Map<string, { mean: number | null; raters: number }> {
  const byTeam = new Map<string, number[]>(teamIds.map((id) => [id, []]));
  for (const grade of grades) {
    const scale = scales.get(grade.account);
    if (grade.own || !scale) continue;
    byTeam.get(grade.team)?.push((grade.grade - scale.mean) / scale.sd);
  }
  return new Map(
    [...byTeam].map(([team, values]) => [
      team,
      { mean: average(values), raters: values.length },
    ]),
  );
}

export function winRate(result: TeamResult): number | null {
  const games = result.wins + result.losses + result.draws;
  return games ? (result.wins + result.draws / 2) / games : null;
}

export function placementShare(result: TeamResult): number | null {
  if (result.place === null || result.of === null || result.of < 2) return null;
  return 1 - (result.place - 1) / (result.of - 1);
}

export function meanStats(lines: readonly (StatLine | null)[]): StatLine | null {
  const scored = lines.filter((line): line is StatLine => line !== null);
  if (scored.length === 0) return null;
  return {
    power: average(scored.map((line) => line.power))!,
    bulk: average(scored.map((line) => line.bulk))!,
    speed: average(scored.map((line) => line.speed))!,
    overall: average(scored.map((line) => line.overall))!,
  };
}

export function pokemonRows(teams: readonly MetricsTeam[]): MetricsPokemonRow[] {
  const groups = new Map<
    string,
    { cutoff: string; pokemon: MetricsPokemon; teams: MetricsTeam[] }
  >();
  for (const team of teams)
    for (const pokemon of team.roster) {
      const key = `${team.cutoff}\u0000${pokemon.id}`;
      const group = groups.get(key) ?? {
        cutoff: team.cutoff,
        pokemon,
        teams: [],
      };
      group.teams.push(team);
      groups.set(key, group);
    }

  return [...groups.values()]
    .map(({ cutoff, pokemon, teams: drafted }) => ({
      cutoff,
      id: pokemon.id,
      name: pokemon.name,
      teams: drafted.length,
      crowdMean: average(present(drafted.map((team) => team.crowd.mean))),
      normalizedMean: average(
        present(drafted.map((team) => team.normalized.mean)),
      ),
      winRate: average(present(drafted.map((team) => winRate(team.result)))),
      placement: average(
        present(
          drafted.map((team) =>
            team.completed ? placementShare(team.result) : null,
          ),
        ),
      ),
      overall: average(
        present(
          drafted.map(
            (team) =>
              team.roster.find((entry) => entry.id === pokemon.id)?.scores
                ?.overall ?? null,
          ),
        ),
      ),
    }))
    .sort(
      (a, b) =>
        a.cutoff.localeCompare(b.cutoff) ||
        b.teams - a.teams ||
        a.name.localeCompare(b.name),
    );
}

type Measure = (team: MetricsTeam) => number | null;

const MEASURES: { label: string; x: Measure; y: Measure }[] = [
  {
    label: "crowd mean vs win rate",
    x: (team) => team.crowd.mean,
    y: (team) => winRate(team.result),
  },
  {
    label: "crowd mean vs final placement",
    x: (team) => team.crowd.mean,
    y: (team) => (team.completed ? placementShare(team.result) : null),
  },
  {
    label: "normalized crowd vs win rate",
    x: (team) => team.normalized.mean,
    y: (team) => winRate(team.result),
  },
  {
    label: "stat overall vs win rate",
    x: (team) => meanStats(team.roster.map((entry) => entry.scores))?.overall ?? null,
    y: (team) => winRate(team.result),
  },
  {
    label: "stat overall vs crowd mean",
    x: (team) => meanStats(team.roster.map((entry) => entry.scores))?.overall ?? null,
    y: (team) => team.crowd.mean,
  },
];

export function correlations(teams: readonly MetricsTeam[]): Correlation[] {
  const groups = new Map<string, MetricsTeam[]>();
  for (const team of teams) {
    if (team.crowd.ballots < MIN_BALLOTS) continue;
    const key = `${team.tournament}\u0000${team.cutoff}`;
    groups.set(key, [...(groups.get(key) ?? []), team]);
  }
  return [...groups.values()].flatMap((group) =>
    MEASURES.map(({ label, x, y }) => {
      const pairs = group.flatMap((team) => {
        const a = x(team);
        const b = y(team);
        return a === null || b === null ? [] : [[a, b] as const];
      });
      return {
        tournament: group[0].tournament,
        cutoff: group[0].cutoff,
        label,
        rho: spearman(
          pairs.map(([a]) => a),
          pairs.map(([, b]) => b),
        ),
        teams: pairs.length,
      };
    }),
  );
}

export const TEAM_COLUMNS = [
  "tournament",
  "cutoff",
  "cutoff_at",
  "pool",
  "team_id",
  "team",
  "coach_id",
  "coach",
  "roster",
  "ballots",
  "crowd_mean",
  "crowd_median",
  "crowd_rank",
  "normalized_mean",
  "normalized_raters",
  ...FACTORS.map((factor) => `factor_${factor}`),
  "stat_power",
  "stat_bulk",
  "stat_speed",
  "stat_overall",
  "wins",
  "losses",
  "draws",
  "win_rate",
  "place",
  "of",
  "placement",
  "champion",
  "completed",
] as const;

export function teamRow(team: MetricsTeam): (string | number | boolean | null)[] {
  const stats = meanStats(team.roster.map((entry) => entry.scores));
  return [
    team.tournament,
    team.cutoff,
    team.cutoffAt.toISOString(),
    team.pool,
    team.teamId,
    team.team,
    team.coachId,
    team.coach,
    team.roster.map((entry) => entry.id).join(" "),
    team.crowd.ballots,
    team.crowd.mean,
    team.crowd.median,
    team.crowd.rank,
    team.normalized.mean,
    team.normalized.raters,
    ...FACTORS.map((factor) => team.crowd.factors[factor] ?? null),
    stats?.power ?? null,
    stats?.bulk ?? null,
    stats?.speed ?? null,
    stats?.overall ?? null,
    team.result.wins,
    team.result.losses,
    team.result.draws,
    winRate(team.result),
    team.completed ? team.result.place : null,
    team.completed ? team.result.of : null,
    team.completed ? placementShare(team.result) : null,
    team.completed ? team.result.champion : null,
    team.completed,
  ];
}

export const POKEMON_COLUMNS = [
  "cutoff",
  "pokemon",
  "name",
  "teams",
  "crowd_mean",
  "normalized_mean",
  "win_rate",
  "placement",
  "stat_overall",
] as const;

export function pokemonRow(row: MetricsPokemonRow): (string | number | null)[] {
  return [
    row.cutoff,
    row.id,
    row.name,
    row.teams,
    row.crowdMean,
    row.normalizedMean,
    row.winRate,
    row.placement,
    row.overall,
  ];
}

function cell(value: string | number | boolean | null): string {
  if (value === null) return "";
  if (typeof value === "number")
    return Number.isInteger(value) ? String(value) : value.toFixed(4);
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(
  columns: readonly string[],
  rows: readonly (readonly (string | number | boolean | null)[])[],
): string {
  return [columns, ...rows].map((row) => row.map(cell).join(",")).join("\n") + "\n";
}
