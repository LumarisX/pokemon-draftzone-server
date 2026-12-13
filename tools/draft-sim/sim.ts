import { createWriteStream, mkdirSync, writeFileSync } from "fs";
import { MongoClient } from "mongodb";
import { join } from "path";
import {
  ORDER_PROGRESSIONS,
  OrderProgression,
} from "../../src/modules/draft/domain/progression";
import { Actor, EventStream, Recorder } from "./api";
import { LocalIssuer, SIM_AUDIENCE } from "./auth";
import { CoachBot, OrganizerBot, Personality, SimContext, View } from "./bots";
import { Checker, Rules, slotOwner, Snapshot, takeSnapshot, turnsThrough } from "./check";
import { SPENDING_STYLES, SpendingStyle } from "./plan";
import { Rng } from "./rng";
import { seedWorld, SimBank, SimWorld } from "./seed";
import { SimServer } from "./server";

type Options = {
  seed: number;
  source: string;
  sourceDatabase: string;
  database: string;
  teams: number;
  coCoaches: number;
  rounds?: number;
  points?: number;
  timer: number;
  scale: number;
  restarts: number;
  chaos: number;
  minutes: number;
  port: number;
  removals: boolean;
  pause: number;
  pauseAfter: number;
  bank?: SimBank;
  order: OrderProgression;
  keep: boolean;
};

function parseOrder(value: string | undefined): OrderProgression {
  if (!value) return "snake";
  if (!(ORDER_PROGRESSIONS as readonly string[]).includes(value))
    throw new Error(`--order needs one of ${ORDER_PROGRESSIONS.join(", ")}`);
  return value as OrderProgression;
}

function parseBank(value: string | undefined): SimBank | undefined {
  if (!value) return undefined;
  const [start, perPick, turnLimit] = value.split(",").map(Number);
  if (!(start >= 60)) throw new Error("--bank needs START[,PERPICK[,TURNLIMIT]] in seconds, START at least 60");
  return {
    start,
    perPick: perPick > 0 ? perPick : 0,
    ...(turnLimit >= 60 ? { turnLimit } : {}),
  };
}

const SERVER_ROOT = join(__dirname, "..", "..");
const LOCAL_MONGO = "mongodb://127.0.0.1:27017/?directConnection=true";

function parseArgs(argv: string[]): Options {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const [key, inline] = arg.slice(2).split("=");
    if (inline !== undefined) values.set(key, inline);
    else if (argv[i + 1] && !argv[i + 1].startsWith("--")) values.set(key, argv[++i]);
    else flags.add(key);
  }
  const number = (key: string, fallback: number) =>
    values.has(key) ? Number(values.get(key)) : fallback;
  return {
    seed: number("seed", Math.floor(Math.random() * 1_000_000)),
    source: values.get("source") ?? "pdbl/s3-singles",
    sourceDatabase: values.get("from-db") ?? "draftzone_dev",
    database: values.get("db") ?? "draftzone_sim",
    teams: number("teams", 16),
    coCoaches: number("cocoaches", 3),
    rounds: values.has("rounds") ? Number(values.get("rounds")) : undefined,
    points: values.has("points") ? Number(values.get("points")) : undefined,
    timer: number("timer", 300),
    scale: number("scale", 0.03),
    restarts: number("restarts", 2),
    chaos: number("chaos", 1),
    minutes: number("minutes", 25),
    port: number("port", 3871),
    removals: flags.has("removals"),
    pause: number("pause", 0),
    pauseAfter: number("pause-after", 4),
    bank: parseBank(values.get("bank")),
    order: parseOrder(values.get("order")),
    keep: flags.has("keep"),
  };
}

