export type LeagueRole = "owner" | "organizer";

export type LeagueMembers = {
  owner: string;
  ownerName?: string | null;
  organizers?: readonly { sub: string; name: string }[];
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

export function organizerName(
  league: LeagueMembers,
  sub: string,
): string | null {
  if (sub === league.owner) return league.ownerName ?? null;
  return (
    league.organizers?.find((organizer) => organizer.sub === sub)?.name ?? null
  );
}
