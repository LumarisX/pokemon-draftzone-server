import { Ko, KoRef, koCountsFor } from "@modules/matchup/domain/kos";
import { playedInGame } from "@modules/matchup/domain/played";
import {
  MatchWinner,
  PokemonResultStatus,
} from "./external-matchup-match.schema";

export interface PokemonMatchStat {
  indirect?: number;
  kills?: number;
  teammate?: number;
  deaths?: number;
  brought?: number;
  status?: PokemonResultStatus;
}

export interface TeamMatchStat {
  stats: [string, PokemonMatchStat][];
  score: number;
}

export function normalizePokemonMatchStat(
  stat: PokemonMatchStat,
): PokemonMatchStat {
  const status =
    stat.status ??
    (stat.deaths
      ? "fainted"
      : stat.brought || stat.kills || stat.indirect || stat.teammate
        ? "survived"
        : undefined);
  const played = playedInGame(status);

  return {
    kills: stat.kills ?? 0,
    indirect: stat.indirect ?? 0,
    teammate: stat.teammate ?? 0,
    brought: played ? 1 : 0,
    deaths: status === "fainted" ? 1 : 0,
    status,
  };
}

export type MatchPokemonRef = KoRef<MatchWinner>;

export type MatchKo = Ko<MatchWinner>;

export function teamWithKoCounts(
  team: TeamMatchStat,
  side: MatchWinner,
  kos: readonly MatchKo[],
): TeamMatchStat {
  return {
    score: team.score,
    stats: team.stats.map(([pokemonId, stat]) => {
      const counts = koCountsFor(kos, side, pokemonId);
      return [
        pokemonId,
        normalizePokemonMatchStat({
          ...stat,
          kills: counts.direct,
          indirect: counts.indirect,
          teammate: counts.teammate,
        }),
      ];
    }),
  };
}

function statsSignature(team?: TeamMatchStat): string {
  return (team?.stats ?? [])
    .map(([pokemonId, stat]) =>
      [
        pokemonId,
        stat.kills ?? 0,
        stat.indirect ?? 0,
        stat.teammate ?? 0,
        stat.status ?? "",
      ].join(":"),
    )
    .sort()
    .join("|");
}

export class ExternalMatch {
  winner?: MatchWinner;
  replay?: string;
  aTeam: TeamMatchStat;
  bTeam?: TeamMatchStat;
  kos?: MatchKo[];

  constructor(props: {
    winner?: MatchWinner;
    replay?: string;
    aTeam: TeamMatchStat;
    bTeam?: TeamMatchStat;
    kos?: MatchKo[];
  }) {
    this.winner = props.winner;
    this.replay = props.replay;
    this.aTeam = props.aTeam;
    this.bTeam = props.bTeam;
    this.kos = props.kos;
  }

  withKoCounts(): ExternalMatch {
    if (!this.kos) return this;
    return new ExternalMatch({
      winner: this.winner,
      replay: this.replay,
      aTeam: teamWithKoCounts(this.aTeam, "a", this.kos),
      bTeam: this.bTeam ? teamWithKoCounts(this.bTeam, "b", this.kos) : undefined,
      kos: this.kos,
    });
  }
}

export function keepUnchangedKos(
  match: ExternalMatch,
  previous?: ExternalMatch,
): ExternalMatch {
  if (match.kos || !previous?.kos) return match;
  const unchanged =
    statsSignature(match.aTeam) === statsSignature(previous.aTeam) &&
    statsSignature(match.bTeam) === statsSignature(previous.bTeam);
  if (!unchanged) return match;
  return new ExternalMatch({
    winner: match.winner,
    replay: match.replay,
    aTeam: match.aTeam,
    bTeam: match.bTeam,
    kos: previous.kos,
  });
}
