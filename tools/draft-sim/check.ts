import { MongoClient, ObjectId } from "mongodb";
import { SimPokemon, SimWorld } from "./seed";

export type Snapshot = {
  at: number;
  status: string;
  counter: number;
  pickVersion: number;
  skipTime: number | null;
  remainingTime: number | null;
  noTimer: boolean;
  eventSkips: number;
  teams: {
    id: string;
    picks: { pokemonId: string; addons?: string[] }[];
    queue: string[][];
    skipCount: number;
  }[];
  pendingSkipJobs: { runAt: number; counter?: number }[];
  pendingReminderJobs: number;
};

export type Violation = {
  rule: string;
  detail: string;
  at: string;
  counter?: number;
};

type RosterPick = { pokemonId: string; addons?: string[] };

export class Rules {
  readonly byId: Map<string, SimPokemon>;
  private readonly byCost: SimPokemon[];

  constructor(readonly world: SimWorld) {
    this.byId = new Map(world.pokemon.map((pokemon) => [pokemon.id, pokemon]));
    this.byCost = world.pokemon
      .filter((pokemon) => this.draftable(pokemon))
      .sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0));
  }

  draftable(pokemon: SimPokemon): boolean {
    return !pokemon.banned && pokemon.tierId !== null;
  }

  pickCost(pick: { pokemonId: string; addons?: string[] }): number {
    const pokemon = this.byId.get(pick.pokemonId);
    if (!pokemon) return 0;
    const addonCost = (pick.addons ?? []).reduce(
      (sum, name) =>
        sum + (pokemon.addons.find((addon) => addon.name === name)?.cost ?? 0),
      0,
    );
    return (pokemon.cost ?? 0) + addonCost;
  }

  points(picks: { pokemonId: string; addons?: string[] }[]): number {
    return picks.reduce((sum, pick) => sum + this.pickCost(pick), 0);
  }

  private cheapestLeft(taken: Set<string>, skip: string, count: number): number | null {
    let sum = 0;
    let found = 0;
    for (const pokemon of this.byCost) {
      if (found >= count) break;
      if (pokemon.id === skip || taken.has(pokemon.id)) continue;
      sum += pokemon.cost ?? 0;
      found += 1;
    }
    return found >= count ? sum : null;
  }

  fits(picks: RosterPick[], pick: RosterPick, taken: Set<string>): boolean {
    if (picks.length + 1 > this.world.rounds) return false;
    const stillNeeded = Math.max(this.world.minPicks - picks.length - 1, 0);
    const rest = this.cheapestLeft(taken, pick.pokemonId, stillNeeded);
    if (rest === null) return false;
    if (this.world.pointTotal === null) return true;
    return this.points(picks) + this.pickCost(pick) + rest <= this.world.pointTotal;
  }

  options(picks: RosterPick[], taken: Set<string>): SimPokemon[] {
    if (picks.length >= this.world.rounds) return [];
    return this.byCost.filter(
      (pokemon) => !taken.has(pokemon.id) && this.fits(picks, { pokemonId: pokemon.id }, taken),
    );
  }

  canStillPick(picks: RosterPick[], taken: Set<string>): boolean {
    return this.options(picks, taken).length > 0;
  }

  complete(picks: RosterPick[]): boolean {
    if (picks.length < this.world.minPicks) return false;
    return this.world.pointTotal === null || this.points(picks) <= this.world.pointTotal;
  }

  stuck(picks: RosterPick[], taken: Set<string>): boolean {
    return (
      picks.length < this.world.rounds &&
      !this.complete(picks) &&
      !this.canStillPick(picks, taken)
    );
  }
}

export function slotOwner(order: string[], counter: number): string | null {
  const n = order.length;
  if (!n) return null;
  const round = Math.floor(counter / n);
  const position = counter % n;
  return round % 2 === 1 ? order[n - 1 - position] : order[position];
}

export function turnsThrough(order: string[], counter: number): Map<string, number> {
  const turns = new Map(order.map((id) => [id, 0]));
  for (let slot = 0; slot < counter; slot++) {
    const owner = slotOwner(order, slot)!;
    turns.set(owner, (turns.get(owner) ?? 0) + 1);
  }
  return turns;
}

