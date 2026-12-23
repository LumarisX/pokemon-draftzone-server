export const SEASON_CHANNEL_KEYS = [
  "resultsChannelId",
  "tradesChannelId",
  "roundsChannelId",
] as const;

export const DISCORD_CHANNEL_KEYS = [
  "signUpChannelId",
  ...SEASON_CHANNEL_KEYS,
] as const;

export const TEST_MESSAGES = {
  signUpChannelId: { what: "sign-up", posts: "new sign-ups" },
  resultsChannelId: { what: "match results", posts: "match results" },
  tradesChannelId: { what: "trades", posts: "trades" },
  roundsChannelId: { what: "round matches", posts: "each round's matches" },
} as const satisfies Record<
  (typeof DISCORD_CHANNEL_KEYS)[number],
  { what: string; posts: string }
>;

export type DiscordChannelKey = keyof typeof TEST_MESSAGES;
