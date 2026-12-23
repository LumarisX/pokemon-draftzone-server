import { Types } from "mongoose";
import {
  calculatePokemonStandings,
  calculateTeamStandings,
  calculateTeamScore,
  standingsCuts,
} from "./standings";

describe("calculateTeamStandings", () => {
  it("marks both teams as losses for double forfeits", async () => {
    const roundId = new Types.ObjectId();
    const team1Id = new Types.ObjectId();
    const team2Id = new Types.ObjectId();

    const team1 = {
      _id: team1Id,
      teamName: "Team One",
      logo: "",
      coach: {
        name: "Coach One",
      },
      primaryCoach: {
        name: "Coach One",
      },
    };

    const team2 = {
      _id: team2Id,
      teamName: "Team Two",
      logo: "",
      coach: {
        name: "Coach Two",
      },
      primaryCoach: {
        name: "Coach Two",
      },
    };

    const stage = {
      teams: [team1, team2],
    };

    const tournament = {
      diffMode: "pokemon",
      rounds: [{ _id: roundId }],
      forfeit: {
        gameDiff: 1,
        pokemonDiff: 6,
      },
    };

    const matchups = [
      {
        side1: {
          team: team1,
          score: 0,
        },
        side2: {
          team: team2,
          score: 0,
        },
        round: roundId,
        forfeit: true,
        winner: "draw",
        results: [],
      },
    ];

    const { teamStandings } = await calculateTeamStandings(
      matchups as any,
      stage as any,
      tournament as any,
      new Map(),
    );

    const teamOneStanding = teamStandings.find(
      (team) => team.name === "Team One",
    );
    const teamTwoStanding = teamStandings.find(
      (team) => team.name === "Team Two",
    );

    expect(teamOneStanding).toBeDefined();
    expect(teamTwoStanding).toBeDefined();

    expect(teamOneStanding?.wins).toBe(0);
    expect(teamTwoStanding?.wins).toBe(0);
    expect(teamOneStanding?.losses).toBe(1);
    expect(teamTwoStanding?.losses).toBe(1);

    expect(teamOneStanding?.results[0]).toMatchObject({
      outcome: "ff",
      score: -6,
    });
    expect(teamTwoStanding?.results[0]).toMatchObject({
      outcome: "ff",
      score: -6,
    });
    expect(teamOneStanding?.results[0]).not.toHaveProperty("for");
  });

  it("gives the known team a scheduled square when its opponent slot is unresolved", async () => {
    const roundId = new Types.ObjectId();
    const team1Id = new Types.ObjectId();

    const team1 = {
      _id: team1Id,
      teamName: "Team One",
      logo: "",
      coach: {
        name: "Coach One",
      },
      primaryCoach: {
        name: "Coach One",
      },
    };

    const stage = {
      teams: [team1],
    };

    const tournament = {
      diffMode: "pokemon",
      rounds: [{ _id: roundId }],
    };

    const matchups = [
      {
        side1: {
          team: team1,
          score: 0,
        },
        side2: {
          slot: { type: "winner", matchId: new Types.ObjectId().toString() },
        },
        round: roundId,
        results: [],
      },
    ];

    const { teamStandings } = await calculateTeamStandings(
      matchups as any,
      stage as any,
      tournament as any,
      new Map(),
    );

    const teamOneStanding = teamStandings.find(
      (team) => team.name === "Team One",
    );

    expect(teamOneStanding).toBeDefined();
    expect(teamOneStanding?.wins).toBe(0);
    expect(teamOneStanding?.losses).toBe(0);
    expect(teamOneStanding?.results[0]).toEqual({ outcome: "t", score: 0 });
  });
});

