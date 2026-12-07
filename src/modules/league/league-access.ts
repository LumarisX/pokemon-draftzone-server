export type LeagueRole = "owner" | "organizer";

export type LeagueMembers = {
  owner: string;
  organizers?: readonly { sub: string }[];
};

export function leagueRole(
  league: LeagueMembers,
  sub: string | undefined,
): LeagueRole | null {
  if (!sub) return null;
  if (league.owner === sub) return "owner";
  return league.organizers?.some((organizer) => organizer.sub === sub)
    ? "organizer"
    : null;
}
