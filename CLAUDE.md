# Pokemon DraftZone — Server

NestJS + Mongoose API. The SPA lives in the sibling repo `pokemon-draftzone-client`.

## Commands

| Task | Command |
| --- | --- |
| Dev server against the local copy (watch) | `npm run start:local` |
| Dev server against the production database (watch) | `npm run start:prod-db` — only when the user asks |
| Typecheck only | `npm run typecheck` |
| Build | `npm run build` |
| Production start | `npm run start:prod` |

Prefer `npm run typecheck` over a full build when you only need to know it compiles.

`PDZ_DATABASE` picks the database (`src/core/database/mongo-uri.ts`): `local` uses `MONGODB_URI`
(or `mongodb://127.0.0.1:27017/draftzone_dev`) and refuses anything that isn't on this machine;
`prod` uses the Atlas database even when `.env` has a local `MONGODB_URI`. Unset (the deployed
server) keeps the old rule: `MONGODB_URI` if set, else Atlas. Startup logs the host and database it
connects to.

### Testing

**Never run bare `jest` or `npm test`.** `jest.config.ts` pins `maxWorkers: 4` and a
1GB `workerIdleMemoryLimit` for exactly this reason, but the bare command is still
blocked by a PreToolUse hook. Use:

```
npm run test:safe                             # --runInBand --silent
npx jest --runInBand src/modules/draft        # targeted, preferred
```

Specs sit next to their subject (`league.service.spec.ts`). `jest-extended` matchers
are available globally.

### Live draft simulator

`npm run sim:draft` (`tools/draft-sim/`) plays a whole draft against the real API:
it copies a tournament and its tier list from the local `draftzone_dev` into a throwaway
`draftzone_sim` (it refuses any other target), boots its own API on port 3871 with
Discord off and locally minted tokens, and runs coach bots (prompt, steady, slow,
afk, queuer, chaotic; co-coaches racing each other), an organizer that pauses,
skips, moves the turn and edits rosters, and server kills mid-draft. A checker reads
consistent database snapshots every second and fails the run on any broken rule
(duplicates, budget, one pick per turn, clock and skip-job state, completion, live
board vs database, any 5xx, a stuck team's turn holding with no clock until the organizer
bot skips it). Each coach bot also has a spending style (`tools/draft-sim/plan.ts`: stars,
balanced, depth, or a rare careless one) that plans its budget across its remaining picks and
picks a random Pokémon at each target cost; the report's "Spending by style" table shows what
each style ended up with. The report lands in `reports/draft-sim/<stamp>-seed<n>/`. `--from-db` reads
the source from another local database (a migrated scratch copy, for example).

**Stuck teams** (2026-12-01): a pick is legal only if the team can still finish a legal roster
(minimum picks, tier minimums and maximums, budget) from Pokémon nobody has taken yet
(`planAfterPick` in `draft/domain/tier-cost.ts`). A team short of a legal roster with no legal
pick is `stuck` (`teamDraftState`): its turn holds with no clock and no skip job, the board,
Draft Control and pool overview show why (`stuckTeams`), and only an organizer skips it or edits
rosters (`reconcileTurn` restarts the clock once it can pick). Play refuses when a new team
couldn't afford a legal roster (`newTeamProblem`).

```
npm run sim:draft -- --source pdbl/s3-vgc                 # full run, random seed
npm run sim:draft -- --seed 42 --teams 6 --rounds 4 --restarts 0 --chaos 0
```

Flags: `--source league/tournament`, `--teams`, `--cocoaches`, `--rounds`, `--points`
(override the budget, e.g. to force stuck teams), `--timer`
(seconds, before scaling), `--scale` (default 0.03), `--restarts`, `--chaos` (0 turns
the organizer off), `--minutes`, `--removals`, `--keep` (leave `draftzone_sim`).
A seed replays the same personalities and chaos plan, not the same timings.