export async function takeSnapshot(
  client: MongoClient,
  world: SimWorld,
): Promise<Snapshot> {
  const db = client.db(world.database);
  const session = client.startSession();
  try {
    session.startTransaction({ readConcern: { level: "snapshot" } });
    const draftId = new ObjectId(world.draftId);
    const draft = await db
      .collection("leaguedrafts")
      .findOne({ _id: draftId }, { session });
    const teams = await db
      .collection("leagueteams")
      .find({ draftId }, { session })
      .toArray();
    const jobs = await db
      .collection("jobs")
      .find(
        {
          name: { $in: ["skip-draft-pick", "skip-draft-reminder"] },
          nextRunAt: { $ne: null },
        },
        { session },
      )
      .toArray();
    await session.commitTransaction();
    if (!draft) throw new Error("The sim draft disappeared");
    const mine = jobs.filter((job) => String(job.data?.draftId) === world.draftId);
    return {
      at: Date.now(),
      status: draft.status,
      counter: draft.counter ?? 0,
      pickVersion: draft.pickVersion ?? 0,
      skipTime: draft.skipTime ? new Date(draft.skipTime).getTime() : null,
      remainingTime:
        typeof draft.remainingTime === "number" ? draft.remainingTime : null,
      noTimer: draft.noTimer === true,
      eventSkips: (draft.eventLog ?? []).filter(
        (entry: { eventType: string }) => entry.eventType === "SKIP",
      ).length,
      teams: teams.map((team) => ({
        id: team._id.toHexString(),
        picks: (team.pickLog ?? []).map(
          (entry: { pokemon: { id: string }; addons?: string[] }) => ({
            pokemonId: entry.pokemon.id,
            addons: entry.addons,
          }),
        ),
        queue: (team.picks ?? []).map((round: { pokemonId: string }[]) =>
          round.map((pick) => pick.pokemonId),
        ),
        skipCount: team.skipCount ?? 0,
      })),
      pendingSkipJobs: mine
        .filter((job) => job.name === "skip-draft-pick")
        .map((job) => ({
          runAt: new Date(job.nextRunAt).getTime(),
          counter: job.data?.counter,
        })),
      pendingReminderJobs: mine.filter((job) => job.name === "skip-draft-reminder")
        .length,
    };
  } catch (error) {
    await session.abortTransaction().catch(() => undefined);
    throw error;
  } finally {
    await session.endSession();
  }
}

export type CheckContext = {
  order: string[];
  highWater: Map<string, number>;
  organizerGrants: Map<string, number>;
  organizerTouched: Set<string>;
  finishedByOrganizer: boolean;
  serverUpSince: number | null;
  skipGraceMs: number;
  organizerSkips: number;
};

const SETTLE_MS = 1500;

function sameState(a: Snapshot, b: Snapshot): boolean {
  return (
    a.status === b.status &&
    a.counter === b.counter &&
    a.pickVersion === b.pickVersion &&
    a.skipTime === b.skipTime &&
    a.noTimer === b.noTimer
  );
}

export class Checker {
  readonly violations: Violation[] = [];
  private readonly seen = new Set<string>();
  private previous?: Snapshot;
  private stuckWatch: {
    counter: number;
    teamId: string;
    eventSkips: number;
    organizerSkips: number;
  } | null = null;

  constructor(
    private readonly rules: Rules,
    private readonly world: SimWorld,
  ) {}

