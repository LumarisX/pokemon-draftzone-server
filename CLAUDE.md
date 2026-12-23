# Pokemon DraftZone — Server

NestJS + Mongoose API; `strict` on, decorators and `emitDecoratorMetadata` enabled. The SPA
lives in the sibling repo `pokemon-draftzone-client`. Area rules live in nested CLAUDE.md
files: `tools/`, `src/mods/`, and `src/modules/{draft,tier-list,achievement,tournament-log,power-ranking}/`.

## Commands

| Task | Command |
| --- | --- |
| Dev server, local database (watch) | `npm run start:local` |
| Dev server, production database (watch) | `npm run start:prod-db`; only when the user asks |
| Typecheck (prefer over a build) | `npm run typecheck` |
| Build / production start | `npm run build` / `npm run start:prod` |
| Draft simulator, test league, ranking metrics | `npm run sim:draft`, `seed:test-league`, `metrics:rankings` (see `tools/CLAUDE.md`) |

`PDZ_DATABASE` picks the database (`src/core/database/mongo-uri.ts`): `local` uses
`MONGODB_URI` (or `mongodb://127.0.0.1:27017/draftzone_dev`) and refuses anything off this
machine; `prod` uses Atlas even when `.env` has a local URI. Unset (the deployed server):
`MONGODB_URI` if set, else Atlas. Startup logs the host and database.

**Never run bare `jest` or `npm test`** (a hook blocks it). Use
`npx jest --runInBand <path>` (preferred) or `npm run test:safe`. Specs sit next to their
subject; `jest-extended` matchers are global.

## Layout

`src/core/` (PDZError, slug, cache, filters, decorators, logging, storage, static data:
formats, rulesets), `src/modules/` (one folder per domain), `src/mods/` (custom dex mods),
`src/tests/` (fixtures, manual harnesses), `scripts/complete/` (one-off scripts, already
run), `tools/` (simulators and reports), `docs/` (schema notes). Import via `@core/*` and
`@modules/*`, not relative paths.

## Module conventions

`<name>.controller.ts` (routes, guards, param decorators; no business logic),
`.service.ts` (business logic), `.repository.ts` (all Mongoose access), `.schema.ts`,
`.modules.ts` (wiring), and `-core.module.ts` when needed. Larger domains nest under
`sub-modules/` (`tournament/sub-modules/hosted-tournament/`).

**The core-module split prevents circular imports.** A core module registers only the schema
and repository and exports the repository. When module A needs B's data, import
`BCoreModule`, not `BModule`.

Controllers: `JwtAuthGuard` for authenticated routes, `RolesGuard` + `@Roles()` for role
gates, `@OptionalAuth()` when a route serves both. `@User()` yields the Auth0 `sub`, not a
user document. Keep controllers thin.

**Errors:** throw `PDZError` with a leaf from the `ErrorCodes` tree in
`src/core/pdz-error-codes.ts` (`throw new PDZError(ErrorCodes.LEAGUE.NOT_FOUND)`, optional
details as the second argument), never a bare `HttpException` or string. Add a leaf to the
right domain group rather than inventing a status inline. `BusinessExceptionFilter` shapes the
response; a `details.reason` overrides the default message.

## Identifiers

- A document's own id is a bare `slug`; references keep a prefix (`draftSlug`,
  `leagueSlug`, `matchupSlug`). ObjectIds were left untouched.
- Generate slugs only with `generateSlug()` from `@core/slug` (crypto, rejection sampling),
  never `Math.random()`: slugs are all that protects an unlisted draft's URL.
- Matchups live at tournament level: `matchups/:matchupSlug`.

## Migrations

Scripts go in `scripts/complete/`, named by intent (`migrate-*`, `backfill-*`, `rollback-*`,
`diagnose-*`, `fix-*`), each with a rollback counterpart; prefer reversible operations.
**Write and review the script, then let the user run it.** Never execute migrations against a
live database yourself.

## Ruleset changes touch live data

Narrowing a ruleset can orphan stored picks, and one unresolvable species 404s the whole
request. Before shipping one, run the read-only
`npx ts-node -r tsconfig-paths/register scripts/diagnose-ruleset-legality.ts`. Its standing
baseline (~66 references across ~37 documents: Z-A megas under Gen9 NatDex, a Gmax pick, one
malformed id) is drift, not a regression; judge a change by whether it *adds* to that.
Palafin-Hero (162 stored picks) and Aegislash-Blade are deliberately drafted: never add them to
`IRRELEVANT_BATTLE_ONLY_SPECIES`. Dex mod rules are in `src/mods/CLAUDE.md`.

## Domain gotchas

- **Optional booleans default to visible:** a stage's `public` and the `matchSettings`
  toggles are checked as `!== false`.
- **Coach↔team links are fragile.** Deleting a coach orphans the team and 500s every page in
  that tournament; swap coaches through `replaceCoach`. See `find-orphaned-team-coaches.ts` /
  `repair-team-coach.ts`.
- **Auth token expiry is expected:** stock 15/30-day refresh lifetimes; `fertft` log noise is
  normal.
- **Chat** is one `tournamentmessages` collection, four channels governed by a policy table,
  REST-polled by design.
- `displayName` overrides the Auth0 `username` default and is optional (no migration).
- **Naming a person in Discord** goes through `DiscordTagService` (`@modules/user`): an @
  when their account has Discord connected (or signed in with it), else their display name.
  Never the copies on `Coach` (`name`, `discordId`). The bot pings users only, never
  @everyone or roles (`allowedMentions` on the client).
- **Season posts** (results, trades, rounds, reminders) are `SeasonPostsService`, driven by
  `SEASON_EVENTS`; any new path that approves a result or trade or starts a round must emit one.
  Put user-written text through `plain()` so a team name can't ping or format.
- Tier lists never match a tier by name; Banned and Untiered are built-in groups (see
  `src/modules/tier-list/CLAUDE.md`).
- **Who can see a tournament is one rule:** `viewVerdict` in
  `tournament-visibility.ts`, enforced on every `:leagueSlug/:tournamentSlug` route by
  `TournamentAudienceGuard` (Setup → 404 for non-organizers, Private → 403
  `TOURNAMENT.PRIVATE` for non-members). Anything that lists or shows tournaments outside those
  routes (league page, profiles, Hall of Fame, directory) must apply the same rule.
- **Every drop writes a `teamdrops` row** (`TeamDropRepository`): a coach leaving
  (`leaveTournament`) or an organizer setting a team to dropped, with source, phase and
  reason; a restore stamps `restoredAt`. It is the record for drop statistics, so any new
  path that drops or restores a team must write it too. A drop also emits
  `TOURNAMENT_EVENTS.teamsDropped`, which moves a live draft's turn past the team.