It needs the local Mongo as a replica set (draft writes are transactions);
`scripts/refresh-dev-database.ts` creates or converts `pdz-mongo` that way. Two env
flags make it possible, both ignored unless `NODE_ENV=development`: `DRAFT_JOBS_IN_DEV=true`
runs the skip-timer jobs (never the upload cleanup or account purge, which are not
even defined in development) and `DRAFT_CLOCK_SCALE` shortens every turn.

### Test league

`npm run seed:test-league` (`tools/seed-test-league/`) builds `test-league/power-rankings-test` in the
local `draftzone_dev` (it refuses any database not named `draftzone_dev`, `draftzone_sim*` or
`draftzone_test*`) from a real tournament's tier list and drafted rosters (`--source`, default
`pdbl/s3-singles`: 3 finished pools, 48 teams), with fake coaches and a crowd of graded power-ranking
ballots. Each run replaces the previous test league. `--me <username>` makes you the league owner and a
co-coach of the first team, `--played N` (default 3) adds a public round-robin Regular Season
paired within each pool with weeks 1–N played and approved and week N+1 current (the first result
stamps `firstResultAt`, so the preseason snapshot is taken on the first load), `--preseason` is
`--played 1`, `--fans`, `--seed`, and `--remove` deletes it.

The preseason cutoff is the moment the tournament's first result was submitted (a coach report or
an organizer's entry), stamped once on `HostedTournament.firstResultAt` by `submitMatchupReport`;
tournaments without the stamp fall back to the earliest result in their matchups.

### Power ranking metrics

`npm run metrics:rankings` (`tools/ranking-metrics/`, math in `power-ranking/ranking-metrics.ts`)
rebuilds crowd opinion from the grade events at one or more cutoffs and writes `teams.csv`,
`pokemon.csv` and `summary.md` (Spearman: crowd vs win rate and placement, stats vs both) to
`reports/ranking-metrics/<stamp>/`. It is read-only: it boots only the power-ranking modules with
`autoIndex`/`autoCreate` off and Discord disabled, and never takes a snapshot. The normalized grade
measures each rater against their own grades everywhere (at least 10, own team excluded).

```
npm run metrics:rankings -- --source pdbl/s4-singles --cutoff preseason,now
npm run metrics:rankings -- --all --prod
```

Local `draftzone_dev` unless `--prod`. `--cutoff` takes `preseason` (just before the first result
was submitted), `now` or an ISO date; a cutoff that hasn't happened is skipped. `--out` sets the
folder. Rosters are the drafted ones (round 0).

## Layout

```
src/
  main.ts, app.module.ts, config.ts
  core/        cross-cutting: PDZError, slug, cache, filters, decorators,
               logging, storage, static data (formats, rulesets)
  modules/     one folder per domain (see below)
  mods/        custom Pokémon dex mods (champions regulations, insurgence, radical red)
  tests/       fixtures and manual harnesses
scripts/complete/   one-off migration + backfill scripts, already run
tools/draft-sim/    live draft simulator (npm run sim:draft)
docs/               schema notes
```

Import via aliases, not relative paths: `@core/*`, `@modules/*`.
Both `tsconfig.json` paths and Jest `moduleNameMapper` are configured for them.

`strict` is on. Decorators and `emitDecoratorMetadata` are enabled (Nest requires them).

## Module conventions

A domain module is a folder under `src/modules/` with this shape:

```
league.controller.ts     routes, guards, param decorators — no business logic
league.service.ts        business logic
league.repository.ts     all Mongoose access
league.schema.ts         @Schema entity + exported Schema
league.modules.ts        the wiring module
league-core.module.ts    (when needed — see below)
```

**The `-core.module.ts` split matters.** A core module registers only the schema and
repository and exports the repository. Other modules import the *core* module to get
data access without pulling in the full service graph. This is how `draft`, `league`,
and `hosted-tournament` avoid circular imports. When module A needs B's data, import
`BCoreModule`, not `BModule`.

