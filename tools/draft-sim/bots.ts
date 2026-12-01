import { Actor, CallResult, Recorder } from "./api";
import { Checker, Rules, slotOwner, Snapshot } from "./check";
import { planTargets, SpendingStyle } from "./plan";
import { Rng } from "./rng";
import { SimPokemon, SimTeam, SimWorld } from "./seed";

export type Personality = "prompt" | "steady" | "slow" | "afk" | "queuer" | "chaotic";

export type View = {
  at: number;
  status: string;
  counter: number;
  skipTime: number | null;
  noTimer: boolean;
  canDraft: string[];
  teamOrder: string[];
  rosters: Map<string, { pokemonId: string; addons?: string[] }[]>;
};

export type SimContext = {
  world: SimWorld;
  rules: Rules;
  recorder: Recorder;
  checker: Checker;
  poolPath: string;
  view: () => View | null;
  snapshot: () => Snapshot | null;
  serverUp: () => boolean;
  organizerTouched: Set<string>;
  organizerGrants: Map<string, number>;
  organizerSkips: { count: number };
  markFinished: () => void;
  turnSeconds: number;
  stats: Map<string, number>;
};

const RACE_REASONS = [
  /not your turn/i,
  /not this team's turn/i,
  /already been drafted/i,
  /already drafted/i,
  /changed/i,
  /currently paused/i,
  /currently completed/i,
  /currently pre draft/i,
  /no turn to skip/i,
];

const LEGALITY_REASONS = [
  /over its \d+ points/i,
  /that leaves/i,
  /not enough .* left/i,
  /roster spots/i,
  /not on this tier list/i,
  /addon/i,
];

function reasonOf(result: CallResult): string {
  const body = result.body;
  if (!body) return "";
  if (typeof body === "string") return body;
  const error = body.error ?? body;
  return [
    error.code,
    error.message,
    error.details?.reason,
    ...(error.details?.reasons ?? []),
  ]
    .filter(Boolean)
    .map(String)
    .join(" | ");
}

