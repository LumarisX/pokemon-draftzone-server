import "reflect-metadata";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { AppCacheModule } from "@core/cache/app-cache.module";
import { DatabaseModule } from "@core/database/database.module";
import { describeMongoUri, buildMongoUri } from "@core/database/mongo-uri";
import { getName } from "@modules/data/domain/pokedex";
import { DraftRepository, PopulatedTournament } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PowerRankingCoreModule } from "@modules/power-ranking/power-ranking-core.module";
import {
  crowdFor,
  GradeEvent,
  gradesAt,
  preseasonCutoff,
} from "@modules/power-ranking/power-ranking.domain";
import { PowerRankingRepository } from "@modules/power-ranking/power-ranking.repository";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import {
  Correlation,
  correlations,
  MetricsTeam,
  normalizedCrowd,
  pokemonRow,
  pokemonRows,
  POKEMON_COLUMNS,
  raterScales,
  TeamResult,
  teamRow,
  TEAM_COLUMNS,
  toCsv,
} from "@modules/power-ranking/ranking-metrics";
import { getRosterByRound } from "@modules/stage/domain/roster";
import { StageRepository } from "@modules/stage/stage.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { tierListScorer } from "@modules/tier-list/tier-list.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { computeTournamentOutcomes } from "@modules/tournament/sub-modules/hosted-tournament/tournament-outcomes";
import { INestApplicationContext, Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { getConnectionToken, MongooseModule } from "@nestjs/mongoose";
import { ThrottlerModule } from "@nestjs/throttler";
import { Connection, Types } from "mongoose";

type Options = {
  sources: string[];
  all: boolean;
  cutoffs: string[];
  prod: boolean;
  out: string;
};

type Tools = {
  connection: Connection;
  repo: PowerRankingRepository;
  preseason: PreseasonService;
  draftRepo: DraftRepository;
  tournamentRepo: HostedTournamentRepository;
  stageRepo: StageRepository;
  teamRepo: TeamRepository;
  matchupRepo: LeagueMatchupRepository;
};

function parseArgs(argv: string[]): Options {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const [key, inline] = arg.slice(2).split("=");
    if (inline !== undefined) values.set(key, inline);
    else if (argv[i + 1] && !argv[i + 1].startsWith("--"))
      values.set(key, argv[++i]);
    else flags.add(key);
  }
  const list = (value: string | undefined) =>
    (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return {
    sources: list(values.get("source")),
    all: flags.has("all"),
    cutoffs: list(values.get("cutoff") ?? "preseason"),
    prod: flags.has("prod"),
    out: values.get("out") ?? join("reports", "ranking-metrics", stamp),
  };
}

function prepareEnvironment(options: Options): void {
  process.env.PDZ_DATABASE = options.prod ? "prod" : "local";
  process.env.DISCORD_DISABLED = "true";
  process.env.DISCORD_TOKEN = "";
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const uri = buildMongoUri(configService);
        console.log(`Reading from ${describeMongoUri(uri)}`);
        return { uri, autoIndex: false, autoCreate: false };
      },
    }),
    DatabaseModule,
    AppCacheModule,
    EventEmitterModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    PowerRankingCoreModule,
  ],
})
class MetricsModule {}

function tools(app: INestApplicationContext): Tools {
  const get = <T>(token: new (...args: never[]) => T) =>
    app.get(token, { strict: false });
  return {
    connection: app.get<Connection>(getConnectionToken(), { strict: false }),
    repo: get(PowerRankingRepository),
    preseason: get(PreseasonService),
    draftRepo: get(DraftRepository),
    tournamentRepo: get(HostedTournamentRepository),
    stageRepo: get(StageRepository),
    teamRepo: get(TeamRepository),
    matchupRepo: get(LeagueMatchupRepository),
  };
}

async function sourcesFor(options: Options, t: Tools): Promise<string[]> {
  if (!options.all) return options.sources;
  const ids = await t.connection
    .collection("rankingballots")
    .distinct("tournament");
  const sources = await Promise.all(
    ids.map(async (id: Types.ObjectId) => {
      const tournament = await t.tournamentRepo.findById(id);
      return `${tournament.leagueSlug}/${tournament.slug}`;
    }),
  );
  return [...new Set([...options.sources, ...sources])];
}

async function firstResultAt(
  t: Tools,
  tournament: PopulatedTournament,
): Promise<Date | null> {
  const stages = await t.stageRepo.findAllByTournament(tournament.id);
  return t.matchupRepo.firstResultAt(stages.map((stage) => stage._id));
}

async function resolveCutoff(
  t: Tools,
  tournament: PopulatedTournament,
  label: string,
): Promise<Date | null> {
  if (label === "now") return new Date();
  if (label === "first-result") {
    const first = await firstResultAt(t, tournament);
    return first ? new Date(first.getTime() - 1) : null;
  }
  if (label === "preseason") {
    const stored = await t.repo.findSnapshot(tournament.id, "preseason");
    if (stored) return stored.cutoff;
    const first = tournament.rounds[0]?.matchDeadline
      ? null
      : await firstResultAt(t, tournament);
    const cutoff = preseasonCutoff(tournament.rounds, first);
    return cutoff && cutoff.getTime() <= Date.now() ? cutoff : null;
  }
  const date = new Date(label);
  if (Number.isNaN(date.getTime()))
    throw new Error(
      `--cutoff takes preseason, first-result, now or an ISO date, not "${label}"`,
    );
  return date;
}