describe("calculateTeamStandings ranking", () => {
  const roundId = new Types.ObjectId();

  function team(name: string) {
    return {
      _id: new Types.ObjectId(),
      teamName: name,
      slug: name.toLowerCase(),
      primaryCoach: { name: `${name} coach` },
    };
  }

  function played(
    side1: ReturnType<typeof team>,
    side2: ReturnType<typeof team>,
    winner: "side1" | "side2" | "draw",
    games: [number, number],
    left: [number, number] = [0, 0],
  ) {
    return {
      side1: { team: side1, score: games[0] },
      side2: { team: side2, score: games[1] },
      round: roundId,
      winner,
      results: [
        {
          winner: winner === "draw" ? "draw" : winner,
          side1: { score: left[0] },
          side2: { score: left[1] },
        },
      ],
    };
  }

  it("records a draw and ranks by points", async () => {
    const a = team("A");
    const b = team("B");
    const c = team("C");

    const { teamStandings, rules } = await calculateTeamStandings(
      [played(a, b, "draw", [1, 1]), played(c, b, "side2", [0, 2])] as any,
      { teams: [a, b, c] } as any,
      { diffMode: "pokemon", rounds: [{ _id: roundId }] } as any,
      new Map(),
    );

    expect(rules.points).toEqual({ win: 3, draw: 1, loss: 0 });
    expect(teamStandings.map((row) => [row.name, row.points])).toEqual([
      ["B", 4],
      ["A", 1],
      ["C", 0],
    ]);
    expect(teamStandings[1]).toMatchObject({ wins: 0, draws: 1, losses: 0 });
    expect(teamStandings[1].results[0]).toEqual({
      outcome: "d",
      score: 0,
      opponent: { name: "B", teamSlug: "b" },
      for: 1,
      against: 1,
    });
  });

  it("tells each team who it plays in an unplayed round", async () => {
    const a = team("A");
    const b = team("B");

    const { teamStandings } = await calculateTeamStandings(
      [
        {
          slug: "a-v-b",
          side1: { team: a },
          side2: { team: b },
          round: roundId,
          results: [],
        },
      ] as any,
      { teams: [a, b] } as any,
      { diffMode: "pokemon", rounds: [{ _id: roundId }] } as any,
      new Map(),
    );

    expect(teamStandings.find((row) => row.name === "B")?.results[0]).toEqual(
      {
        outcome: "t",
        score: 0,
        matchupSlug: "a-v-b",
        opponent: { name: "A", teamSlug: "a" },
      },
    );
  });

  it("reports movement since the latest played round when asked", async () => {
    const week1 = new Types.ObjectId();
    const week2 = new Types.ObjectId();
    const a = team("A");
    const b = team("B");
    const c = team("C");
    const d = team("D");
    const inRound = (matchup: ReturnType<typeof played>, round: unknown) => ({
      ...matchup,
      round,
    });
    const matchups = [
      inRound(played(a, b, "side1", [2, 0], [4, 0]), week1),
      inRound(played(c, d, "side1", [2, 1], [1, 0]), week1),
      inRound(played(c, a, "side1", [2, 0], [5, 0]), week2),
      inRound(played(b, d, "side1", [2, 0], [1, 0]), week2),
    ];
    const tournament = {
      diffMode: "pokemon",
      rounds: [{ _id: week1 }, { _id: week2 }],
    } as any;

    const moved = await calculateTeamStandings(
      matchups as any,
      { teams: [a, b, c, d] } as any,
      tournament,
      new Map(),
      { movement: true },
    );
    const still = await calculateTeamStandings(
      matchups as any,
      { teams: [a, b, c, d] } as any,
      tournament,
      new Map(),
    );

    expect(
      moved.teamStandings.map((row) => [row.name, row.direction]),
    ).toEqual([
      ["C", 1],
      ["A", -1],
      ["B", 1],
      ["D", -1],
    ]);
    expect(still.teamStandings[0]).not.toHaveProperty("direction");
  });

  it("orders ties by the diff mode's differential first", async () => {
    const bigGames = team("BigGames");
    const bigPokemon = team("BigPokemon");
    const loser1 = team("Loser1");
    const loser2 = team("Loser2");
    const matchups = [
      played(bigGames, loser1, "side1", [3, 0], [1, 0]),
      played(bigPokemon, loser2, "side1", [2, 1], [6, 0]),
    ];
    const stage = {
      teams: [bigGames, bigPokemon, loser1, loser2],
    };
    const rounds = [{ _id: roundId }];

    const byPokemon = await calculateTeamStandings(
      matchups as any,
      stage as any,
      { diffMode: "pokemon", rounds } as any,
      new Map(),
    );
    const byGame = await calculateTeamStandings(
      matchups as any,
      stage as any,
      { diffMode: "game", rounds } as any,
      new Map(),
    );

    expect(byPokemon.teamStandings[0].name).toBe("BigPokemon");
    expect(byGame.teamStandings[0].name).toBe("BigGames");
  });

  it("follows the organizer's tiebreaker order over the diff mode", async () => {
    const bigGames = team("BigGames");
    const bigPokemon = team("BigPokemon");
    const loser1 = team("Loser1");
    const loser2 = team("Loser2");

    const { teamStandings } = await calculateTeamStandings(
      [
        played(bigGames, loser1, "side1", [3, 0], [1, 0]),
        played(bigPokemon, loser2, "side1", [2, 1], [6, 0]),
      ] as any,
      {
        teams: [bigGames, bigPokemon, loser1, loser2],
      } as any,
      {
        diffMode: "pokemon",
        rounds: [{ _id: roundId }],
        standingsRules: { tiebreakers: ["gameDiff"] },
      } as any,
      new Map(),
    );

    expect(teamStandings[0].name).toBe("BigGames");
  });
});

