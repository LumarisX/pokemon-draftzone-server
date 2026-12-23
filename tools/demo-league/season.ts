import { Rng } from "../draft-sim/rng";
import {
  DEMO_RIVAL_TEAM,
  DEMO_TEAMS,
  DEMO_VIEWER_TEAM,
  DemoTeam,
} from "./league";

export const REGULAR_WEEKS = 7;
export const PLAYOFF_TEAMS = 4;
export const RIVALRY_WEEK = 5;
const LINEUP = 6;
const MAX_SEEDS = 20_000;

export type Side = "side1" | "side2";
export type DemoKo = {
  victim: { team: Side; pokemon: string };
  attacker: { team: Side; pokemon: string };
  indirect: boolean;
  note?: string;
};
export type DemoGame = {
  winner: Side;
  kos: DemoKo[];
  lineups: Record<Side, string[]>;
};
export type DemoMatch = {
  key: string;
  week: number;
  position: number;
  side1: string;
  side2: string;
  game: DemoGame;
};
export type DemoTrade = {
  key: string;
  week: number;
  from: { team: string; pokemon: string };
  to: { team: string; pokemon: string };
  approved: boolean;
};
export type DemoRow = {
  team: string;
  wins: number;
  losses: number;
  diff: number;
};
export type DemoSeason = {
  seed: number;
  regular: DemoMatch[];
  semifinals: DemoMatch[];
  final: DemoMatch;
  playoffSeeds: string[];
};

export const DEMO_TRADES: DemoTrade[] = [
  {
    key: "weavile-glimmora",
    week: 3,
    from: { team: "cinnabar-reds", pokemon: "weavile" },
    to: { team: "arizona-lycanrocs", pokemon: "glimmora" },
    approved: true,
  },
  {
    key: "azumarill-scizor",
    week: 5,
    from: { team: "minnesota-nidokings", pokemon: "azumarill" },
    to: { team: "minnesota-vileplume", pokemon: "scizor" },
    approved: true,
  },
  {
    key: "clefable-moltres",
    week: 6,
    from: { team: DEMO_VIEWER_TEAM, pokemon: "clefable" },
    to: { team: "indiana-poisons", pokemon: "moltres" },
    approved: false,
  },
];

const MOVES = new Map(
  DEMO_TEAMS.flatMap((team) =>
    team.picks.map(([id, , move]) => [id, move] as const),
  ),
);

export function rosterInWeek(team: DemoTeam, week: number): string[] {
  return DEMO_TRADES.filter(
    (trade) => trade.approved && trade.week <= week,
  ).reduce(
    (roster, { from, to }) => {
      const [sent, received] =
        from.team === team.key
          ? [from.pokemon, to.pokemon]
          : to.team === team.key
            ? [to.pokemon, from.pokemon]
            : [null, null];
      return sent === null
        ? roster
        : [...roster.filter((id) => id !== sent), received!];
    },
    team.picks.map(([id]) => id),
  );
}

function roundRobin(keys: string[]): [string, string][][] {
  const slots = [...keys];
  return Array.from({ length: keys.length - 1 }, (_, round) => {
    const pairs = Array.from({ length: slots.length / 2 }, (_, i) => {
      const pair: [string, string] = [slots[i], slots[slots.length - 1 - i]];
      return round % 2 ? ([pair[1], pair[0]] as [string, string]) : pair;
    });
    slots.splice(1, 0, slots.pop()!);
    return pairs;
  });
}

function chooseLineup(rng: Rng, roster: string[]): string[] {
  const favored = roster
    .map((id, order) => ({ id, benchScore: order + rng.between(0, 9) }))
    .sort((a, b) => a.benchScore - b.benchScore)
    .slice(0, LINEUP);
  return rng.shuffle(favored.map(({ id }) => id));
}

function playGame(
  rng: Rng,
  rosters: Record<Side, string[]>,
  side1Chance: number,
): DemoGame {
  const winner: Side = rng.chance(side1Chance) ? "side1" : "side2";
  const loser: Side = winner === "side1" ? "side2" : "side1";
  const lineups = {
    side1: chooseLineup(rng, rosters.side1),
    side2: chooseLineup(rng, rosters.side2),
  };
  const survivors = 1 + rng.int(3);
  const faints: Side[] = [
    ...rng.shuffle([
      ...Array<Side>(LINEUP - 1).fill(loser),
      ...Array<Side>(LINEUP - survivors).fill(winner),
    ]),
    loser,
  ];
  const alive = { side1: [...lineups.side1], side2: [...lineups.side2] };
  const active = { side1: alive.side1[0], side2: alive.side2[0] };
  const kos: DemoKo[] = faints.map((side) => {
    const other: Side = side === "side1" ? "side2" : "side1";
    if (!alive[other].includes(active[other]) || rng.chance(0.4))
      active[other] = rng.pick(alive[other]);
    if (!alive[side].includes(active[side]))
      active[side] = rng.pick(alive[side]);
    const victim = active[side];
    const attacker = active[other];
    alive[side] = alive[side].filter((id) => id !== victim);
    const indirect = rng.chance(0.12);
    return {
      victim: { team: side, pokemon: victim },
      attacker: { team: other, pokemon: attacker },
      indirect,
      ...(!indirect && rng.chance(0.6) ? { note: MOVES.get(attacker) } : {}),
    };
  });
  return { winner, kos, lineups };
}