Larger domains nest under `sub-modules/` (e.g.
`tournament/sub-modules/hosted-tournament/`, `matchup/sub-modules/league-matchup/`).

### Controllers

```ts
@Controller("leagues")
export class LeagueController {
  @Get(":leagueSlug")
  async getLeague(@Param("leagueSlug") leagueSlug: string) { ... }

  @Get()
  @UseGuards(JwtAuthGuard)
  async getLeagues(@User() sub: string) { ... }
}
```

- `JwtAuthGuard` for authenticated routes, `RolesGuard` + `@Roles()` for role gates,
  `@OptionalAuth()` when a route serves both.
- `@User()` yields the Auth0 `sub`, not a user document.
- Keep controllers thin — validation and orchestration belong in the service.

### Errors

Throw `PDZError` with a definition from the `ErrorCodes` tree in
`src/core/pdz-error-codes.ts`, never a bare `HttpException` or string:

```ts
throw new PDZError(ErrorCodes.LEAGUE.NOT_FOUND);
throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, { teamId });
```

`ErrorCodes` is grouped by domain (`LEAGUE`, `DIVISION`, `ARCHIVE`, `CHAT`,
`VALIDATION`, …), and each leaf carries `code` / `status` / `message`. Add a new leaf
to the right group rather than inventing a status inline.
`BusinessExceptionFilter` shapes the response; a `details.reason` overrides the
default message.

## Identifiers

- A document's own id is a bare `slug`; references to other documents keep a prefix
  (`draftSlug`, `leagueSlug`, `matchupSlug`). ObjectIds were left untouched.
- Generate slugs only with `generateSlug()` from `@core/slug` — it uses
  `crypto.randomBytes` with rejection sampling, because slugs are the only thing
  protecting an unlisted draft's URL. Never `Math.random()`.
- Matchups live at tournament level: `matchups/:matchupSlug`.

## Migrations

`scripts/complete/` holds migration, backfill, rollback, and diagnostic scripts.
Conventions when adding one:

- Write the script and a rollback counterpart; prefer reversible operations.
- **Write and review the script, then let the user run it.** Do not execute
  migrations against a live database yourself.
- Name it by intent: `migrate-*`, `backfill-*`, `rollback-*`, `diagnose-*`, `fix-*`.

## Vendored Showdown mods

`src/mods/ps-vendor.ts` fetches a mod's data tables straight from
`raw.githubusercontent.com/smogon/pokemon-showdown` at a **pinned commit** and emits
them as TypeScript. Two mods use it today: `src/mods/champions/` and
`src/mods/legends/`. Both are **generated** — run `npm run gen:champions` /
`npm run gen:legends`, never hand-edit the output. Every generated directory exports
a `SOURCE` naming the upstream path and ref it came from, and the specs assert it.

Two traps when composing a vendored mod into a `Dex.mod`:

- The species table key is **`Species`**, not `Pokedex` as the upstream file is
  named, and the parent dex comes from `Scripts` — a mod with no `Scripts.gen`
  resolves its parent wrong and silently inherits nothing.
- A table entry **replaces** the parent entry unless it carries `inherit: true`.
  Upstream files use that flag inconsistently: `gen9legends` formats-data entries set
  only `isNonstandard`, so applying them verbatim strips every `tier`. `legends/index.ts`
  adds `inherit: true` to that table for exactly this reason.

## Champions regulations

Each regulation is its own dex mod, not one dex filtered by an allowlist. The data
lives in `src/mods/champions/{ma,mb,mc}/`.

Composition is a chain, newest first: M-C is the head regulation (upstream keeps it
in `data/mods/champions`), M-B is a delta over M-C, M-A a delta over M-B. Legality
comes from upstream's own `isNonstandard`/`tier` data, so a regulation gates its own
species, items and moves — Iron Ball is absent in M-A, Salamencite only in M-C, and
`strengthsap` has different PP either side of M-C.

