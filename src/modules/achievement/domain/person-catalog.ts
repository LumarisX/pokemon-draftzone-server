import {
  AchievementEvent,
  AchievementTier,
  progressFrom,
  Rarity,
} from "./achievement";

export type PersonEvent = AchievementEvent & { tournament: string };

export type PersonRecord = {
  pundit: PersonEvent[];
  oracle: PersonEvent[];
};

export interface PersonAchievementDefinition {
  id: string;
  name: string;
  icon: string;
  hint: (count: number) => string;
  tiers: readonly AchievementTier[];
  events(record: PersonRecord): PersonEvent[];
}

export type EarnedPersonAchievement = {
  id: string;
  name: string;
  icon: string;
  rarity: Rarity;
  count: number;
  seasons: number;
  earnedAt: Date | null;
};

export const PERSON_ACHIEVEMENTS: readonly PersonAchievementDefinition[] = [
  {
    id: "pundit",
    name: "Pundit",
    icon: "how_to_vote",
    hint: (count) =>
      count === 1
        ? "Grade half a pool before its season starts."
        : `Grade half a pool before the season, in ${count} pools.`,
    tiers: [
      { rarity: "bronze", count: 1 },
      { rarity: "silver", count: 5 },
      { rarity: "gold", count: 15 },
      { rarity: "platinum", count: 40 },
    ],
    events: (record) => record.pundit,
  },
  {
    id: "oracle",
    name: "Oracle",
    icon: "visibility",
    hint: () => "Grade a tournament closest to how it finished.",
    tiers: [{ rarity: "gold", count: 1 }],
    events: (record) => record.oracle,
  },
];

function byDate(a: PersonEvent, b: PersonEvent): number {
  return (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0);
}

export function personAchievements(
  record: PersonRecord,
): EarnedPersonAchievement[] {
  return PERSON_ACHIEVEMENTS.flatMap((definition) => {
    const events = [...definition.events(record)].sort(byDate);
    const progress = progressFrom(definition.id, definition.tiers, events);
    if (!progress.rarity) return [];
    return [
      {
        id: definition.id,
        name: definition.name,
        icon: definition.icon,
        rarity: progress.rarity,
        count: progress.count,
        seasons: new Set(events.map((event) => event.tournament)).size,
        earnedAt: progress.earnedAt,
      },
    ];
  });
}
