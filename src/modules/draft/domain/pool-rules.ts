import { DEFAULT_TURN_SECONDS } from "./draft-clock";
import { isPreDraftStatus } from "./pick-order";
import { PicksVisibleTo } from "./pick-visibility";
import { OrderProgression } from "./progression";

export type PoolRules = {
  sequentialTurns: boolean;
  orderProgression: OrderProgression;
  noTimer: boolean;
  timerLength: number;
  draftStart: Date | null;
  draftEnd: Date | null;
  allowDuplicates: boolean;
  allowRemovals: boolean;
  picksVisibleTo: PicksVisibleTo;
  channelId: string | null;
};

export type PoolRuleKey = keyof PoolRules;

export const DEFAULT_POOL_RULES: PoolRules = {
  sequentialTurns: true,
  orderProgression: "snake",
  noTimer: false,
  timerLength: DEFAULT_TURN_SECONDS,
  draftStart: null,
  draftEnd: null,
  allowDuplicates: false,
  allowRemovals: false,
  picksVisibleTo: "everyone",
  channelId: null,
};

export const POOL_RULE_KEYS = Object.keys(DEFAULT_POOL_RULES) as PoolRuleKey[];

const FIXED_ONCE_STARTED: ReadonlySet<PoolRuleKey> = new Set([
  "sequentialTurns",
  "orderProgression",
  "timerLength",
  "allowDuplicates",
]);

export type StoredPoolRules = {
  [K in PoolRuleKey]?: NonNullable<PoolRules[K]>;
};

type RulesSource = { [K in PoolRuleKey]?: PoolRules[K] | null };
type PoolSource = RulesSource & { status: string };

export type PoolRulesPatch = {
  [K in PoolRuleKey]?: PoolRules[K] | string | null;
};

export type PoolRulesUpdate = {
  shared: PoolRules;
  sharedChanges: Partial<PoolRules>;
  pools: {
    own: Partial<PoolRules>;
    followed: Partial<PoolRules>;
  }[];
};

export function rulesOf(source: RulesSource): PoolRules {
  return Object.fromEntries(
    POOL_RULE_KEYS.map((key) => [key, source[key] ?? DEFAULT_POOL_RULES[key]]),
  ) as PoolRules;
}

export function storedRules(rules: PoolRules): StoredPoolRules {
  return Object.fromEntries(
    Object.entries(rules).filter(([, value]) => value !== null),
  ) as StoredPoolRules;
}

export function sameRule(a: unknown, b: unknown): boolean {
  const plain = (value: unknown) =>
    value instanceof Date ? value.getTime() : (value ?? null);
  return plain(a) === plain(b);
}

function mostCommon(values: readonly unknown[]): unknown {
  let best = values[0];
  let bestCount = 0;
  for (const value of values) {
    const count = values.filter((other) => sameRule(other, value)).length;
    if (count > bestCount) [best, bestCount] = [value, count];
  }
  return best;
}

export function sharedPoolRules(
  stored: RulesSource | undefined | null,
  pools: readonly RulesSource[],
): PoolRules {
  if (pools.length === 1) return rulesOf(pools[0]);
  if (stored || !pools.length) return rulesOf(stored ?? {});
  const all = pools.map(rulesOf);
  const channels = new Set(all.map(({ channelId }) => channelId));
  return {
    ...(Object.fromEntries(
      POOL_RULE_KEYS.map((key) => [key, mostCommon(all.map((rules) => rules[key]))]),
    ) as PoolRules),
    channelId: channels.size === 1 ? all[0].channelId : null,
  };
}

export function readRules(patch: PoolRulesPatch | undefined): Partial<PoolRules> {
  return Object.fromEntries(
    POOL_RULE_KEYS.flatMap((key): [PoolRuleKey, unknown][] => {
      const value = patch?.[key];
      if (value === undefined) return [];
      if (value === null)
        return DEFAULT_POOL_RULES[key] === null ? [[key, null]] : [];
      const isDate = key === "draftStart" || key === "draftEnd";
      return [[key, isDate ? new Date(value as string | Date) : value]];
    }),
  ) as Partial<PoolRules>;
}

function changesTo(
  current: PoolRules,
  patch: Partial<PoolRules>,
): Partial<PoolRules> {
  return Object.fromEntries(
    Object.entries(patch).filter(
      ([key, value]) => !sameRule(current[key as PoolRuleKey], value),
    ),
  ) as Partial<PoolRules>;
}

export function planPoolRules(
  stored: RulesSource | undefined | null,
  pools: readonly PoolSource[],
  shared: Partial<PoolRules>,
  own: readonly Partial<PoolRules>[],
): PoolRulesUpdate {
  const before = sharedPoolRules(stored, pools);
  const sharedChanges = changesTo(before, shared);
  return {
    shared: { ...before, ...sharedChanges },
    sharedChanges,
    pools: pools.map((pool, index) => {
      const current = rulesOf(pool);
      const chosen = own[index] ?? {};
      const started = !isPreDraftStatus(pool.status);
      const followed = Object.fromEntries(
        Object.entries(sharedChanges).filter(([name]) => {
          const key = name as PoolRuleKey;
          return (
            !(key in chosen) &&
            sameRule(current[key], before[key]) &&
            !(started && FIXED_ONCE_STARTED.has(key))
          );
        }),
      ) as Partial<PoolRules>;
      return { own: changesTo(current, chosen), followed };
    }),
  };
}

export function fixedRulesChanged(changes: Partial<PoolRules>): boolean {
  return Object.keys(changes).some((key) =>
    FIXED_ONCE_STARTED.has(key as PoolRuleKey),
  );
}

export function draftWindow(pools: readonly Pick<PoolRules, "draftStart" | "draftEnd">[]): {
  draftStart: Date | null;
  draftEnd: Date | null;
} {
  const times = (key: "draftStart" | "draftEnd") =>
    pools.flatMap((pool) => (pool[key] ? [pool[key].getTime()] : []));
  const starts = times("draftStart");
  const ends = times("draftEnd");
  return {
    draftStart: starts.length ? new Date(Math.min(...starts)) : null,
    draftEnd: ends.length ? new Date(Math.max(...ends)) : null,
  };
}