export function gameDiff(game: DemoGame): number {
  const lost = (side: Side) =>
    game.kos.filter((ko) => ko.victim.team === side).length;
  return Math.abs(lost("side1") - lost("side2"));
}

export function winnerOf(match: DemoMatch): string {
  return match[match.game.winner];
}

function simulate(seed: number): DemoSeason | null {
  const rng = new Rng(seed);
  const teams = new Map(DEMO_TEAMS.map((team) => [team.key, team]));
  const strength = new Map(
    DEMO_TEAMS.map((team) => [
      team.key,
      rng.between(-1, 1) + (team.key === DEMO_VIEWER_TEAM ? 0.7 : 0),
    ]),
  );
  const schedule = roundRobin(rng.shuffle([...teams.keys()]));
  const rivalry = schedule[RIVALRY_WEEK - 1].find(
    (pair) => pair.includes(DEMO_VIEWER_TEAM) && pair.includes(DEMO_RIVAL_TEAM),
  );
  if (!rivalry) return null;

  const play = (
    key: string,
    week: number,
    position: number,
    [side1, side2]: [string, string],
  ): DemoMatch => ({
    key,
    week,
    position,
    side1,
    side2,
    game: playGame(
      rng,
      {
        side1: rosterInWeek(teams.get(side1)!, week),
        side2: rosterInWeek(teams.get(side2)!, week),
      },
      1 / (1 + Math.exp(strength.get(side2)! - strength.get(side1)!)),
    ),
  });

  const regular = schedule.flatMap((pairs, index) =>
    pairs.map((pair, position) =>
      play(`week-${index + 1}-${position + 1}`, index + 1, position, pair),
    ),
  );
  const playoffSeeds = tableAfter(regular, REGULAR_WEEKS)
    .slice(0, PLAYOFF_TEAMS)
    .map((row) => row.team);
  const [first, second, third, fourth] = playoffSeeds;
  const semifinals = [
    play("semifinal-1", REGULAR_WEEKS + 1, 0, [first, fourth]),
    play("semifinal-2", REGULAR_WEEKS + 1, 1, [second, third]),
  ];
  const final = play("final", REGULAR_WEEKS + 2, 0, [
    winnerOf(semifinals[0]),
    winnerOf(semifinals[1]),
  ]);
  return { seed, regular, semifinals, final, playoffSeeds };
}

export function tableAfter(regular: DemoMatch[], weeks: number): DemoRow[] {
  const rows = new Map(
    DEMO_TEAMS.map((team) => [
      team.key,
      { team: team.key, wins: 0, losses: 0, diff: 0 },
    ]),
  );
  for (const match of regular) {
    if (match.week > weeks) continue;
    const diff = gameDiff(match.game);
    for (const side of ["side1", "side2"] as const) {
      const row = rows.get(match[side])!;
      const won = match.game.winner === side;
      row[won ? "wins" : "losses"] += 1;
      row.diff += won ? diff : -diff;
    }
  }
  return [...rows.values()].sort((a, b) => b.wins - a.wins || b.diff - a.diff);
}

function noTies(rows: DemoRow[]): boolean {
  return rows.every(
    (row, index) =>
      !index ||
      rows[index - 1].wins !== row.wins ||
      rows[index - 1].diff !== row.diff,
  );
}

function goodStory(season: DemoSeason): boolean {
  const midway = tableAfter(season.regular, RIVALRY_WEEK - 1);
  const end = tableAfter(season.regular, REGULAR_WEEKS);
  const place = (rows: DemoRow[], team: string) =>
    rows.findIndex((row) => row.team === team) + 1;
  const viewerMidway = midway[place(midway, DEMO_VIEWER_TEAM) - 1];
  const viewerFinal = season.final[season.final.game.winner];
  return (
    viewerMidway.wins === 3 &&
    [2, 3].includes(place(midway, DEMO_VIEWER_TEAM)) &&
    place(midway, DEMO_RIVAL_TEAM) <= 4 &&
    place(end, DEMO_VIEWER_TEAM) === 2 &&
    end[0].wins < REGULAR_WEEKS &&
    end[end.length - 1].wins > 0 &&
    end[place(end, DEMO_RIVAL_TEAM) - 1].wins >= 3 &&
    noTies(end) &&
    viewerFinal === DEMO_VIEWER_TEAM
  );
}

export function demoSeason(): DemoSeason {
  for (let seed = 1; seed <= MAX_SEEDS; seed++) {
    const season = simulate(seed);
    if (season && goodStory(season)) return season;
  }
  throw new Error(`No season out of ${MAX_SEEDS} tells the demo's story`);
}
