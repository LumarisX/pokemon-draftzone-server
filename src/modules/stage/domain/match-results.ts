import { KoRef, copyKos, koCountsFor, koPokemon } from "@modules/matchup/domain/kos";
import {
  LeagueMatchupSide,
  MATCH_SIDES,
  MatchResultEntity,
  MatchSideResultEntity,
  PokemonResultStatsEntity,
} from "@modules/matchup/sub-modules/league-matchup/league-matchup.schema";

function sideWithKoCounts(
  side: MatchSideResultEntity,
  team: LeagueMatchupSide,
  result: MatchResultEntity,
): MatchSideResultEntity {
  const kos = result.kos ?? [];
  return {
    score: side.score,
    pokemon: new Map(
      [...side.pokemon].map(([id, stats]): [string, PokemonResultStatsEntity] => [
        id,
        { status: stats.status, kills: koCountsFor(kos, team, id) },
      ]),
    ),
  };
}

export function withKoCounts(result: MatchResultEntity): MatchResultEntity {
  if (!result.kos) return result;
  return {
    ...result,
    side1: sideWithKoCounts(result.side1, "side1", result),
    side2: sideWithKoCounts(result.side2, "side2", result),
  };
}

export function koOutsideGame(
  result: MatchResultEntity,
): KoRef<LeagueMatchupSide> | null {
  return (
    koPokemon(result.kos ?? []).find(
      (ref) => !result[ref.team].pokemon.has(ref.pokemon),
    ) ?? null
  );
}

function statsSignature(result: MatchResultEntity): string {
  return MATCH_SIDES.flatMap((team) =>
    [...result[team].pokemon].map(([id, stats]) =>
      [
        team,
        id,
        stats.kills?.direct ?? 0,
        stats.kills?.indirect ?? 0,
        stats.kills?.teammate ?? 0,
        stats.status,
      ].join(":"),
    ),
  )
    .sort()
    .join("|");
}

export function keepUnchangedKos(
  results: MatchResultEntity[],
  previous: readonly MatchResultEntity[] = [],
): MatchResultEntity[] {
  return results.map((result, index) => {
    const before = previous[index];
    if (result.kos || !before?.kos) return result;
    if (statsSignature(result) !== statsSignature(before)) return result;
    return { ...result, kos: copyKos(before.kos) };
  });
}

export function copyMatchResult(result: MatchResultEntity): MatchResultEntity {
  return {
    replay: result.replay,
    winner: result.winner,
    side1: { score: result.side1.score, pokemon: new Map(result.side1.pokemon) },
    side2: { score: result.side2.score, pokemon: new Map(result.side2.pokemon) },
    ...(result.kos ? { kos: copyKos(result.kos) } : {}),
  };
}