  private flag(rule: string, detail: string, snapshot?: Snapshot): void {
    const key = `${rule}|${detail}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.violations.push({
      rule,
      detail,
      at: new Date().toISOString(),
      counter: snapshot?.counter,
    });
  }

  flagExternal(rule: string, detail: string): void {
    this.flag(rule, detail);
  }

  check(snapshot: Snapshot, context: CheckContext, final = false): void {
    const { order } = context;
    const n = order.length || this.world.teams.length;
    const totalSlots = n * this.world.rounds;
    const nameOf = (id: string) =>
      this.world.teams.find((team) => team.id === id)?.name ?? id;

    if (snapshot.counter > totalSlots)
      this.flag(
        "counter-in-range",
        `counter ${snapshot.counter} is past the last slot (${totalSlots})`,
        snapshot,
      );

    const owners = new Map<string, string>();
    for (const team of snapshot.teams) {
      const ids = team.picks.map((pick) => pick.pokemonId);
      if (new Set(ids).size !== ids.length)
        this.flag("no-repeat-on-team", `${nameOf(team.id)} holds the same Pokémon twice: ${ids.join(", ")}`, snapshot);
      for (const id of ids) {
        const other = owners.get(id);
        if (other && other !== team.id)
          this.flag(
            "no-duplicates",
            `${id} is on both ${nameOf(other)} and ${nameOf(team.id)}`,
            snapshot,
          );
        owners.set(id, team.id);
      }

      if (team.picks.length > this.world.rounds)
        this.flag(
          "roster-size",
          `${nameOf(team.id)} has ${team.picks.length} picks; the draft has ${this.world.rounds} rounds`,
          snapshot,
        );

      if (!context.organizerTouched.has(team.id)) {
        for (const pick of team.picks) {
          const pokemon = this.rules.byId.get(pick.pokemonId);
          if (!pokemon)
            this.flag("legal-picks", `${nameOf(team.id)} drafted ${pick.pokemonId}, which is not on the tier list`, snapshot);
          else if (pokemon.banned)
            this.flag("legal-picks", `${nameOf(team.id)} drafted ${pokemon.name}, which is banned`, snapshot);
          else if (pokemon.tierId === null)
            this.flag("legal-picks", `${nameOf(team.id)} drafted ${pokemon.name}, which is not in a tier`, snapshot);
        }
        if (this.world.pointTotal !== null) {
          const points = this.rules.points(team.picks);
          if (points > this.world.pointTotal)
            this.flag(
              "budget",
              `${nameOf(team.id)} spent ${points} of ${this.world.pointTotal} points`,
              snapshot,
            );
        }
      }

      const turns = context.highWater.get(team.id) ?? 0;
      const granted = context.organizerGrants.get(team.id) ?? 0;
      if (order.length && team.picks.length > turns + granted)
        this.flag(
          "one-pick-per-turn",
          `${nameOf(team.id)} has ${team.picks.length} picks after ${turns} turns (+${granted} organizer grants)`,
          snapshot,
        );
    }

    const skipCounts = snapshot.teams.reduce((sum, team) => sum + team.skipCount, 0);
    if (skipCounts !== snapshot.eventSkips)
      this.flag(
        "skip-accounting",
        `teams' skip counts add to ${skipCounts} but the event log has ${snapshot.eventSkips} skips`,
        snapshot,
      );

    const previous = this.previous;
    this.previous = snapshot;

    const takenNow = new Set(snapshot.teams.flatMap((team) => team.picks.map((pick) => pick.pokemonId)));
    const ableNow = snapshot.teams.filter((team) => this.rules.canStillPick(team.picks, takenNow));
    if (snapshot.status === "COMPLETED" && ableNow.length && !context.finishedByOrganizer)
      this.flag(
        "completes-on-time",
        `draft completed with ${snapshot.teams.reduce((sum, team) => sum + team.picks.length, 0)} picks while ${ableNow.length} team(s) could still pick, e.g. ${nameOf(ableNow[0].id)} with ${ableNow[0].picks.length} picks and ${this.rules.points(ableNow[0].picks)} points`,
        snapshot,
      );
    const stuckNow = snapshot.teams.filter((team) => this.rules.stuck(team.picks, takenNow));
    if (snapshot.status === "COMPLETED" && stuckNow.length && !context.finishedByOrganizer)
      this.flag(
        "completes-with-stuck",
        `draft completed on its own while ${stuckNow.map((team) => nameOf(team.id)).join(", ")} could not finish a legal roster`,
        snapshot,
      );

    const watch = this.stuckWatch;
    if (watch) {
      const autoSkips =
        snapshot.eventSkips - watch.eventSkips - (context.organizerSkips - watch.organizerSkips);
      if (autoSkips > 0)
        this.flag(
          "stuck-keeps-turn",
          `${nameOf(watch.teamId)} was skipped at counter ${watch.counter} without an organizer while it could not finish its roster`,
          snapshot,
        );
      if (autoSkips > 0 || snapshot.counter !== watch.counter) this.stuckWatch = null;
    }

    const serverSteady =
      context.serverUpSince !== null && snapshot.at - context.serverUpSince > 15_000;
    if ((!serverSteady && !final) || !order.length) return;

