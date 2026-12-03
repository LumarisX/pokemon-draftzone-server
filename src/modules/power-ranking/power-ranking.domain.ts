export const GRADES = [
  "F",
  "D-",
  "D",
  "D+",
  "C-",
  "C",
  "C+",
  "B-",
  "B",
  "B+",
  "A-",
  "A",
  "A+",
  "S",
] as const;

export type GradeLabel = (typeof GRADES)[number];

export const MAX_GRADE = GRADES.length - 1;

export const FACTORS = [
  "speed",
  "hazards",
  "defense",
  "coverage",
  "wincons",
] as const;

export type Factor = (typeof FACTORS)[number];

export type FactorScores = Partial<Record<Factor, number>>;

export const MIN_FACTOR = 1;
export const MAX_FACTOR = 5;
export const MIN_BALLOTS = 5;
export const NOTE_MAX_LENGTH = 500;
export const CUTOFF_FALLBACK_MS = 3 * 24 * 60 * 60 * 1000;

export type BallotGrade = {
  team: string;
  pool: string;
  grade: number | null;
  order: number;
  factors?: FactorScores;
  note?: string;
};

export type CountedGrade = {
  account: string;
  team: string;
  grade: number;
  factors?: FactorScores;
  own: boolean;
};

export type TeamCrowd = {
  team: string;
  ballots: number;
  mean: number | null;
  median: number | null;
  distribution: number[];
  factors: FactorScores;
  rank: number | null;
};

export type GradeEvent = {
  account: string;
  team: string;
  pool: string;
  grade: number | null;
  factors?: FactorScores;
  own: boolean;
  at: Date;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function factorMeans(grades: CountedGrade[]): FactorScores {
  const result: FactorScores = {};
  for (const factor of FACTORS) {
    const values = grades.flatMap((grade) => {
      const value = grade.factors?.[factor];
      return value === undefined ? [] : [value];
    });
    const average = mean(values);
    if (average !== null) result[factor] = average;
  }
  return result;
}

export function crowdFor(
  teamIds: readonly string[],
  grades: readonly CountedGrade[],
): TeamCrowd[] {
  const byTeam = new Map<string, CountedGrade[]>(
    teamIds.map((id) => [id, []]),
  );
  for (const grade of grades) {
    if (grade.own) continue;
    byTeam.get(grade.team)?.push(grade);
  }

  const rows = [...byTeam].map(([team, counted]): TeamCrowd => {
    const values = counted.map((grade) => grade.grade);
    const distribution = GRADES.map(() => 0);
    for (const value of values) distribution[value] += 1;
    return {
      team,
      ballots: counted.length,
      mean: mean(values),
      median: median(values),
      distribution,
      factors: factorMeans(counted),
      rank: null,
    };
  });

  const ranked = rows
    .filter((row) => row.ballots >= MIN_BALLOTS)
    .sort(
      (a, b) => b.median! - a.median! || b.mean! - a.mean!,
    );
  ranked.forEach((row, index) => {
    const previous = ranked[index - 1];
    row.rank =
      previous &&
      previous.median === row.median &&
      previous.mean === row.mean
        ? previous.rank
        : index + 1;
  });

  return rows;
}

export function gradeChanges(
  previous: readonly BallotGrade[],
  next: readonly BallotGrade[],
): { team: string; pool: string; grade: number | null; factors?: FactorScores }[] {
  const before = new Map(previous.map((grade) => [grade.team, grade]));
  const after = new Map(next.map((grade) => [grade.team, grade]));
  const changes: {
    team: string;
    pool: string;
    grade: number | null;
    factors?: FactorScores;
  }[] = [];

  for (const grade of next) {
    const old = before.get(grade.team);
    const was = old?.grade ?? null;
    if (grade.grade === null) {
      if (was !== null)
        changes.push({ team: grade.team, pool: grade.pool, grade: null });
    } else if (
      was !== grade.grade ||
      !sameFactors(old?.factors, grade.factors)
    )
      changes.push({
        team: grade.team,
        pool: grade.pool,
        grade: grade.grade,
        factors: grade.factors,
      });
  }
  for (const grade of previous)
    if (grade.grade !== null && !after.has(grade.team))
      changes.push({ team: grade.team, pool: grade.pool, grade: null });

  return changes;
}

function sameFactors(a?: FactorScores, b?: FactorScores): boolean {
  return FACTORS.every((factor) => a?.[factor] === b?.[factor]);
}

export function gradesAt(
  events: readonly GradeEvent[],
  cutoff: Date,
): CountedGrade[] {
  const latest = new Map<string, GradeEvent>();
  for (const event of [...events].sort(
    (a, b) => a.at.getTime() - b.at.getTime(),
  )) {
    if (event.at.getTime() > cutoff.getTime()) break;
    latest.set(`${event.account}\u0000${event.team}`, event);
  }
  return [...latest.values()].flatMap((event) =>
    event.grade === null
      ? []
      : [
          {
            account: event.account,
            team: event.team,
            grade: event.grade,
            factors: event.factors,
            own: event.own,
          },
        ],
  );
}

export function punditPools(
  field: readonly { team: string; pool: string }[],
  grades: readonly CountedGrade[],
): number {
  const graded = new Set(grades.map((grade) => grade.team));
  const pools = new Map<string, { size: number; graded: number }>();
  for (const { team, pool } of field) {
    const entry = pools.get(pool) ?? { size: 0, graded: 0 };
    entry.size += 1;
    if (graded.has(team)) entry.graded += 1;
    pools.set(pool, entry);
  }
  return [...pools.values()].filter(
    (pool) => pool.graded > 0 && pool.graded * 2 >= pool.size,
  ).length;
}

function averageRanks(values: readonly number[]): number[] {
  const order = values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value);
  const ranks = new Array<number>(values.length);
  let start = 0;
  while (start < order.length) {
    let end = start;
    while (end + 1 < order.length && order[end + 1].value === order[start].value)
      end += 1;
    const rank = (start + end) / 2 + 1;
    for (let at = start; at <= end; at += 1) ranks[order[at].index] = rank;
    start = end + 1;
  }
  return ranks;
}

