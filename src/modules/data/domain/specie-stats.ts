import { Specie, StatID, StatsTable, TypeName } from "@pkmn/data";
import { abilityModifiers } from "./ability-modifiers";

export type StatScores = {
  power: number;
  bulk: number;
  speed: number;
  overall: number;
};

export type TypeChart = (types: readonly TypeName[]) => Record<string, number>;

export type ScorePool = {
  power: number[];
  bulk: number[];
  speed: number[];
  typing: number[];
  defense: number[];
  overall: number[];
  attacks: Readonly<Record<string, number>>;
  typeChart: TypeChart;
};

export type ScoreEntry = {
  baseStats: StatsTable;
  abilities: readonly string[];
  types: readonly TypeName[];
};

export type TypeSource = Iterable<{
  name: string;
  totalEffectiveness(types: TypeName[]): number;
}>;

type PoolSpecie = Pick<
  Specie,
  "baseStats" | "abilities" | "nfe" | "battleOnly" | "forme" | "baseSpecies"
>;

type StatModifier = Partial<Record<StatID, number>>;

export const ABILITY_STAT_MODIFIERS: Readonly<Record<string, StatModifier>> = {
  "Huge Power": { atk: 2 },
  "Pure Power": { atk: 2 },
  Truant: { atk: 0.5, spa: 0.5 },
  "Slow Start": { atk: 0.5, spe: 0.5 },
};

export const SCORE_MAX = 9.999;
const SCORE_PRECISION = 1000;
const POWER_NORM = 4;
const OVERALL_NORM = 1.5;
const TYPING_SHARE = 1 / 4;

export function getBST(specie: Specie) {
  return Object.values(specie.baseStats).reduce((sum, stat) => stat + sum);
}

export function powerValue(stats: StatsTable): number {
  return (
    (stats.atk ** POWER_NORM + stats.spa ** POWER_NORM) ** (1 / POWER_NORM)
  );
}

export function bulkValue(stats: StatsTable): number {
  return (stats.hp + stats.def + stats.spd) / 3;
}

export function speedValue(stats: StatsTable): number {
  return stats.spe;
}

function applyModifier(
  stats: StatsTable,
  modifier: StatModifier | undefined,
): StatsTable {
  if (!modifier) return stats;
  const adjusted = { ...stats };
  for (const [stat, factor] of Object.entries(modifier) as [StatID, number][]) {
    adjusted[stat] = stats[stat] * factor;
  }
  return adjusted;
}

function strength(stats: StatsTable): number {
  return powerValue(stats) + bulkValue(stats) + speedValue(stats);
}

type AbilityOption = { ability?: string; stats: StatsTable };

function strongestAbilities(entry: ScoreEntry): AbilityOption[] {
  const options: AbilityOption[] = entry.abilities.length
    ? entry.abilities.map((ability) => ({
        ability,
        stats: applyModifier(entry.baseStats, ABILITY_STAT_MODIFIERS[ability]),
      }))
    : [{ stats: entry.baseStats }];
  const top = Math.max(...options.map((option) => strength(option.stats)));
  return options.filter((option) => strength(option.stats) === top);
}

export function effectiveStats(entry: ScoreEntry): StatsTable {
  return strongestAbilities(entry)[0].stats;
}

export function typeChartOf(types: TypeSource): TypeChart {
  const all = Array.from(types);
  return (defender) =>
    Object.fromEntries(
      all.map((type) => [type.name, type.totalEffectiveness([...defender])]),
    );
}

