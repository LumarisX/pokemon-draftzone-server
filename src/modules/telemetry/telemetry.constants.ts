export const COUNTER_KINDS = [
  "load",
  "source",
  "page",
  "redirect",
  "not-found",
  "action",
  "page-load",
  "tap",
  "unreachable",
  "stale",
  "crash",
  "request",
  "refusal",
  "hour",
] as const;

export type CounterKind = (typeof COUNTER_KINDS)[number];

export const TELEMETRY_ACTIONS: readonly string[] = [
  "support-shown-tournament",
  "support-shown-final-results",
  "support-shown-draft",
  "support-clicked",
  "support-later",
  "support-fourthwall",
  "support-shop",
  "support-coffee",
  "support-venmo",
  "sign-in",
  "sign-up-sent",
  "demo-opened",
  "demo-sign-in",
  "replay-analyzed",
  "pokemon-searched",
];

export const VISIT_SOURCES: readonly string[] = [
  "discord",
  "search",
  "other",
  "direct",
];

const DAY_MS = 24 * 60 * 60 * 1000;
const SHORT_KINDS: ReadonlySet<CounterKind> = new Set([
  "request",
  "page-load",
  "tap",
]);

export function counterExpiry(kind: CounterKind, day: Date): Date {
  return new Date(day.getTime() + (SHORT_KINDS.has(kind) ? 90 : 730) * DAY_MS);
}

export function problemExpiry(lastSeen: Date): Date {
  return new Date(lastSeen.getTime() + 90 * DAY_MS);
}

export const PROBLEM_SOURCES = ["server", "job", "discord", "browser"] as const;
export type ProblemSource = (typeof PROBLEM_SOURCES)[number];

export const PROBLEM_LIMIT: Record<ProblemSource, number> = {
  server: 150,
  job: 50,
  discord: 50,
  browser: 250,
};
