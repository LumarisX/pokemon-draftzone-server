export function playedInGame(
  status: string | null | undefined,
  kos = 0,
): boolean {
  return status === "survived" || status === "fainted" || kos > 0;
}