    if (
      snapshot.status === "IN_PROGRESS" &&
      snapshot.skipTime !== null &&
      snapshot.at - snapshot.skipTime > context.skipGraceMs
    )
      this.flag(
        "clock-fires",
        `the turn at counter ${snapshot.counter} ran ${Math.round((snapshot.at - snapshot.skipTime) / 1000)}s past its deadline without a skip`,
        snapshot,
      );

    const settled =
      final || (!!previous && sameState(previous, snapshot) && snapshot.at - previous.at >= SETTLE_MS);
    if (!settled) return;

    const taken = new Set(snapshot.teams.flatMap((team) => team.picks.map((pick) => pick.pokemonId)));
    const onClockId =
      snapshot.counter < totalSlots ? slotOwner(order, snapshot.counter) : null;
    const timed = snapshot.status === "IN_PROGRESS" && !snapshot.noTimer && onClockId !== null;
    const onClockTeam = snapshot.teams.find((team) => team.id === onClockId);
    const onClockStuck =
      snapshot.status === "IN_PROGRESS" && !!onClockTeam && this.rules.stuck(onClockTeam.picks, taken);

    if (onClockStuck) {
      if (snapshot.skipTime !== null || snapshot.pendingSkipJobs.length)
        this.flag(
          "stuck-holds-turn",
          `${nameOf(onClockId!)} cannot finish its roster but its turn at counter ${snapshot.counter} still has a running clock`,
          snapshot,
        );
      if (!this.stuckWatch || this.stuckWatch.counter !== snapshot.counter)
        this.stuckWatch = {
          counter: snapshot.counter,
          teamId: onClockId!,
          eventSkips: snapshot.eventSkips,
          organizerSkips: context.organizerSkips,
        };
    } else if (timed) {
      if (snapshot.skipTime === null)
        this.flag("clock-set", `${nameOf(onClockId!)} is on the clock with no deadline`, snapshot);
      const matching = snapshot.pendingSkipJobs.filter(
        (job) => snapshot.skipTime !== null && Math.abs(job.runAt - snapshot.skipTime) <= 1500,
      );
      if (snapshot.skipTime !== null && matching.length === 0)
        this.flag(
          "skip-job",
          `no pending skip job for the deadline at counter ${snapshot.counter}`,
          snapshot,
        );
      if (snapshot.pendingSkipJobs.length > 1)
        this.flag(
          "skip-job",
          `${snapshot.pendingSkipJobs.length} pending skip jobs for one turn`,
          snapshot,
        );
    } else {
      if (snapshot.skipTime !== null)
        this.flag("clock-cleared", `status ${snapshot.status} still has a deadline`, snapshot);
      if (snapshot.pendingSkipJobs.length)
        this.flag(
          "skip-job",
          `status ${snapshot.status} (noTimer=${snapshot.noTimer}) still has ${snapshot.pendingSkipJobs.length} pending skip job(s)`,
          snapshot,
        );
    }

    const able = snapshot.teams.filter((team) => this.rules.canStillPick(team.picks, taken));
    if (
      snapshot.status === "IN_PROGRESS" &&
      onClockId !== null &&
      !onClockStuck &&
      !able.some((team) => team.id === onClockId)
    )
      this.flag(
        "passes-finished-teams",
        `${nameOf(onClockId)} is on the clock at counter ${snapshot.counter} but has a finished roster`,
        snapshot,
      );
    if (snapshot.status === "IN_PROGRESS" && onClockId !== null && !onClockStuck) {
      const owed = (turnsThrough(order, snapshot.counter).get(onClockId) ?? 0) + 1;
      const held = snapshot.teams.find((team) => team.id === onClockId)?.picks.length ?? 0;
      if (held >= owed)
        this.flag(
          "ahead-of-its-turns",
          `${nameOf(onClockId)} is on the clock at counter ${snapshot.counter} with ${held} picks for ${owed} turns, so it cannot pick and will be skipped`,
          snapshot,
        );
    }
    const stuck = snapshot.teams.filter((team) => this.rules.stuck(team.picks, taken));
    if (snapshot.status === "IN_PROGRESS" && !able.length && !stuck.length)
      this.flag(
        "completes-on-time",
        `no team can pick anything but the draft is still in progress at counter ${snapshot.counter}`,
        snapshot,
      );
  }
}