Two rules keep this honest:

- **Never derive an older regulation from a moving base.** `@pkmn/mods/champions`
  tracks whatever regulation is current upstream; anything pinned to it silently
  rewrites itself when the package updates. Only the head regulation may float.
- **Upstream keeps just one historical regulation.** When M-C landed, PS renamed
  `championsregma` to `championsregmb` and the M-A data stopped existing upstream.
  M-A is pinned to its final commit for that reason. When the next regulation lands,
  vendor the outgoing one *before* bumping `@pkmn/mods`.

M-D (`md/`) is the exception: upstream had not published it yet, so it is a
**hand-written** delta over M-C (Heatran, Latias, Latios and Tatsugiri with their Megas and
stones — only Heatran was announced, the rest are the owner's guess — and the 2026-12-02
patch's move and learnset changes; `md/learnsets.ts` lists only added moves, merged into
M-C's movepools) and Champions NatDex reads from it. When upstream
lands M-D, `data/mods/champions` becomes M-D: vendor M-C into its own pinned dir first,
then regenerate and drop the hand-written layer.

`CHAMPIONS_EXISTS` treats any `isNonstandard` item as illegal, unlike `_exists`,
which exempts `Past` items that have an `itemUser` — that exemption is right for
NatDex and wrong for a regulation, where `Past` means "not in this regulation".

## ZA National Dex

A full national dex roster (1304 species) playing under Legends: Z-A data where that
data exists. The 503 species native to Z-A use Z-A movepools — roughly half the size
of gen 9's — and Mega Starmie, Mega Mawile and Mega Medicham use Z-A's higher Attack.
Everything else falls back to gen 9, movepools included.

**Do not apply `legends/za/formats-data.ts` as ruleset legality.** It marks the 588
non-Z-A species `isNonstandard: "Past"`, which would cut the roster to ~500 and break
every stored draft using a mon outside Z-A — 510 documents at the last sweep. It is
exported as `LEGENDS_ZA_NATIVE_SPECIES` for the "is this native to Z-A" question only.

It is unrelated to Champions: `gen9legends` declares `inherit: 'gen9'`, and the
`champions` mod ships no pokedex override, so Champions legitimately uses the *base*
mega stats. The two mods model the same game for different purposes; do not
cross-apply their data.

## Ruleset changes touch live data

Narrowing any ruleset can orphan stored picks — one unresolvable species 404s the
whole request. Before shipping one, run:

```
npx ts-node -r tsconfig-paths/register scripts/diagnose-ruleset-legality.ts
```

It is read-only and reports every stored species, item, ability and move its own
document's ruleset no longer resolves. There is a standing baseline of ~66 references
across ~37 documents in rulesets nobody has touched (Z-A megas saved under Gen9
NatDex, a Gmax pick, one malformed id) — that is drift from ruleset switching, not a
regression. Judge a change by whether it *adds* to that.

Battle-only formes are not all equal: Palafin-Hero (162 stored picks) and
Aegislash-Blade are deliberately drafted and must stay legal, unlike Morpeko-Hangry
or Mimikyu-Busted. Do not add them to `IRRELEVANT_BATTLE_ONLY_SPECIES`.

## Domain gotchas

- **Legacy draft status:** never compare `=== "PRE_DRAFT"`. Check
  `!["IN_PROGRESS", "PAUSED", "COMPLETED"].includes(status)` — old documents predate
  the explicit value.
- **Optional booleans default to visible.** Flags like a stage's `public` and the
  matchup `matchSettings` toggles are checked as `!== false`, so a missing field
  reads as enabled.
- **Coach↔team links are fragile.** There is no reassignment flow; deleting a coach
  orphans the team and 500s every page in that tournament. See
  `find-orphaned-team-coaches.ts` / `repair-team-coach.ts`.
- **Auth token expiry is expected.** Stock 15/30-day refresh lifetimes; `fertft` log
  noise is normal and is not a tenant misconfiguration.
- **Chat** is one `tournamentmessages` collection with four channels governed by a
  policy table. It is REST-polled by design, not pushed.
- `displayName` overrides the Auth0 `username` default; there was no migration, so
  treat it as optional.

## Tier lists and the tournament log

Every tier list has a required `owner`: `{ kind: "user", sub }` or `{ kind: "league", league }`
(`createdBy` is only the record of who made it). A **preset** (no `tournament` field) is managed
by its owner, or by the owning league's owner and organizers, and is otherwise view or 404 by
`visibility` (private/unlisted/public); there are no members, roles or invites. A **tournament's
copy** (`tournament` set) is owned by the tournament's league and edited through the tournament,
frozen once it completes. `TierListAccessService` resolves access for both. `ownerFor()` refuses
a league the caller doesn't run on create, fork and save-as-preset; `move` hands a personal list
to a league, one way. Edits, Replace and Pull on a tournament's list check
`draftRulesLocked()` (`LR-TIER-011` without `unlocked: true`).
Tournaments always get their own copy (`copiedFrom`/`copiedFromVersion` record the upstream
preset), never a live reference: attach or swap through `tier-list/attach`, never by writing
`tierList` on the tournament. Every content save goes through `TierListHistoryService.saveState`,
which refuses a stale `version` and writes a full-snapshot revision. Diffing and the three-way
pull live in `tier-list.state.ts`. The importer (`tier-list/import/`) parses pasted sheets,
detects the layout and matches names; nothing is written until the client saves the reviewed
result.

**Banned and Untiered are built-in groups, never tiers** (2026-12-01): banned is the per-Pokémon
`banned` flag, untiered is no `tierId`. Nothing reads a tier's name: `GET` returns `tierList`
(custom tiers only), `banned` and, in edit mode, `untiered`; saves send `tiers` plus a separate
`banned` list. Tier names Untiered, Banned and Ban are refused (`NotReservedTierName`). A Pokémon is
draftable only through `TierList.isDraftable()`, and Play refuses while a tier has no cost.
`scripts/migrate-banned-tiers.ts` turns old tiers named Ban/Banned into the flag.

`TournamentLogWriter.record` appends to `tournamentlogs` (per-tournament `seq` from the
tournament's `logSeq`). Call it inside the same transaction as the change. Entries are never
edited or deleted, and reads go through `TournamentLogService`, which honors `logVisibility`.

## Achievements and final placements

Achievements are earned by a team within one tournament. Every definition lives in
`modules/achievement/domain/catalog.ts`: `id`, `name`, `icon` (a Material Symbols name),
`hint(count)` and `tiers` (`{ rarity, count }`, ascending; one entry for a single-rarity
achievement). Its `events(season)` returns one dated event per qualifying thing in a
`TeamSeason` (the team's matches in date order, each game's Pokémon with KOs and
faints, approved trades, the champion). The event count picks the tier, and the event
that crossed a tier's count dates it. `runningBest` handles "best streak" or "most by
one Pokémon" shapes. Adding an achievement is one catalog entry plus a test in
`achievement.spec.ts`; there is no schema change.

They are computed live from results (`computeTournamentOutcomes`), so an overturned
result removes one. Completing a tournament snapshots placements, record, season MVP,
the top three scorers (`top`, from `seasonLeaders`) and achievements into
`team.outcome`; reopening clears them. The public
`GET leagues/:leagueSlug/hall-of-fame` reads snapshots for completed tournaments (every
placed team, not just the podium; seasons without `top` fall back to the MVP) and
computes the rest live. `GET .../teams/:teamSlug/achievements` returns every
achievement with the team's progress toward its next tier (`achievementProgress`), or
the snapshot with `final: true` once the tournament is completed.

Final placements (`stage/domain/outcomes.ts`) come from the elimination bracket (the
round a team went out in, ties broken by standings), then standings for teams outside
it. Only the champion gets a label.
