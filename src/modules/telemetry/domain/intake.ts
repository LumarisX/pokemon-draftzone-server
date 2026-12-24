import {
  CounterKind,
  TELEMETRY_ACTIONS,
  VISIT_SOURCES,
} from "../telemetry.constants";
import { bandOf, LOAD_BANDS, TAP_BANDS } from "./bands";
import { cleanText } from "./clean";

export interface IntakeCount {
  kind: CounterKind;
  name: string;
  variant: string;
  count: number;
}

export interface IntakeCrash {
  type: string;
  message: string;
  page: string;
  stack: string[];
}

export interface Intake {
  version: string;
  counts: IntakeCount[];
  crashes: IntakeCrash[];
}

type Json = Record<string, unknown>;

const MAX_COUNTS = 80;
const MAX_CRASHES = 10;
const MAX_REPEAT = 50;
const VERSION = /^[\w.-]{1,40}$/;
const PAGE =
  /^(?=.{1,160}$)(?:\/|(?:[a-z0-9-]{1,40}|:[A-Za-z]{1,30})(?:\/(?:[a-z0-9-]{1,40}|:[A-Za-z]{1,30}))*)$/;
const FRAME = /^[\w.-]{1,80}\.js:\d{1,7}:\d{1,8}$/;
const TYPE = /^\w{1,60}$/;
const BOT = /bot|crawl|spider|headless|lighthouse|preview|scrape/i;

export function isBot(userAgent: string | undefined): boolean {
  return !userAgent || BOT.test(userAgent);
}

export function browserOf(userAgent: string): string {
  const browser = /Firefox|FxiOS/.test(userAgent)
    ? "Firefox"
    : /Edg/.test(userAgent)
      ? "Edge"
      : /OPR/.test(userAgent)
        ? "Opera"
        : /Chrome|CriOS/.test(userAgent)
          ? "Chrome"
          : /Safari/.test(userAgent)
            ? "Safari"
            : "Other";
  const device = /iPhone|iPad/.test(userAgent)
    ? "iOS"
    : /Android/.test(userAgent)
      ? "Android"
      : /Windows/.test(userAgent)
        ? "Windows"
        : /Mac OS/.test(userAgent)
          ? "Mac"
          : /Linux|CrOS/.test(userAgent)
            ? "Linux"
            : "Other";
  return `${browser} on ${device}`;
}

function asObject(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function asList(value: unknown, max: number): Json[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, max)
    .map(asObject)
    .filter((item): item is Json => !!item);
}

function asPage(value: unknown): string | null {
  return typeof value === "string" && PAGE.test(value) ? value : null;
}

export function parseIntake(body: unknown): Intake | null {
  let raw: Json | null;
  try {
    raw = asObject(typeof body === "string" ? JSON.parse(body) : body);
  } catch {
    return null;
  }
  if (!raw) return null;
  const { version, device, signedIn } = raw;
  if (typeof version !== "string" || !VERSION.test(version)) return null;
  if (device !== "phone" && device !== "desktop") return null;

  const audience = `${device}-${signedIn === true ? "in" : "out"}`;

  const readCount = (item: Json): IntakeCount | null => {
    const { kind, name, count = 1, ms } = item;
    if (!Number.isInteger(count) || (count as number) < 1) return null;
    const times = Math.min(count as number, MAX_REPEAT);
    const page = asPage(name);
    const plain = (kind: CounterKind, name: string): IntakeCount => ({
      kind,
      name,
      variant: "all",
      count: times,
    });
    switch (kind) {
      case "load":
        return { kind, name: version, variant: audience, count: 1 };
      case "page":
        return page
          ? { kind, name: page, variant: audience, count: times }
          : null;
      case "redirect":
        return page ? plain(kind, page) : null;
      case "source":
        return VISIT_SOURCES.includes(name as string)
          ? plain(kind, name as string)
          : null;
      case "not-found":
        return name === "inside" || name === "outside"
          ? plain(kind, name)
          : null;
      case "action":
        return TELEMETRY_ACTIONS.includes(name as string)
          ? plain(kind, name as string)
          : null;
      case "unreachable":
      case "stale":
        return plain(kind, "all");
      case "page-load":
      case "tap":
        return page && typeof ms === "number" && ms >= 0 && ms < 600_000
          ? {
              kind,
              name: page,
              variant: `${device}-${bandOf(ms, kind === "tap" ? TAP_BANDS : LOAD_BANDS)}`,
              count: 1,
            }
          : null;
      default:
        return null;
    }
  };

  const crashes = asList(raw.crashes, MAX_CRASHES).flatMap((item) => {
    const message =
      typeof item.message === "string" ? cleanText(item.message) : "";
    if (!message) return [];
    return [
      {
        type:
          typeof item.type === "string" && TYPE.test(item.type)
            ? item.type
            : "Error",
        message,
        page: asPage(item.page) ?? "unknown",
        stack: (Array.isArray(item.stack) ? item.stack : [])
          .filter(
            (frame): frame is string =>
              typeof frame === "string" && FRAME.test(frame),
          )
          .slice(0, 12),
      },
    ];
  });

  return {
    version,
    counts: asList(raw.counts, MAX_COUNTS)
      .map(readCount)
      .filter((count): count is IntakeCount => !!count),
    crashes,
  };
}

const NAME_LIMIT = 200;

export class NameLimiter {
  private day = "";
  private names = new Map<string, Set<string>>();

  allows(kind: string, name: string, now = new Date()): boolean {
    const day = now.toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.names = new Map();
    }
    const seen = this.names.get(kind) ?? new Set<string>();
    this.names.set(kind, seen);
    if (!seen.has(name) && seen.size >= NAME_LIMIT) return false;
    seen.add(name);
    return true;
  }
}
