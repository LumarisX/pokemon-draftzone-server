import { TournamentLogType } from "./tournament-log.schema";

export type TournamentLogTagView = {
  id: string;
  label: string;
  attention?: true;
};

export const TOURNAMENT_LOG_TAGS = {
  phase: { label: "Phase" },
  "tier-list": { label: "Tier List" },
  settings: { label: "Settings" },
  unlock: { label: "Unlocks", attention: true },
  "sign-ups": { label: "Sign-Ups" },
  teams: { label: "Teams" },
  pools: { label: "Pools" },
  matches: { label: "Matches" },
} as const satisfies Record<string, { label: string; attention?: true }>;

export type TournamentLogTag = keyof typeof TOURNAMENT_LOG_TAGS;

export const TYPE_TAGS: Record<TournamentLogType, readonly TournamentLogTag[]> = {
  "tournament.phase": ["phase"],
  "tier-list.attached": ["tier-list"],
  "tier-list.swapped": ["tier-list"],
  "tier-list.updated": ["tier-list"],
  "tier-list.copied": ["tier-list"],
  "tier-list.edited": ["tier-list"],
  "tier-list.reverted": ["tier-list"],
  "settings.unlocked": ["settings", "unlock"],
  "settings.changed": ["settings"],
  "signup.approved": ["sign-ups"],
  "signup.waitlisted": ["sign-ups"],
  "signup.denied": ["sign-ups"],
  "signup.reopened": ["sign-ups"],
  "signup.withdrawn": ["sign-ups"],
  "signup.rejoin-requested": ["sign-ups"],
  "team.left": ["teams"],
  "team.coach-replaced": ["teams"],
  "team.removed": ["teams"],
  "teams.assigned": ["teams"],
  "pool.created": ["pools"],
  "pool.deleted": ["pools"],
  "pool.changed": ["pools"],
  "match.deadline": ["matches"],
  "round.live": ["matches"],
};

export const LOG_AUDIENCES = ["public", "coach", "organizer"] as const;

export type LogAudience = (typeof LOG_AUDIENCES)[number];

export const TYPE_AUDIENCE: Record<TournamentLogType, LogAudience> = {
  "tournament.phase": "public",
  "tier-list.attached": "public",
  "tier-list.swapped": "public",
  "tier-list.updated": "public",
  "tier-list.copied": "public",
  "tier-list.edited": "public",
  "tier-list.reverted": "public",
  "settings.unlocked": "public",
  "settings.changed": "public",
  "pool.created": "public",
  "pool.deleted": "public",
  "pool.changed": "public",
  "match.deadline": "coach",
  "round.live": "public",
  "signup.approved": "coach",
  "team.coach-replaced": "coach",
  "team.removed": "coach",
  "teams.assigned": "coach",
  "signup.waitlisted": "organizer",
  "signup.denied": "organizer",
  "signup.reopened": "organizer",
  "signup.withdrawn": "organizer",
  "signup.rejoin-requested": "organizer",
  "team.left": "coach",
};

export function audienceOf(type: TournamentLogType): LogAudience {
  return TYPE_AUDIENCE[type] ?? "organizer";
}

export function typesVisibleTo(reader: LogAudience): TournamentLogType[] {
  const rank = LOG_AUDIENCES.indexOf(reader);
  return (Object.keys(TYPE_AUDIENCE) as TournamentLogType[]).filter(
    (type) => LOG_AUDIENCES.indexOf(TYPE_AUDIENCE[type]) <= rank,
  );
}

export function isLogTag(tag: string): tag is TournamentLogTag {
  return Object.prototype.hasOwnProperty.call(TOURNAMENT_LOG_TAGS, tag);
}

export function typesForTags(tags: readonly TournamentLogTag[]): TournamentLogType[] {
  return (Object.keys(TYPE_TAGS) as TournamentLogType[]).filter((type) =>
    TYPE_TAGS[type].some((tag) => tags.includes(tag)),
  );
}

export function tagViews(types: readonly TournamentLogType[]): TournamentLogTagView[] {
  const present = new Set(types.flatMap((type) => TYPE_TAGS[type] ?? []));
  return (Object.keys(TOURNAMENT_LOG_TAGS) as TournamentLogTag[])
    .filter((tag) => present.has(tag))
    .map((tag) => {
      const spec: { label: string; attention?: true } = TOURNAMENT_LOG_TAGS[tag];
      return { id: tag, label: spec.label, ...(spec.attention && { attention: true }) };
    });
}
