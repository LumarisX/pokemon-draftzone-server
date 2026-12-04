import { TournamentLogType } from "./tournament-log.schema";

export type TournamentLogTagView = {
  id: string;
  label: string;
  attention?: true;
};

export const TOURNAMENT_LOG_TAGS = {
  "tier-list": { label: "Tier List" },
  settings: { label: "Settings" },
  unlock: { label: "Unlocks", attention: true },
} as const satisfies Record<string, { label: string; attention?: true }>;

export type TournamentLogTag = keyof typeof TOURNAMENT_LOG_TAGS;

export const TYPE_TAGS: Record<TournamentLogType, readonly TournamentLogTag[]> = {
  "tier-list.attached": ["tier-list"],
  "tier-list.swapped": ["tier-list"],
  "tier-list.edited": ["tier-list"],
  "tier-list.pulled": ["tier-list"],
  "tier-list.reverted": ["tier-list"],
  "settings.unlocked": ["settings", "unlock"],
  "settings.changed": ["settings"],
};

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