function log(message: string): void {
  console.log(`[sim ${new Date().toISOString().slice(11, 19)}] ${message}`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function assignPersonalities(rng: Rng, count: number): Personality[] {
  const weights: [Personality, number][] = [
    ["prompt", 4],
    ["steady", 3],
    ["slow", 2],
    ["afk", 2],
    ["queuer", 3],
    ["chaotic", 2],
  ];
  const deck: Personality[] = [];
  while (deck.length < count)
    for (const [personality, weight] of weights)
      for (let i = 0; i < weight; i++) deck.push(personality);
  return rng.shuffle(deck.slice(0, Math.max(count, deck.length))).slice(0, count);
}

function assignStyles(rng: Rng, count: number): SpendingStyle[] {
  const deck: SpendingStyle[] = [];
  while (deck.length < count)
    for (const [style, weight] of SPENDING_STYLES)
      for (let i = 0; i < weight; i++) deck.push(style);
  return rng.shuffle(deck).slice(0, count);
}

function toView(details: any, teamCount: number): View {
  const rosters = new Map<string, { pokemonId: string; addons?: string[] }[]>();
  for (const team of details.teams ?? [])
    rosters.set(
      String(team.id),
      (team.draft ?? []).map((pick: any) => ({
        pokemonId: pick.id,
        addons: pick.capt?.tera ? ["Tera Captain"] : undefined,
      })),
    );
  const current = details.currentPick ?? { round: 0, position: 0 };
  return {
    at: Date.now(),
    status: details.status,
    counter: current.round * teamCount + current.position,
    skipTime: details.skipTime ? new Date(details.skipTime).getTime() : null,
    noTimer: details.noTimer === true,
    canDraft: (details.canDraft ?? []).map(String),
    teamOrder: (details.teamOrder ?? []).map(String),
    rosters,
  };
}

async function connect(): Promise<MongoClient> {
  const client = new MongoClient(LOCAL_MONGO, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
  } catch {
    throw new Error(
      "The local database is not reachable. Start Docker Desktop, then run: docker start pdz-mongo",
    );
  }
  const hello = await client.db("admin").command({ hello: 1 });
  if (!hello.setName)
    throw new Error(
      "The local database is not a replica set, so transactions fail. Run scripts/refresh-dev-database.ts once to convert pdz-mongo.",
    );
  return client;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const rng = new Rng(options.seed);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const reportDir = join(SERVER_ROOT, "reports", "draft-sim", `${stamp}-seed${options.seed}`);
  mkdirSync(reportDir, { recursive: true });
  log(`seed ${options.seed}; report in ${reportDir}`);

  const MINUTE_MS = 60_000;
  const pauseStart =
    Math.ceil((Date.now() + options.pauseAfter * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  const pause =
    options.pause > 0
      ? {
          start: new Date(pauseStart),
          end: new Date(pauseStart + options.pause * MINUTE_MS),
        }
      : undefined;

  const client = await connect();
  const world: SimWorld = await seedWorld(client, {
    pause,
    bank: options.bank,
    orderProgression: options.order,
    sourceDatabase: options.sourceDatabase,
    targetDatabase: options.database,
    source: options.source,
    teamCount: options.teams,
    coCoachTeams: options.coCoaches,
    timerLength: options.timer,
    rounds: options.rounds,
    points: options.points,
    allowRemovals: options.removals,
    rng: rng.fork(),
  });
  log(
    `seeded ${options.database} from ${options.source}: ${world.teams.length} teams, ${world.rounds} rounds (min ${world.minPicks}), ${world.pointTotal ?? "no"} points, ${world.pokemon.length} Pokémon`,
  );

  const issuer = new LocalIssuer();
  await issuer.start();
  const recorder = new Recorder(createWriteStream(join(reportDir, "calls.jsonl")));
  const server = new SimServer({
    port: options.port,
    mongoUri: `mongodb://127.0.0.1:27017/${options.database}?directConnection=true`,
    issuer: issuer.issuer,
    audience: SIM_AUDIENCE,
    clockScale: options.scale,
    logFile: join(reportDir, "server.log"),
  });
  log("starting the API (ts-node, this takes a while)...");
  const bootMs = await server.start();
  let serverUpSince: number | null = Date.now();
  log(`API up on ${server.baseUrl} after ${(bootMs / 1000).toFixed(1)}s`);

  const baseUrl = () => server.baseUrl;
  let ipCounter = 10;
  const actor = (name: string, sub: string | null) =>
    new Actor(name, sub, sub ? issuer.mint(sub) : null, `10.77.0.${ipCounter++}`, baseUrl, recorder);
  const organizer = actor("organizer", world.organizerSub);
  const viewer = actor("viewer", null);

  const rules = new Rules(world);
  const checker = new Checker(rules, world);
  const poolPath = `/leagues/${world.leagueSlug}/tournaments/${world.tournamentSlug}/pools/${world.poolSlug}`;
  const streamPath = `/leagues/${world.leagueSlug}/tournaments/${world.tournamentSlug}/draft-events`;
  const turnSeconds =
    Math.max(
      60,
      options.bank
        ? Math.min(options.bank.start, options.bank.turnLimit ?? Infinity)
        : world.timerLength,
    ) * options.scale;

  let view: View | null = null;
  let snapshot: Snapshot | null = null;
  let finishedByOrganizer = false;
  const organizerTouched = new Set<string>();
  const organizerGrants = new Map<string, number>();
  const highWater = new Map<string, number>();
  const stats = new Map<string, number>();

  const context: SimContext = {
    world,
    rules,
    recorder,
    checker,
    poolPath,
    view: () => view,
    snapshot: () => snapshot,
    serverUp: () => serverUpSince !== null,
    organizerTouched,
    organizerGrants,
    markFinished: () => {
      finishedByOrganizer = true;
    },
    turnSeconds,
    stats,
  };

  const personalities = assignPersonalities(rng, world.teams.length);
  const styles = assignStyles(rng, world.teams.length);
  const bots = world.teams.map(
    (team, index) =>
      new CoachBot(
        team,
        personalities[index],
        styles[index],
        team.subs.map((sub) => actor(sub.replace("sim|", ""), sub)),
        rng.fork(),
        context,
      ),
  );
  const organizerBot = new OrganizerBot(organizer, rng.fork(), context, options.chaos);
  log(
    `personalities: ${Object.entries(
      personalities.reduce<Record<string, number>>((acc, p) => ({ ...acc, [p]: (acc[p] ?? 0) + 1 }), {}),
    )
      .map(([p, c]) => `${p} ${c}`)
      .join(", ")}; styles: ${styles.join(", ")}`,
  );

  const streams = [
    new EventStream("viewer", () => `${baseUrl()}${streamPath}`, () => viewer.headers()),
    new EventStream("organizer", () => `${baseUrl()}${streamPath}`, () => organizer.headers()),
  ];
  const skipLateness: number[] = [];
  const deadlines: number[] = [];
  const noteDeadline = (deadline: number) => {
    if (deadlines[deadlines.length - 1] !== deadline) deadlines.push(deadline);
  };
  const PAUSE_GRACE_MS = 2000;
  const inPause = (at: number) =>
    !!pause &&
    at >= pause.start.getTime() + PAUSE_GRACE_MS &&
    at < pause.end.getTime();
  let skipsInPause = 0;
  streams[0].onEvent((event) => {
    if (event.type !== "league.draft.skip") return;
    const due = deadlines.filter((deadline) => deadline <= event.at);
    if (due.length) skipLateness.push(event.at - due[due.length - 1]);
    if (inPause(event.at)) {
      skipsInPause += 1;
      checker.flagExternal(
        "pause-no-skip",
        `a team was skipped at ${new Date(event.at).toISOString().slice(11, 19)}, inside pause hours`,
      );
    }
  });
  for (const stream of streams) stream.start();

  const refreshView = async () => {
    if (serverUpSince === null) return;
    const result = await organizer.call("details", "GET", poolPath);
    if (!result.ok) return;
    view = toView(result.body, world.teams.length);
    if (view.skipTime) noteDeadline(view.skipTime);
    if (pause && view.skipTime && inPause(Date.now()) && view.skipTime < pause.end.getTime())
      checker.flagExternal(
        "pause-deadline",
        `a deadline of ${new Date(view.skipTime).toISOString().slice(11, 19)} was set inside pause hours`,
      );
  };

  const coach1 = actor("probe-coach", world.teams[0].subs[0]);
  const forbidden = await coach1.call("probe:coach-plays", "POST", `${poolPath}/state`, { state: "play" });
  if (forbidden.ok)
    checker.flagExternal("organizer-only", "a coach was allowed to start the draft");

  await refreshView();
  for (const bot of bots) if (view) await bot.queueBeforeStart(view);
  await delay(500);

  log("starting the draft");
  const started = await organizer.call("state:play", "POST", `${poolPath}/state`, { state: "play" });
  if (!started.ok) throw new Error(`Could not start the draft: ${started.status} ${JSON.stringify(started.body)}`);
  await refreshView();
  const order = (view as View | null)?.teamOrder ?? [];
  if (new Set(order).size !== world.teams.length || !world.teams.every((team) => order.includes(team.id)))
    checker.flagExternal("team-order", `teamOrder is not a permutation of the teams: ${order.join(",")}`);

  const totalSlots = world.teams.length * world.rounds;
  const restartAt = Array.from({ length: options.restarts }, () =>
    Math.floor(rng.between(0.15, 0.85) * totalSlots),
  ).sort((a, b) => a - b);
  let restarts = 0;
  let restarting = false;
  const runStart = Date.now();
  let lastProgressAt = Date.now();
  let lastVersion = -1;
  let done = false;
  let doneReason = "";

  const restartServer = async () => {
    restarting = true;
    restarts += 1;
    const before = snapshot;
    const downtime = rng.between(0, turnSeconds * 2000);
    log(`killing the API (restart ${restarts}/${options.restarts}); down at least ${(downtime / 1000).toFixed(1)}s`);
    recorder.note("restart", { counter: before?.counter, downtime });
    serverUpSince = null;
    await server.kill();
    await delay(downtime);
    const ms = await server.start();
    const upAt = Date.now();
    serverUpSince = upAt;
    log(`API back after ${(ms / 1000).toFixed(1)}s of startup`);
    await delay(Math.min(1500, (30 * options.scale * 1000) / 2));
    const after = await takeSnapshot(client, world);
    if (
      before &&
      before.status === "IN_PROGRESS" &&
      before.skipTime !== null &&
      before.skipTime < upAt &&
      after.skipTime !== null &&
      after.skipTime - upAt > 3000 &&
      after.skips > before.skips &&
      after.counter !== before.counter
    )
      checker.flagExternal(
        "restart-never-skips",
        `the deadline passed while the API was down and the restart skipped instead of restarting the clock (counter ${before.counter} -> ${after.counter})`,
      );
    if (before?.status === "IN_PROGRESS" && after.status === "IN_PROGRESS" && after.skipTime !== null && after.skipTime < Date.now() - 2000)
      checker.flagExternal("restart-restarts-clock", `after the restart the deadline is already ${Math.round((Date.now() - after.skipTime) / 1000)}s past`);
    restarting = false;
  };

  const bankLedger: object[] = [];
  const trackBank = (before: Snapshot, after: Snapshot, bank: SimBank) => {
    const onClock = slotOwner(order, before.counter, world.orderProgression);
    for (const team of after.teams) {
      const was = before.teams.find((entry) => entry.id === team.id)?.bankSeconds ?? null;
      if (was === null || team.bankSeconds === null || was === team.bankSeconds) continue;
      const delta = team.bankSeconds - was;
      const name = world.teams.find((entry) => entry.id === team.id)?.name ?? team.id;
      bankLedger.push({
        at: new Date(after.at).toISOString(),
        team: name,
        before: was,
        after: team.bankSeconds,
        delta,
        counterBefore: before.counter,
        counterAfter: after.counter,
        wasOnClock: onClock === team.id,
        picksBefore: before.teams.find((entry) => entry.id === team.id)?.picks.length,
        picksAfter: team.picks.length,
      });
      const turns = Math.max(1, after.counter - before.counter);
      if (bank.turnLimit !== undefined && -delta > bank.turnLimit * Math.min(turns, 2) + 2)
        checker.flagExternal(
          "bank-charge-capped",
          `${name} lost ${-delta}s in one step (${was}→${team.bankSeconds}), more than the ${bank.turnLimit}s turn limit`,
        );
      if (delta > bank.perPick * Math.min(turns, 2) + 2)
        checker.flagExternal(
          "bank-top-up-capped",
          `${name} gained ${delta}s in one step (${was}→${team.bankSeconds}), more than the ${bank.perPick}s top-up`,
        );
    }
  };

  const snapshotLoop = (async () => {
    while (!done) {
      try {
        const next = await takeSnapshot(client, world);
        if (options.bank && snapshot) trackBank(snapshot, next, options.bank);
        snapshot = next;
        if (next.skipTime) noteDeadline(next.skipTime);
        if (order.length && next.status !== "PRE_DRAFT") {
          const through =
            next.status === "COMPLETED" ? totalSlots : Math.min(next.counter + 1, totalSlots);
          const turns = turnsThrough(order, through, world.orderProgression);
          for (const [teamId, count] of turns)
            highWater.set(teamId, Math.max(highWater.get(teamId) ?? 0, count));
        }
        checker.check(next, {
          order,
          highWater,
          organizerGrants,
          organizerTouched,
          finishedByOrganizer,
          serverUpSince,
          skipGraceMs: 12_000,
        });
        if (next.pickVersion !== lastVersion) {
          lastVersion = next.pickVersion;
          lastProgressAt = Date.now();
        }
      } catch (error) {
        recorder.note("snapshot-error", { error: String(error) });
      }
      await delay(1000);
    }
  })();

  const viewLoop = (async () => {
    while (!done) {
      await refreshView().catch(() => undefined);
      await delay(700);
    }
  })();
  let refreshQueued = false;
  streams[0].onEvent(() => {
    if (refreshQueued) return;
    refreshQueued = true;
    setTimeout(() => {
      refreshQueued = false;
      void refreshView();
    }, 150);
  });

  let lastLog = 0;
  let makeupUntil: number | undefined;
  while (!done) {
    await delay(200);
    if (!restarting) {
      for (const bot of bots) bot.tick();
      organizerBot.tick();
    }
    const current = snapshot as Snapshot | null;
    if (!current) continue;
    if (!restarting) void organizerBot.unstick(current);
    const picks = current.teams.reduce((sum, team) => sum + team.picks.length, 0);

    if (Date.now() - lastLog > 15_000) {
      lastLog = Date.now();
      log(
        `status ${current.status}, counter ${current.counter}/${totalSlots}, ${picks} picks, ${current.skips} skips, ${recorder.calls.length} calls, ${checker.violations.length} violations`,
      );
    }

    if (!restarting && restarts < restartAt.length && current.counter >= restartAt[restarts] && current.status === "IN_PROGRESS")
      void restartServer();

    if (current.status === "COMPLETED" && !restarting) {
      makeupUntil ??= Date.now() + Math.max(20_000, turnSeconds * 4000);
      const owed = (view as View | null)?.canDraft.length ?? 0;
      if (owed && Date.now() < makeupUntil) continue;
      if (owed) stats.set("makeup.left-owed", owed);
      done = true;
      doneReason = "completed";
      break;
    }

    const stalled = Date.now() - lastProgressAt;
    if (current.status === "IN_PROGRESS" && current.counter >= totalSlots && view)
      void organizerBot.endgame(view, stalled);
    if (!restarting && stalled > 90_000 && current.status !== "COMPLETED") {
      checker.flagExternal("draft-progresses", `nothing changed for ${Math.round(stalled / 1000)}s at counter ${current.counter} (${current.status})`);
      finishedByOrganizer = true;
      await organizer.call("state:finish", "POST", `${poolPath}/state`, { state: "finish" });
      lastProgressAt = Date.now();
    }
    if (Date.now() - runStart > options.minutes * 60_000) {
      checker.flagExternal("time-limit", `the run hit its ${options.minutes} minute limit at counter ${current.counter}`);
      done = true;
      doneReason = "time limit";
    }
  }
  done = true;
  await Promise.all([snapshotLoop, viewLoop]);

  await delay(2500);
  const final = await takeSnapshot(client, world);
  checker.check(final, {
    order,
    highWater,
    organizerGrants,
    organizerTouched,
    finishedByOrganizer,
    serverUpSince,
    skipGraceMs: 12_000,
  }, true);

  if (options.bank) {
    const { start, perPick } = options.bank;
    for (const team of final.teams) {
      const name = world.teams.find((t) => t.id === team.id)?.name ?? team.id;
      if (team.bankSeconds === null) {
        checker.flagExternal("bank-set", `${name} never got a bank`);
        continue;
      }
      if (team.bankSeconds < 0)
        checker.flagExternal("bank-never-negative", `${name} ended with ${team.bankSeconds}s`);
      const ceiling = start + team.picks.length * perPick;
      if (team.bankSeconds > ceiling)
        checker.flagExternal(
          "bank-earned",
          `${name} ended with ${team.bankSeconds}s, more than ${ceiling}s from the start and ${team.picks.length} top-ups`,
        );
      if (team.skipCount > 0)
        checker.flagExternal("bank-no-skip-count", `${name} has ${team.skipCount} skips in bank mode`);
    }
  }

  const boardWarnings: string[] = [];
  for (const stream of streams) {
    const last = new Map<string, string[]>();
    for (const event of stream.events)
      if ((event.type === "league.draft.added" || event.type === "league.draft.updated") && event.data?.team?.id)
        last.set(String(event.data.team.id), (event.data.team.draft ?? []).map((pick: any) => pick.id));
    for (const team of final.teams) {
      const expected = team.picks.map((pick) => pick.pokemonId).join(",");
      const seen = (last.get(team.id) ?? []).join(",");
      if (expected === seen || (!expected && !last.has(team.id))) continue;
      const message = `${stream.name} stream ended with ${world.teams.find((t) => t.id === team.id)?.name} as [${seen}], database has [${expected}]`;
      if (restarts > 0) boardWarnings.push(message);
      else checker.flagExternal("live-board-matches", message);
    }
  }

  for (const error of recorder.serverErrors)
    checker.flagExternal(
      "no-server-errors",
      `${error.label} ${error.method} ${error.path.replace(poolPath, "<pool>")} answered ${error.status}: ${JSON.stringify(error.response)?.slice(0, 300)}`,
    );

  for (const stream of streams) stream.stop();
  await server.close();
  await issuer.stop();

  const latency = new Map<string, number[]>();
  for (const call of recorder.calls) {
    if (call.networkError) continue;
    const key = call.label.startsWith("probe:") ? "probe" : call.label;
    latency.set(key, [...(latency.get(key) ?? []), call.ms]);
  }
  const totalPicks = final.teams.reduce((sum, team) => sum + team.picks.length, 0);
  const byRule = new Map<string, string[]>();
  for (const violation of checker.violations)
    byRule.set(violation.rule, [...(byRule.get(violation.rule) ?? []), `${violation.detail}${violation.counter !== undefined ? ` (counter ${violation.counter})` : ""}`]);

  const lines: string[] = [];
  lines.push(`# Draft simulation, seed ${options.seed}`, "");
  lines.push(
    `Source ${options.source}, ${world.teams.length} teams (${options.coCoaches} co-coached), ${world.rounds} rounds, min ${world.minPicks}, ${world.pointTotal ?? "no"} points.`,
    `Turn ${world.timerLength}s scaled ×${options.scale} = ${turnSeconds.toFixed(1)}s; chaos ${options.chaos}; ${restarts} server restart(s); removals ${options.removals ? "on" : "off"}; ${world.orderProgression} order.`,
    options.bank
      ? `Time bank ${options.bank.start}s start, +${options.bank.perPick}s per pick${options.bank.turnLimit ? `, ${options.bank.turnLimit}s turn limit` : ""}; banks at the end: ${final.teams.map((team) => team.bankSeconds ?? "none").join(", ")}.`
      : "Turn timer.",
    pause
      ? `Pause hours ${pause.start.toISOString().slice(11, 16)}–${pause.end.toISOString().slice(11, 16)} UTC; ${skipsInPause} skip(s) inside them.`
      : "No pause hours.",
    "",
  );
  lines.push("## Outcome", "");
  lines.push(
    `- Ended: ${doneReason}, status ${final.status}${finishedByOrganizer ? " (finished by the organizer)" : ""}`,
    `- ${totalPicks} picks, ${final.skips} skips, counter ${final.counter}/${totalSlots}`,
    `- ${Math.round((Date.now() - runStart) / 1000)}s run, ${recorder.calls.length} API calls, ${recorder.networkErrors} refused while the API was down`,
    `- Skip lateness after the deadline: p50 ${(percentile(skipLateness, 50) / 1000).toFixed(1)}s, p95 ${(percentile(skipLateness, 95) / 1000).toFixed(1)}s, max ${(percentile(skipLateness, 100) / 1000).toFixed(1)}s (${skipLateness.length} skips seen live)`,
    "",
  );
  lines.push(`## Violations (${checker.violations.length})`, "");
  if (!byRule.size) lines.push("None.", "");
  for (const [rule, details] of byRule) {
    lines.push(`### ${rule} (${details.length})`, "");
    for (const detail of details.slice(0, 12)) lines.push(`- ${detail}`);
    if (details.length > 12) lines.push(`- …and ${details.length - 12} more`);
    lines.push("");
  }
  if (boardWarnings.length) {
    lines.push("## Live board after restarts", "");
    lines.push("Events emitted while the API was being killed never reach a stream; the client must refetch on reconnect.", "");
    for (const warning of boardWarnings.slice(0, 12)) lines.push(`- ${warning}`);
    lines.push("");
  }
  const median = (values: number[]) => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  lines.push("## Spending by style", "", "| style | teams | picks | median spent | median top pick | median 2nd pick |", "| --- | --- | --- | --- | --- | --- |");
  for (const [style] of SPENDING_STYLES) {
    const rosters = world.teams
      .map((team, index) => ({ team, style: styles[index] }))
      .filter((entry) => entry.style === style)
      .map(({ team }) =>
        (final.teams.find((entry) => entry.id === team.id)?.picks ?? [])
          .map((pick) => rules.pickCost(pick))
          .sort((a, b) => b - a),
      );
    if (!rosters.length) continue;
    lines.push(
      `| ${style} | ${rosters.length} | ${median(rosters.map((costs) => costs.length))} | ${median(rosters.map((costs) => costs.reduce((sum, cost) => sum + cost, 0)))} | ${median(rosters.map((costs) => costs[0] ?? 0))} | ${median(rosters.map((costs) => costs[1] ?? 0))} |`,
    );
  }
  lines.push("", "## Activity", "");
  for (const [key, count] of [...stats.entries()].sort()) lines.push(`- ${key}: ${count}`);
  lines.push("", "## Latency (ms)", "", "| call | n | p50 | p95 | max |", "| --- | --- | --- | --- | --- |");
  for (const [key, values] of [...latency.entries()].sort())
    lines.push(`| ${key} | ${values.length} | ${percentile(values, 50)} | ${percentile(values, 95)} | ${percentile(values, 100)} |`);
  lines.push("", `## Server log errors (${server.errorLines.length})`, "");
  for (const line of server.errorLines.slice(0, 20)) lines.push(`- \`${line.slice(0, 300)}\``);
  lines.push("", "## Files", "", "- calls.jsonl: every request and organizer action", "- server.log: the API's output", "- world.json: the seeded teams and personalities", "");
  const summary = lines.join("\n");
  writeFileSync(join(reportDir, "summary.md"), summary);
  writeFileSync(
    join(reportDir, "world.json"),
    JSON.stringify(
      {
        options,
        teams: world.teams.map((team, index) => ({
          ...team,
          personality: personalities[index],
          style: styles[index],
        })),
        order,
        violations: checker.violations,
      },
      null,
      2,
    ),
  );

  if (bankLedger.length)
    writeFileSync(
      join(reportDir, "bank.jsonl"),
      bankLedger.map((entry) => JSON.stringify(entry)).join("\n"),
    );

  if (!options.keep) await client.db(options.database).dropDatabase();
  await client.close();

  console.log(`\n${summary}`);
  log(`report: ${join(reportDir, "summary.md")}`);
  process.exit(checker.violations.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(2);
});