export function spearman(
  a: readonly number[],
  b: readonly number[],
): number | null {
  if (a.length !== b.length || a.length < 3) return null;
  const x = averageRanks(a);
  const y = averageRanks(b);
  const meanX = mean(x)!;
  const meanY = mean(y)!;
  let covariance = 0;
  let spreadX = 0;
  let spreadY = 0;
  for (let index = 0; index < x.length; index += 1) {
    const dx = x[index] - meanX;
    const dy = y[index] - meanY;
    covariance += dx * dy;
    spreadX += dx * dx;
    spreadY += dy * dy;
  }
  if (spreadX === 0 || spreadY === 0) return null;
  return covariance / Math.sqrt(spreadX * spreadY);
}

export const ORACLE_TOLERANCE = 1e-9;

export function oracleAccounts(
  fieldSize: number,
  grades: readonly CountedGrade[],
  placements: ReadonlyMap<string, number>,
): string[] {
  const byAccount = new Map<string, CountedGrade[]>();
  for (const grade of grades) {
    if (grade.own || !placements.has(grade.team)) continue;
    byAccount.set(grade.account, [...(byAccount.get(grade.account) ?? []), grade]);
  }

  const scores = [...byAccount].flatMap(([account, graded]) => {
    if (graded.length * 2 < fieldSize) return [];
    const rho = spearman(
      graded.map((grade) => grade.grade),
      graded.map((grade) => -placements.get(grade.team)!),
    );
    return rho !== null && rho > 0 ? [{ account, rho }] : [];
  });
  if (scores.length === 0) return [];
  const best = Math.max(...scores.map((score) => score.rho));
  return scores
    .filter((score) => best - score.rho < ORACLE_TOLERANCE)
    .map((score) => score.account);
}

export function preseasonCutoff(
  rounds: readonly { matchDeadline?: Date | null }[],
  firstResultAt: Date | null,
): Date | null {
  const deadline = rounds[0]?.matchDeadline;
  if (deadline) return new Date(deadline);
  if (firstResultAt)
    return new Date(firstResultAt.getTime() + CUTOFF_FALLBACK_MS);
  return null;
}

export function normalizeFactors(
  factors: Record<string, unknown> | undefined,
): FactorScores | undefined {
  if (!factors) return undefined;
  const result: FactorScores = {};
  for (const factor of FACTORS) {
    const value = factors[factor];
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= MIN_FACTOR &&
      value <= MAX_FACTOR
    )
      result[factor] = value;
  }
  return Object.keys(result).length ? result : undefined;
}