async function seasonResults(
  t: Tools,
  tournament: PopulatedTournament,
): Promise<Map<string, TeamResult>> {
  const { standings, outcomes } = await computeTournamentOutcomes(
    { stageRepo: t.stageRepo, teamRepo: t.teamRepo, matchupRepo: t.matchupRepo },
    tournament,
  );
  const outcomeOf = new Map(outcomes);
  return new Map(
    standings.map((row) => {
      const outcome = outcomeOf.get(row.id);
      return [
        row.id,
        {
          wins: row.wins,
          losses: row.losses,
          draws: row.draws,
          place: outcome?.placement ?? null,
          of: outcome?.of ?? null,
          champion: outcome?.champion ?? false,
        },
      ];
    }),
  );
}

const EMPTY_RESULT: TeamResult = {
  wins: 0,
  losses: 0,
  draws: 0,
  place: null,
  of: null,
  champion: false,
};

async function exportTournament(
  t: Tools,
  source: string,
  cutoffs: string[],
  raterEvents: (account: string) => Promise<GradeEvent[]>,
): Promise<MetricsTeam[]> {
  const [leagueSlug, tournamentSlug] = source.split("/");
  const tournament = await t.draftRepo.findTournament(leagueSlug, tournamentSlug);
  const field = await t.preseason.field(tournament);
  const poolNames = new Map(field.pools.map((pool) => [pool.id, pool.name]));
  const teamIds = [...field.teams.keys()];
  const results = await seasonResults(t, tournament);
  const scorer = tierListScorer(tournament.tierList);
  const species = tournament.tierList.ruleset.species;
  const completed = !!tournament.completedAt;

  const rosters = new Map(
    [...field.teams].map(([id, team]) => [
      id,
      getRosterByRound(team, field.context, 0).map((pokemon) => {
        const specie = species.get(pokemon.id);
        return {
          id: pokemon.id,
          name: getName(pokemon.id) || pokemon.id,
          scores: specie ? scorer(specie) : null,
        };
      }),
    ]),
  );

  const rows: MetricsTeam[] = [];
  for (const label of cutoffs) {
    const cutoffAt = await resolveCutoff(t, tournament, label);
    if (!cutoffAt) {
      console.warn(`  ${source}: no ${label} cutoff yet, skipped`);
      continue;
    }
    const grades = gradesAt(await t.repo.findEventsUntil(tournament.id, cutoffAt), cutoffAt);
    const accounts = [...new Set(grades.map((grade) => grade.account))];
    const history = gradesAt(
      (await Promise.all(accounts.map(raterEvents))).flat(),
      cutoffAt,
    );
    const normalized = normalizedCrowd(teamIds, grades, raterScales(history));
    const crowd = new Map(crowdFor(teamIds, grades).map((row) => [row.team, row]));

    for (const [id, team] of field.teams)
      rows.push({
        tournament: source,
        cutoff: label,
        cutoffAt,
        pool: poolNames.get(team.draftId!.toString()) ?? "",
        teamId: id,
        team: team.teamName,
        coachId: team.primaryCoach?._id?.toString() ?? null,
        coach: team.primaryCoach?.name ?? null,
        roster: rosters.get(id) ?? [],
        crowd: crowd.get(id)!,
        normalized: normalized.get(id) ?? { mean: null, raters: 0 },
        result: results.get(id) ?? EMPTY_RESULT,
        completed,
      });
    console.log(
      `  ${source} @ ${label} (${cutoffAt.toISOString()}): ${accounts.length} raters, ${grades.length} grades`,
    );
  }
  return rows;
}

function summary(options: Options, teams: MetricsTeam[], found: Correlation[]): string {
  const lines = [
    "# Power ranking metrics",
    "",
    `Database: ${options.prod ? "production" : "local"}  `,
    `Generated: ${new Date().toISOString()}  `,
    `Cutoffs: ${options.cutoffs.join(", ")}`,
    "",
    "Spearman rank correlation, teams with at least 5 counted grades.",
    "",
    "| Tournament | Cutoff | Comparison | rho | Teams |",
    "| --- | --- | --- | --- | --- |",
    ...found.map(
      (entry) =>
        `| ${entry.tournament} | ${entry.cutoff} | ${entry.label} | ${
          entry.rho === null ? "–" : entry.rho.toFixed(3)
        } | ${entry.teams} |`,
    ),
    "",
    `Teams exported: ${teams.length}`,
  ];
  return lines.join("\n") + "\n";
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!options.sources.length && !options.all)
    throw new Error(
      "Pass --source league/tournament (comma-separated for several) or --all",
    );
  prepareEnvironment(options);

  const app = await NestFactory.createApplicationContext(MetricsModule, {
    logger: ["error", "warn"],
  });
  try {
    const t = tools(app);
    const cache = new Map<string, Promise<GradeEvent[]>>();
    const raterEvents = (account: string) => {
      if (!cache.has(account))
        cache.set(account, t.repo.findEventsByAccount(account));
      return cache.get(account)!;
    };

    const teams: MetricsTeam[] = [];
    for (const source of await sourcesFor(options, t))
      teams.push(...(await exportTournament(t, source, options.cutoffs, raterEvents)));

    const found = correlations(teams);
    mkdirSync(options.out, { recursive: true });
    writeFileSync(join(options.out, "teams.csv"), toCsv(TEAM_COLUMNS, teams.map(teamRow)));
    writeFileSync(
      join(options.out, "pokemon.csv"),
      toCsv(POKEMON_COLUMNS, pokemonRows(teams).map(pokemonRow)),
    );
    const report = summary(options, teams, found);
    writeFileSync(join(options.out, "summary.md"), report);
    console.log(`\n${report}`);
    console.log(`Wrote ${options.out}`);
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
