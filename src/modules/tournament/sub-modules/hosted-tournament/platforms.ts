export const PLATFORMS = [
  "showdown",
  "champions",
  "scarlet-violet",
  "sword-shield",
  "other",
] as const;

export type Platform = (typeof PLATFORMS)[number];

export const DEFAULT_PLATFORMS: readonly Platform[] = ["showdown"];

const PLATFORM_NAMES: Record<Platform, string> = {
  showdown: "Pokémon Showdown",
  champions: "Pokémon Champions",
  "scarlet-violet": "Scarlet & Violet",
  "sword-shield": "Sword & Shield",
  other: "Other Games",
};

export function platformNames(
  platforms: readonly Platform[] | null | undefined,
): string[] {
  return PLATFORMS.filter((platform) => platforms?.includes(platform)).map(
    (platform) => PLATFORM_NAMES[platform],
  );
}