export function stabWeights(
  entries: readonly ScoreEntry[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  let total = 0;
  for (const entry of entries) {
    for (const type of entry.types) {
      counts[type] = (counts[type] ?? 0) + 1;
      total++;
    }
  }
  return Object.fromEntries(
    Object.entries(counts).map(([type, count]) => [type, count / total]),
  );
}

export function damageTaken(
  weak: Readonly<Record<string, number>>,
  attacks: Readonly<Record<string, number>>,
): number {
  return Object.entries(attacks).reduce(
    (sum, [type, share]) => sum + share * (weak[type] ?? 1),
    0,
  );
}

function typingValue(
  entry: ScoreEntry,
  attacks: Readonly<Record<string, number>>,
  typeChart: TypeChart,
): number {
  return Math.max(
    ...strongestAbilities(entry).map(({ ability }) => {
      const weak = typeChart(entry.types);
      const modifier = ability ? abilityModifiers[ability] : undefined;
      modifier?.(weak, entry);
      return -damageTaken(weak, attacks);
    }),
  );
}

function countBelow(
  sorted: readonly number[],
  value: number,
  inclusive: boolean,
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value || (inclusive && sorted[mid] === value))
      lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function rankIn(sorted: readonly number[], value: number): number {
  if (!sorted.length) return 0.5;
  const below = countBelow(sorted, value, false);
  const atOrBelow = countBelow(sorted, value, true);
  return (below + atOrBelow) / 2 / sorted.length;
}

function weighted(power: number, bulk: number, speed: number): number {
  const sum =
    power ** OVERALL_NORM + bulk ** OVERALL_NORM + speed ** OVERALL_NORM;
  return (sum / 3) ** (1 / OVERALL_NORM);
}

const ascending = (values: number[]) => values.sort((a, b) => a - b);

export function buildScorePool(
  entries: readonly ScoreEntry[],
  types: TypeSource,
): ScorePool {
  const stats = entries.map(effectiveStats);
  const attacks = stabWeights(entries);
  const typeChart = typeChartOf(types);
  const power = ascending(stats.map(powerValue));
  const bulk = ascending(stats.map(bulkValue));
  const speed = ascending(stats.map(speedValue));
  const overall = ascending(
    stats.map((entry) =>
      weighted(
        rankIn(power, powerValue(entry)),
        rankIn(bulk, bulkValue(entry)),
        rankIn(speed, speedValue(entry)),
      ),
    ),
  );
  const typingValues = entries.map((entry) =>
    typingValue(entry, attacks, typeChart),
  );
  const typing = ascending([...typingValues]);
  const defense = ascending(
    stats.map((entry, index) =>
      defenseValue(
        rankIn(bulk, bulkValue(entry)),
        rankIn(typing, typingValues[index]),
      ),
    ),
  );
  return { power, bulk, speed, typing, defense, overall, attacks, typeChart };
}

function defenseValue(bulk: number, typing: number): number {
  return (1 - TYPING_SHARE) * bulk + TYPING_SHARE * typing;
}

export function isFullyEvolved(specie: PoolSpecie): boolean {
  return (
    !specie.nfe &&
    !specie.battleOnly &&
    specie.forme !== "Totem" &&
    specie.baseSpecies !== "Pichu"
  );
}

export type ScoredSpecie = Pick<
  Specie,
  "name" | "baseStats" | "abilities" | "types"
>;

export type FormeSource = {
  get(name: string): Pick<Specie, "baseStats"> | undefined;
};

export const BATTLE_FORMES: Readonly<Record<string, string>> = {
  Palafin: "Palafin-Hero",
  Terapagos: "Terapagos-Terastal",
  Wishiwashi: "Wishiwashi-School",
};

export function battleStats(
  specie: ScoredSpecie,
  species: FormeSource,
): StatsTable {
  const forme = BATTLE_FORMES[specie.name];
  return (forme && species.get(forme)?.baseStats) || specie.baseStats;
}

export function scoreEntry(
  specie: ScoredSpecie,
  species: FormeSource,
  bannedAbilities: readonly string[] = [],
): ScoreEntry {
  const abilities = Object.values(specie.abilities).filter(
    (ability): ability is string =>
      !!ability && !bannedAbilities.includes(ability),
  );
  return {
    baseStats: battleStats(specie, species),
    abilities,
    types: specie.types,
  };
}

const rulesetPools = new WeakMap<object, ScorePool>();

export function rulesetScorePool(ruleset: {
  species: Iterable<PoolSpecie & ScoredSpecie> & FormeSource;
  types: TypeSource;
}): ScorePool {
  const cached = rulesetPools.get(ruleset);
  if (cached) return cached;
  const entries = Array.from(ruleset.species)
    .filter(isFullyEvolved)
    .map((specie) => scoreEntry(specie, ruleset.species));
  const pool = buildScorePool(entries, ruleset.types);
  rulesetPools.set(ruleset, pool);
  return pool;
}

export const roundScore = (value: number) =>
  Math.round(value * SCORE_PRECISION) / SCORE_PRECISION;

const toScore = (share: number) => roundScore(SCORE_MAX * share);

export function getScores(entry: ScoreEntry, pool: ScorePool): StatScores {
  const stats = effectiveStats(entry);
  const power = rankIn(pool.power, powerValue(stats));
  const bulk = rankIn(pool.bulk, bulkValue(stats));
  const speed = rankIn(pool.speed, speedValue(stats));
  const typing = rankIn(
    pool.typing,
    typingValue(entry, pool.attacks, pool.typeChart),
  );
  return {
    power: toScore(power),
    bulk: toScore(rankIn(pool.defense, defenseValue(bulk, typing))),
    speed: toScore(speed),
    overall: toScore(rankIn(pool.overall, weighted(power, bulk, speed))),
  };
}