function bump(context: SimContext, key: string): void {
  context.stats.set(key, (context.stats.get(key) ?? 0) + 1);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function takenSet(view: View): Set<string> {
  return new Set([...view.rosters.values()].flat().map((pick) => pick.pokemonId));
}

export class CoachBot {
  private scheduledKey = "";
  private busy = false;
  private queueVersion = -1;

  constructor(
    readonly team: SimTeam,
    readonly personality: Personality,
    readonly style: SpendingStyle,
    private readonly coaches: Actor[],
    private readonly rng: Rng,
    private readonly context: SimContext,
  ) {}

  private roster(view: View) {
    return view.rosters.get(this.team.id) ?? [];
  }

  private fillerFloor(picks: { pokemonId: string }[], budget: number): number | null {
    const view = this.context.view();
    if (!view) return null;
    const { world } = this.context;
    const needed = Math.max(world.minPicks - picks.length, 0);
    if (!needed) return null;
    const filling = world.teams.filter(
      (team) => (view.rosters.get(team.id)?.length ?? 0) < world.minPicks,
    ).length;
    const taken = takenSet(view);
    const costs = world.pokemon
      .filter((pokemon) => this.context.rules.draftable(pokemon) && !taken.has(pokemon.id))
      .map((pokemon) => pokemon.cost ?? 0)
      .sort((a, b) => a - b);
    if (!costs.length) return null;
    const contested = Math.ceil((needed * Math.max(filling, 1)) / 2);
    const floor = costs[Math.min(contested, costs.length) - 1];
    return floor * needed <= budget ? floor : null;
  }

  private pickWithinPlan(
    picks: { pokemonId: string; addons?: string[] }[],
    options: SimPokemon[],
  ): SimPokemon {
    const cost = (pokemon: SimPokemon) => pokemon.cost ?? 0;
    const total = this.context.world.pointTotal;
    if (this.style === "careless") {
      const ranked = [...options].sort((a, b) => cost(b) - cost(a));
      return this.rng.pick(ranked.slice(0, Math.min(ranked.length, 12 + this.rng.int(20))));
    }
    if (total === null) return this.rng.pick(options);

    const left = total - this.context.rules.points(picks);
    const floor = this.fillerFloor(picks, left);
    const safe = options.map(cost).filter((value) => floor === null || value >= floor);
    const plan = planTargets(
      this.style,
      left,
      Math.max(this.context.world.rounds - picks.length, 1),
      safe.length ? safe : options.map(cost),
      this.rng,
    );
    const target = this.style === "balanced" ? this.rng.pick(plan) : plan[0];
    const atOrBelow = options.filter((pokemon) => cost(pokemon) <= target);
    const pool = atOrBelow.length ? atOrBelow : options;
    const best = atOrBelow.length
      ? Math.max(...pool.map(cost))
      : Math.min(...pool.map(cost));
    return this.rng.pick(pool.filter((pokemon) => cost(pokemon) === best));
  }

  private choose(view: View, avoid: Set<string> = new Set()): { pokemonId: string; addons?: string[] } | null {
    const picks = this.roster(view);
    const taken = takenSet(view);
    for (const id of avoid) taken.add(id);
    const options = this.context.rules.options(picks, taken);
    if (!options.length) return null;
    const choice = this.pickWithinPlan(picks, options);
    const captain = choice.addons.find((addon) => addon.name === "Tera Captain");
    if (
      captain &&
      this.rng.chance(0.08) &&
      this.context.rules.fits(picks, { pokemonId: choice.id, addons: [captain.name] }, taken)
    )
      return { pokemonId: choice.id, addons: [captain.name] };
    return { pokemonId: choice.id };
  }

  private async pick(
    actor: Actor,
    pick: { pokemonId: string; addons?: string[] },
    label = "pick",
    teamId = this.team.id,
  ): Promise<CallResult> {
    const result = await actor.call(label, "POST", `${this.context.poolPath}/teams/${teamId}/draft`, {
      add: [pick],
    });
    if (result.networkError) return result;
    if (result.ok) bump(this.context, "picks.accepted");
    else {
      const reason = reasonOf(result);
      if (RACE_REASONS.some((pattern) => pattern.test(reason))) bump(this.context, "picks.raced");
      else if (label === "pick" && LEGALITY_REASONS.some((pattern) => pattern.test(reason)) && !this.context.organizerTouched.has(this.team.id))
        this.context.checker.flagExternal(
          "legal-pick-refused",
          `${this.team.name} was refused ${pick.pokemonId}${pick.addons ? ` (${pick.addons.join(",")})` : ""}: ${reason}`,
        );
      else bump(this.context, `picks.refused.${result.status}`);
    }
    return result;
  }

  tick(): void {
    const view = this.context.view();
    if (!view || this.busy || !this.context.serverUp()) return;
    if (this.personality === "queuer") this.maintainQueue(view);
    if (view.status !== "IN_PROGRESS") return;

    const mine = view.canDraft.includes(this.team.id);
    const key = `${view.counter}:${this.roster(view).length}`;

    if (!mine) {
      if (this.personality === "chaotic" && this.rng.chance(0.01)) void this.run(() => this.outOfTurn(view));
      return;
    }
    if (key === this.scheduledKey) return;
    this.scheduledKey = key;
    void this.run(() => this.takeTurn(view));
  }

  private async run(work: () => Promise<void>): Promise<void> {
    this.busy = true;
    try {
      await work();
    } finally {
      this.busy = false;
    }
  }

  private waitFor(view: View): number {
    const remaining = view.skipTime ? view.skipTime - Date.now() : this.context.turnSeconds * 1000;
    switch (this.personality) {
      case "prompt":
        return this.rng.between(150, 1500);
      case "steady":
      case "queuer":
        return remaining * this.rng.between(0.1, 0.6);
      case "slow":
        return remaining + this.rng.between(-400, 500);
      case "chaotic":
        return this.rng.between(0, remaining * 0.5);
      case "afk":
        return remaining * this.rng.between(0.2, 0.9);
    }
  }

  private async takeTurn(view: View): Promise<void> {
    const owedOnly = view.counter >= view.teamOrder.length * this.context.world.rounds ||
      slotOwner(view.teamOrder, view.counter) !== this.team.id;
    if (this.personality === "afk" && this.rng.chance(owedOnly ? 0.4 : 0.85)) {
      bump(this.context, "turns.ignored");
      return;
    }
    if (this.personality === "queuer" && !owedOnly && this.rng.chance(0.7)) return;

    await delay(this.waitFor(view));
    const fresh = this.context.view() ?? view;
    if (!fresh.canDraft.includes(this.team.id) && this.personality !== "slow") return;

    if (this.personality === "chaotic" && this.rng.chance(0.6)) {
      await this.probe(fresh);
      const after = this.context.view() ?? fresh;
      if (!after.canDraft.includes(this.team.id)) return;
    }

    if (this.coaches.length > 1 && this.rng.chance(0.5)) {
      await this.coCoachRace(fresh);
      return;
    }
    if (this.personality === "chaotic" && this.rng.chance(0.4)) {
      await this.doubleSubmit(fresh);
      return;
    }
    const choice = this.choose(fresh);
    if (!choice) return;
    await this.pick(this.rng.pick(this.coaches), choice);
  }

  private async coCoachRace(view: View): Promise<void> {
    const first = this.choose(view);
    if (!first) return;
    const second = this.choose(view, new Set([first.pokemonId])) ?? first;
    bump(this.context, "races.cocoach");
    const results = await Promise.all([
      this.pick(this.coaches[0], first, "pick"),
      this.pick(this.coaches[1], second, "pick"),
    ]);
    this.context.recorder.note("cocoach-race", {
      team: this.team.name,
      statuses: results.map((result) => result.status),
    });
  }

  private async doubleSubmit(view: View): Promise<void> {
    const choice = this.choose(view);
    if (!choice) return;
    bump(this.context, "races.double-submit");
    const copies = 2 + this.rng.int(2);
    await Promise.all(
      Array.from({ length: copies }, () => this.pick(this.coaches[0], choice, "pick")),
    );
  }

  private async outOfTurn(view: View): Promise<void> {
    const order = view.teamOrder;
    const upSoon = [0, 1, 2].some(
      (ahead) => slotOwner(order, view.counter + ahead) === this.team.id,
    );
    if (upSoon) return;
    const choice = this.choose(view);
    if (!choice) return;
    const result = await this.pick(this.coaches[0], choice, "probe:out-of-turn");
    this.expectRefused("out-of-turn", result);
  }

  private expectRefused(kind: string, result: CallResult, expected?: number): void {
    if (result.networkError) return;
    bump(this.context, `probes.${kind}`);
    if (result.ok)
      this.context.checker.flagExternal(
        "illegal-request-refused",
        `${this.team.name}: the "${kind}" probe was accepted (${result.status})`,
      );
    else if (expected && result.status !== expected)
      this.context.checker.flagExternal(
        "illegal-request-status",
        `${this.team.name}: the "${kind}" probe answered ${result.status}, expected ${expected}: ${reasonOf(result)}`,
      );
  }

  private async probe(view: View): Promise<void> {
    const rules = this.context.rules;
    const taken = takenSet(view);
    const roster = this.roster(view);
    const kinds = ["not-on-list", "banned", "untiered", "already-taken", "over-budget", "bad-addon", "other-team", "empty-id"];
    const kind = this.rng.pick(kinds);
    const actor = this.coaches[0];
    const world = this.context.world;
    const find = (predicate: (pokemon: SimPokemon) => boolean) =>
      world.pokemon.filter((pokemon) => predicate(pokemon) && !taken.has(pokemon.id));

    let pick: { pokemonId: string; addons?: string[] } | null = null;
    let teamId = this.team.id;
    let expected: number | undefined;
    switch (kind) {
      case "not-on-list":
        pick = { pokemonId: "missingno" };
        break;
      case "banned": {
        const candidates = find((pokemon) => pokemon.banned);
        if (candidates.length) pick = { pokemonId: this.rng.pick(candidates).id };
        break;
      }
      case "untiered": {
        const candidates = find((pokemon) => !pokemon.tierId && !pokemon.banned);
        if (candidates.length) pick = { pokemonId: this.rng.pick(candidates).id };
        break;
      }
      case "already-taken": {
        const others = [...view.rosters.entries()].filter(([id]) => id !== this.team.id).flatMap(([, picks]) => picks);
        if (others.length) pick = { pokemonId: this.rng.pick(others).pokemonId };
        break;
      }
      case "over-budget": {
        const candidates = find(
          (pokemon) => rules.draftable(pokemon) && !rules.fits(roster, { pokemonId: pokemon.id }, taken),
        );
        if (candidates.length) pick = { pokemonId: this.rng.pick(candidates).id };
        break;
      }
      case "bad-addon": {
        const choice = this.choose(view);
        if (choice) pick = { pokemonId: choice.pokemonId, addons: ["Mega Captain"] };
        break;
      }
      case "other-team": {
        const others = world.teams.filter((team) => team.id !== this.team.id);
        teamId = this.rng.pick(others).id;
        pick = this.choose(view);
        expected = 403;
        break;
      }
      case "empty-id":
        pick = { pokemonId: "" };
        expected = 400;
        break;
    }
    if (!pick) return;
    const result = await this.pick(actor, pick, `probe:${kind}`, teamId);
    this.expectRefused(kind, result, expected);
  }

  private maintainQueue(view: View): void {
    const snapshot = this.context.snapshot();
    if (!snapshot) return;
    const mine = snapshot.teams.find((team) => team.id === this.team.id);
    if (!mine) return;
    const filled = mine.queue.filter((round) => round.length > 0).length;
    if (filled >= 2 || this.queueVersion === snapshot.pickVersion) return;
    this.queueVersion = snapshot.pickVersion;
    const taken = takenSet(view);
    const roster = [...this.roster(view)];
    const rounds: { pokemonId: string }[][] = [];
    for (let round = 0; round < 3 && roster.length + round < this.context.world.rounds; round++) {
      const options = this.context.rules.options(roster, taken);
      if (!options.length) break;
      const choices: SimPokemon[] = [];
      const wanted = 1 + this.rng.int(3);
      while (choices.length < wanted) {
        const remaining = options.filter((option) => !choices.includes(option));
        if (!remaining.length) break;
        choices.push(this.pickWithinPlan(roster, remaining));
      }
      for (const choice of choices) taken.add(choice.id);
      rounds.push(choices.map((choice) => ({ pokemonId: choice.id })));
      roster.push({ pokemonId: choices[0].id });
    }
    if (!rounds.length) return;
    void this.run(async () => {
      const result = await this.coaches[0].call("queue", "POST", `${this.context.poolPath}/teams/${this.team.id}/picks`, {
        picks: rounds,
      });
      if (result.ok) bump(this.context, "queue.set");
    });
  }

  async queueBeforeStart(view: View): Promise<void> {
    if (this.personality !== "queuer") return;
    this.maintainQueue(view);
  }
}

export type OrganizerAction =
  | "pause-resume"
  | "double-play"
  | "manual-skip"
  | "move-back"
  | "move-forward"
  | "replace-pick"
  | "remove-pick"
  | "toggle-timer"
  | "fill-owed";

export class OrganizerBot {
  private nextAt = 0;
  private busy = false;
  finishedCycle = false;

  constructor(
    private readonly actor: Actor,
    private readonly rng: Rng,
    private readonly context: SimContext,
    private readonly intensity: number,
  ) {}

  tick(): void {
    if (this.busy || !this.context.serverUp() || this.intensity <= 0) return;
    const view = this.context.view();
    if (!view || view.status !== "IN_PROGRESS") return;
    const now = Date.now();
    if (!this.nextAt) this.nextAt = now + this.gap();
    if (now < this.nextAt) return;
    this.nextAt = now + this.gap();
    const actions: OrganizerAction[] = [
      "pause-resume",
      "pause-resume",
      "double-play",
      "manual-skip",
      "move-back",
      "move-forward",
      "replace-pick",
      "remove-pick",
      "toggle-timer",
      "fill-owed",
    ];
    void this.run(this.rng.pick(actions), view);
  }

  private gap(): number {
    return (this.context.turnSeconds * 1000 * this.rng.between(1.5, 4)) / this.intensity;
  }

  private async run(action: OrganizerAction, view: View): Promise<void> {
    this.busy = true;
    try {
      this.context.recorder.note("organizer", { action, counter: view.counter });
      bump(this.context, `organizer.${action}`);
      await this.perform(action, view);
    } finally {
      this.busy = false;
    }
  }

  private state(state: string) {
    return this.actor.call(`state:${state}`, "POST", `${this.context.poolPath}/state`, { state });
  }

  private async perform(action: OrganizerAction, view: View): Promise<void> {
    const path = this.context.poolPath;
    const order = view.teamOrder;
    const n = order.length;
    switch (action) {
      case "pause-resume": {
        await this.state("pause");
        const paused = this.context.snapshot();
        await delay(this.rng.between(800, 3500));
        const banked = this.context.snapshot()?.remainingTime ?? paused?.remainingTime ?? null;
        const before = Date.now();
        const result = await this.state("play");
        await delay(400);
        const after = this.context.snapshot();
        if (result.ok && banked !== null && after?.status === "IN_PROGRESS" && after.skipTime && after.counter === paused?.counter) {
          const given = (after.skipTime - before) / 1000;
          if (Math.abs(given - banked) > 2)
            this.context.checker.flagExternal(
              "pause-keeps-time",
              `paused with ${banked}s left, resumed with ${given.toFixed(1)}s`,
            );
        }
        return;
      }
      case "double-play": {
        const before = this.context.snapshot();
        await Promise.all([this.state("play"), this.state("play")]);
        await delay(600);
        const after = this.context.snapshot();
        if (before && after && before.counter === after.counter && before.pickVersion === after.pickVersion && before.skipTime !== after.skipTime)
          this.context.checker.flagExternal("double-play-keeps-clock", `play on a running draft moved the deadline`);
        return;
      }
      case "manual-skip":
        await this.skip();
        return;
      case "move-back":
      case "move-forward": {
        const target = view.counter + (action === "move-back" ? -1 : 1);
        if (target < 0 || target >= n * this.context.world.rounds) return;
        await this.actor.call(action, "POST", `${path}/current-pick`, {
          round: Math.floor(target / n),
          position: target % n,
        });
        return;
      }
      case "replace-pick": {
        const teams = [...view.rosters.entries()].filter(([, picks]) => picks.length > 0);
        if (!teams.length) return;
        const [teamId, picks] = this.rng.pick(teams);
        const round = this.rng.int(picks.length);
        const taken = takenSet(view);
        const options = this.context.world.pokemon.filter((pokemon) => this.context.rules.draftable(pokemon) && !taken.has(pokemon.id));
        if (!options.length) return;
        const replacement = this.rng.pick(options);
        this.context.organizerTouched.add(teamId);
        await this.actor.call("replace-pick", "POST", `${path}/teams/${teamId}/draft/rounds/${round}`, {
          pokemonId: replacement.id,
        });
        return;
      }
      case "remove-pick": {
        const teams = [...view.rosters.entries()].filter(([, picks]) => picks.length > 0);
        if (!teams.length) return;
        const [teamId, picks] = this.rng.pick(teams);
        const victim = this.rng.pick(picks);
        await this.actor.call("remove-pick", "DELETE", `${path}/teams/${teamId}/draft/${victim.pokemonId}`);
        return;
      }
      case "toggle-timer":
        await this.actor.call("timer-off", "POST", `${path}/timer`, { noTimer: true });
        await delay(this.rng.between(1000, 4000));
        await this.actor.call("timer-on", "POST", `${path}/timer`, { noTimer: false });
        return;
      case "fill-owed": {
        const owed = view.canDraft.filter((teamId) => slotOwner(order, view.counter) !== teamId);
        const teamId = owed.length ? this.rng.pick(owed) : view.canDraft[0];
        if (!teamId) return;
        const picks = view.rosters.get(teamId) ?? [];
        const options = this.context.rules.options(picks, takenSet(view));
        if (!options.length) return;
        const choice = this.rng.pick(options);
        this.context.organizerGrants.set(teamId, (this.context.organizerGrants.get(teamId) ?? 0) + 1);
        await this.actor.call("fill-owed", "POST", `${path}/teams/${teamId}/draft`, {
          add: [{ pokemonId: choice.id }],
        });
        return;
      }
    }
  }

  private stuckSince: { counter: number; at: number } | null = null;
  private readonly stuckTeamIds = new Set<string>();

  private async skip() {
    this.context.organizerSkips.count += 1;
    const result = await this.actor.call("skip", "POST", `${this.context.poolPath}/skip`);
    if (!result.ok) this.context.organizerSkips.count -= 1;
    return result;
  }

  async unstick(snapshot: Snapshot): Promise<void> {
    const view = this.context.view();
    if (this.busy || !view || !this.context.serverUp() || snapshot.status !== "IN_PROGRESS") return;
    const order = view.teamOrder;
    const onClockId =
      snapshot.counter < order.length * this.context.world.rounds
        ? slotOwner(order, snapshot.counter)
        : null;
    const team = snapshot.teams.find((entry) => entry.id === onClockId);
    const taken = new Set(snapshot.teams.flatMap((entry) => entry.picks.map((pick) => pick.pokemonId)));
    if (!team || !this.context.rules.stuck(team.picks, taken)) {
      this.stuckSince = null;
      return;
    }
    if (!this.stuckSince || this.stuckSince.counter !== snapshot.counter) {
      this.stuckSince = { counter: snapshot.counter, at: Date.now() };
      if (!this.stuckTeamIds.has(team.id)) {
        this.stuckTeamIds.add(team.id);
        bump(
          this.context,
          this.context.organizerTouched.has(team.id)
            ? "stuck.teams-after-organizer-edit"
            : "stuck.teams",
        );
      }
      return;
    }
    if (Date.now() - this.stuckSince.at < this.context.turnSeconds * 3000) return;
    this.busy = true;
    try {
      this.context.recorder.note("organizer", { action: "unstick-skip", counter: snapshot.counter });
      bump(this.context, "organizer.unstick-skip");
      await this.skip();
    } finally {
      this.stuckSince = null;
      this.busy = false;
    }
  }

  async endgame(view: View, stalledMs: number): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (stalledMs > 20_000 && view.status === "IN_PROGRESS") {
        this.context.recorder.note("organizer", { action: "finish", counter: view.counter });
        this.context.markFinished();
        await this.state("finish");
      }
    } finally {
      this.busy = false;
    }
  }

  async reopenCycle(): Promise<void> {
    this.busy = true;
    try {
      this.context.recorder.note("organizer", { action: "reopen-cycle" });
      const reopened = await this.state("reopen");
      await delay(1000);
      const paused = this.context.snapshot();
      if (reopened.ok && paused && paused.status !== "PAUSED")
        this.context.checker.flagExternal("reopen", `reopen left the draft ${paused.status}`);
      await this.state("play");
      await delay(2000);
      this.finishedCycle = true;
    } finally {
      this.busy = false;
    }
  }
}
