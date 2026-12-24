import { bucketStart } from "@modules/admin/domain/time-buckets";
import { CounterKind, ProblemSource } from "../telemetry.constants";
import {
  Counts,
  LOAD_BANDS,
  percentile,
  REQUEST_BANDS,
  TAP_BANDS,
  waitedMs,
} from "./bands";
import { CounterRow } from "./counter-buffer";

export interface Period {
  from: Date;
  before: Date;
}

export interface NamedCount {
  name: string;
  count: number;
  previous: number;
}

export interface PageUse extends NamedCount {
  phone: number;
  signedIn: number;
}

export interface UsageReport {
  generatedAt: string;
  days: number;
  countingSince: string | null;
  loads: PageUse;
  daily: { date: string; count: number }[];
  versions: { version: string; date: string }[];
  pages: PageUse[];
  sources: NamedCount[];
  actions: NamedCount[];
  redirects: NamedCount[];
  notFound: NamedCount[];
}

export interface VersionHealth {
  version: string;
  since: string;
  loads: number;
  crashes: number;
}

export interface EndpointSpeed {
  name: string;
  calls: number;
  typicalMs: number;
  slowMs: number;
}

export interface PageSpeed {
  name: string;
  loads: number;
  phoneLoadMs: number | null;
  desktopLoadMs: number | null;
  phoneTapMs: number | null;
  desktopTapMs: number | null;
}

export interface ProblemView {
  key: string;
  source: ProblemSource;
  type: string;
  message: string;
  where: string;
  stack: string[];
  browsers: { label: string; count: number }[];
  count: number;
  firstVersion: string;
  lastVersion: string;
  firstSeen: string;
  lastSeen: string;
  fixed: boolean;
}

export interface HealthReport {
  generatedAt: string;
  days: number;
  serverVersion: string;
  requests: number;
  problems: ProblemView[];
  versions: VersionHealth[];
  endpoints: EndpointSpeed[];
  pages: PageSpeed[];
  refusals: { code: string; message: string | null; count: number }[];
  hours: number[];
  unreachable: number;
  stale: number;
}

const ENDPOINT_LIMIT = 30;
const PAGE_SPEED_LIMIT = 30;
const REFUSAL_LIMIT = 20;
const TYPICAL = 0.5;
const SLOW = 0.95;
const MOST_VISITS = 0.75;

export function periodOf(days: number, now: Date): Period {
  const back = (count: number) => {
    const day = bucketStart(now, "day");
    day.setUTCDate(day.getUTCDate() - count);
    return day;
  };
  return { from: back(days - 1), before: back(days * 2 - 1) };
}

export function sum(counts: Counts, keep = (_key: string) => true): number {
  return Object.entries(counts).reduce(
    (total, [key, count]) => total + (keep(key) ? count : 0),
    0,
  );
}

function ofKind(rows: readonly CounterRow[], kind: CounterKind): CounterRow[] {
  return rows.filter((row) => row.kind === kind);
}

function merged(rows: readonly CounterRow[]): Map<string, Counts> {
  const byName = new Map<string, Counts>();
  for (const { name, counts } of rows) {
    const held = byName.get(name) ?? {};
    for (const [key, count] of Object.entries(counts))
      held[key] = (held[key] ?? 0) + count;
    byName.set(name, held);
  }
  return byName;
}

function only(counts: Counts, prefix: string): Counts {
  return Object.fromEntries(
    Object.entries(counts)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, count]) => [key.slice(prefix.length), count]),
  );
}

function pageUse(rows: readonly CounterRow[], from: Date): PageUse[] {
  const current = merged(rows.filter(({ day }) => day >= from));
  const previous = merged(rows.filter(({ day }) => day < from));
  return [...new Set([...current.keys(), ...previous.keys()])]
    .map((name) => {
      const counts = current.get(name) ?? {};
      return {
        name,
        count: sum(counts),
        previous: sum(previous.get(name) ?? {}),
        phone: sum(counts, (key) => key.startsWith("phone")),
        signedIn: sum(counts, (key) => key.endsWith("-in")),
      };
    })
    .sort((a, b) => b.count - a.count || b.previous - a.previous);
}

function named(rows: readonly CounterRow[], from: Date): NamedCount[] {
  return pageUse(rows, from).map(({ name, count, previous }) => ({
    name,
    count,
    previous,
  }));
}

function firstDays(rows: readonly CounterRow[]): Map<string, Date> {
  const first = new Map<string, Date>();
  for (const { name, day } of rows) {
    const held = first.get(name);
    if (!held || day < held) first.set(name, day);
  }
  return first;
}

export const USAGE_KINDS: readonly CounterKind[] = [
  "load",
  "page",
  "source",
  "action",
  "redirect",
  "not-found",
];