describe("standingsCuts", () => {
  const season = new Types.ObjectId();
  const other = new Types.ObjectId();
  const place = (sourceStage: Types.ObjectId, at: number) => ({
    kind: "place",
    sourceStage,
    place: at,
  });

  it("draws one line under the last place a later stage takes", () => {
    expect(
      standingsCuts(season.toString(), [
        { name: "Regular Season", entrants: [] },
        {
          name: "Playoffs",
          entrants: [1, 2, 3, 4].map((at) => place(season, at)),
        },
      ]),
    ).toEqual([{ after: 4, label: "Playoffs" }]);
  });

  it("draws a line per later stage and ignores other sources", () => {
    expect(
      standingsCuts(season.toString(), [
        { name: "Winners", entrants: [place(season, 1), place(season, 2)] },
        {
          name: "Wildcard",
          entrants: [place(season, 3), place(season, 4), place(other, 1)],
        },
      ]),
    ).toEqual([
      { after: 2, label: "Winners" },
      { after: 4, label: "Wildcard" },
    ]);
  });

  it("draws nothing when no later stage seeds from it", () => {
    expect(
      standingsCuts(season.toString(), [
        { name: "Playoffs", entrants: [{ kind: "team" }] },
      ]),
    ).toEqual([]);
  });
});

describe("calculateTeamScore", () => {
  it("marks a team as a loss for double forfeits", async () => {
    const roundId = new Types.ObjectId();
    const team1Id = new Types.ObjectId();
    const team2Id = new Types.ObjectId();

    const team1 = {
      _id: team1Id,
      teamName: "Team One",
      logo: "",
      coach: {
        name: "Coach One",
      },
      primaryCoach: {
        name: "Coach One",
      },
    };

    const team2 = {
      _id: team2Id,
      teamName: "Team Two",
      logo: "",
      coach: {
        name: "Coach Two",
      },
      primaryCoach: {
        name: "Coach Two",
      },
    };

    const matchups = [
      {
        side1: {
          team: team1,
          score: 0,
        },
        side2: {
          team: team2,
          score: 0,
        },
        round: roundId,
        forfeit: true,
        winner: "draw",
        results: [],
      },
    ];

    const teamScore = await calculateTeamScore(
      matchups as any,
      [{ _id: roundId }] as any,
      team1 as any,
      { diffMode: "pokemon", forfeit: { gameDiff: 1, pokemonDiff: 6 } },
    );

    expect(teamScore.wins).toBe(0);
    expect(teamScore.losses).toBe(1);
    expect(teamScore.unplayed).toBe(0);
    expect(teamScore.pokemonDiff).toBe(-6);
    expect(teamScore.gameDiff).toBe(-1);
    expect(teamScore.results[0]).toEqual({ outcome: "ff", score: -6 });
  });
});

describe("calculatePokemonStandings", () => {
  const rounds = [{ _id: new Types.ObjectId() }, { _id: new Types.ObjectId() }];
  const team = (name: string) => ({
    _id: new Types.ObjectId(),
    teamName: name,
    slug: name.toLowerCase(),
  });
  const home = team("Home");
  const away = team("Away");
  const game = (
    homeMons: [string, object][],
    awayMons: [string, object][] = [],
  ) => ({
    side1: { pokemon: new Map(homeMons) },
    side2: { pokemon: new Map(awayMons) },
  });
  const matchups = [
    {
      slug: "m1",
      round: rounds[1]._id,
      side1: { team: home },
      side2: { team: away },
      results: [
        game([
          ["pikachu", { status: "fainted", kills: { direct: 2 } }],
          ["eevee", {}],
        ]),
        game([["pikachu", { status: "brought", kills: { indirect: 1 } }]]),
      ],
    },
  ];

  it("splits each Pokémon's games, KOs and faints by round when given rounds", async () => {
    const standings = await calculatePokemonStandings(
      matchups as any,
      undefined,
      rounds as any,
    );
    const pikachu = standings.find((row) => row.id === "pikachu");
    expect(pikachu?.record).toEqual({
      brought: 2,
      kills: 3,
      deaths: 1,
      diff: 2,
    });
    expect(pikachu?.rounds).toEqual([
      null,
      { games: 2, kills: 3, deaths: 1, matchupSlug: "m1", opponent: "Away" },
    ]);
    expect(standings.find((row) => row.id === "eevee")?.rounds).toEqual([
      null,
      null,
    ]);
  });

  it("leaves rounds off when none are given", async () => {
    const standings = await calculatePokemonStandings(matchups as any);
    expect(standings.every((row) => row.rounds === undefined)).toBe(true);
  });
});