export function usageReport(
  rows: readonly CounterRow[],
  days: number,
  now: Date,
): UsageReport {
  const { from } = periodOf(days, now);
  const loads = ofKind(rows, "load");
  const whole = pageUse(
    loads.map((row) => ({ ...row, name: "all" })),
    from,
  )[0] ?? { name: "all", count: 0, previous: 0, phone: 0, signedIn: 0 };

  const perDay = new Map<number, number>();
  for (const { day, counts } of loads)
    perDay.set(day.getTime(), (perDay.get(day.getTime()) ?? 0) + sum(counts));
  const daily = Array.from({ length: days }, (_, index) => {
    const date = new Date(from);
    date.setUTCDate(date.getUTCDate() + index);
    return {
      date: date.toISOString(),
      count: perDay.get(date.getTime()) ?? 0,
    };
  });

  const allDays = rows.map(({ day }) => day.getTime());
  const of = (kind: CounterKind) => named(ofKind(rows, kind), from);
  return {
    generatedAt: now.toISOString(),
    days,
    countingSince: allDays.length
      ? new Date(Math.min(...allDays)).toISOString()
      : null,
    loads: whole,
    daily,
    versions: [...firstDays(loads)]
      .filter(([, date]) => date >= from)
      .map(([version, date]) => ({ version, date: date.toISOString() }))
      .sort((a, b) => b.version.localeCompare(a.version)),
    pages: pageUse(ofKind(rows, "page"), from),
    sources: of("source"),
    actions: of("action"),
    redirects: of("redirect"),
    notFound: of("not-found"),
  };
}

export const HEALTH_KINDS: readonly CounterKind[] = [
  "load",
  "crash",
  "request",
  "refusal",
  "hour",
  "page-load",
  "tap",
  "unreachable",
  "stale",
];

export function healthReport(
  rows: readonly CounterRow[],
  problems: ProblemView[],
  messages: ReadonlyMap<string, string>,
  serverVersion: string,
  days: number,
  now: Date,
): HealthReport {
  const requests = merged(ofKind(rows, "request"));
  const loads = merged(ofKind(rows, "load"));
  const crashes = merged(ofKind(rows, "crash"));
  const loadTimes = merged(ofKind(rows, "page-load"));
  const tapTimes = merged(ofKind(rows, "tap"));
  const since = firstDays([...ofKind(rows, "load"), ...ofKind(rows, "crash")]);
  const hours = merged(ofKind(rows, "hour")).get("requests") ?? {};
  const totalOf = (kind: CounterKind) =>
    ofKind(rows, kind).reduce((total, { counts }) => total + sum(counts), 0);

  return {
    generatedAt: now.toISOString(),
    days,
    serverVersion,
    requests: totalOf("request"),
    problems,
    versions: [...since]
      .map(([version, date]) => ({
        version,
        since: date.toISOString(),
        loads: sum(loads.get(version) ?? {}),
        crashes: sum(crashes.get(version) ?? {}),
      }))
      .sort((a, b) => b.version.localeCompare(a.version)),
    endpoints: [...requests]
      .sort(
        ([, a], [, b]) =>
          waitedMs(b, REQUEST_BANDS) - waitedMs(a, REQUEST_BANDS),
      )
      .slice(0, ENDPOINT_LIMIT)
      .map(([name, counts]) => ({
        name,
        calls: sum(counts),
        typicalMs: percentile(counts, REQUEST_BANDS, TYPICAL) ?? 0,
        slowMs: percentile(counts, REQUEST_BANDS, SLOW) ?? 0,
      })),
    pages: [...new Set([...loadTimes.keys(), ...tapTimes.keys()])]
      .map((name) => {
        const load = loadTimes.get(name) ?? {};
        const tap = tapTimes.get(name) ?? {};
        return {
          name,
          loads: sum(load),
          phoneLoadMs: percentile(
            only(load, "phone-"),
            LOAD_BANDS,
            MOST_VISITS,
          ),
          desktopLoadMs: percentile(
            only(load, "desktop-"),
            LOAD_BANDS,
            MOST_VISITS,
          ),
          phoneTapMs: percentile(only(tap, "phone-"), TAP_BANDS, MOST_VISITS),
          desktopTapMs: percentile(
            only(tap, "desktop-"),
            TAP_BANDS,
            MOST_VISITS,
          ),
        };
      })
      .sort((a, b) => b.loads - a.loads)
      .slice(0, PAGE_SPEED_LIMIT),
    refusals: [...merged(ofKind(rows, "refusal"))]
      .map(([code, counts]) => ({
        code,
        message: messages.get(code) ?? null,
        count: sum(counts),
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, REFUSAL_LIMIT),
    hours: Array.from({ length: 24 }, (_, hour) => hours[String(hour)] ?? 0),
    unreachable: totalOf("unreachable"),
    stale: totalOf("stale"),
  };
}
