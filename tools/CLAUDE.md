# Tools

## Live draft simulator

`npm run sim:draft` (`draft-sim/`) plays a whole draft against the real API: it copies a
tournament and its tier list from the local `draftzone_dev` into a throwaway `draftzone_sim`
(it refuses any other target), boots its own API on port 3871 with Discord off and locally
minted tokens, and runs coach bots (prompt, steady, slow, afk, queuer, chaotic; co-coaches
racing each other), an organizer that pauses, skips, moves the turn and edits rosters, and
server kills mid-draft. A checker reads consistent database snapshots every second and fails
the run on any broken rule (duplicates, budget, one pick per turn, clock and skip-job state,
completion, live board vs database, any 5xx, a stuck team's turn holding with no clock until
the organizer bot skips it). Once the pool completes, coaches who owe picks get a short
window to make them up. Each coach bot has a spending style (`draft-sim/plan.ts`: stars,
balanced, depth, or a rare careless one) that plans its budget and picks a random Pokémon at
each target cost; the report's "Spending by style" table shows the outcome. Reports land in
`reports/draft-sim/<stamp>-seed<n>/`. `--from-db` reads the source from another local
database.

```
npm run sim:draft -- --source pdbl/s3-vgc                 # full run, random seed
npm run sim:draft -- --seed 42 --teams 6 --rounds 4 --restarts 0 --chaos 0
```

Flags: `--source league/tournament`, `--teams`, `--cocoaches`, `--rounds`, `--points`
(override the budget, e.g. to force stuck teams), `--timer` (seconds, before scaling),
`--scale` (default 0.03), `--restarts`, `--chaos` (0 turns the organizer off), `--minutes`,
`--removals`, `--order snake|linear|thuemorse`, `--bank START[,PERPICK[,TURNLIMIT]]` (time bank
mode, seconds before scaling; writes every bank change to `bank.jsonl` and flags a step past the
turn limit or top-up), `--keep` (leave `draftzone_sim`). A seed replays the same personalities and
chaos plan, not the same timings.

It needs the local Mongo as a replica set (draft writes are transactions);
`scripts/refresh-dev-database.ts` creates or converts `pdz-mongo` that way. Two env flags,
ignored unless `NODE_ENV=development`: `DRAFT_JOBS_IN_DEV=true` runs the skip-timer jobs
(never the upload cleanup or account purge, which are not defined in development) and
`DRAFT_CLOCK_SCALE` shortens every turn.

## Test league

`npm run seed:test-league` (`seed-test-league/`) builds `test-league/power-rankings-test` in
the local `draftzone_dev` (it refuses any database not named `draftzone_dev`,
`draftzone_sim*` or `draftzone_test*`) from a real tournament's tier list and drafted
rosters (`--source`, default `pdbl/s3-singles`: 3 finished pools, 48 teams), with fake
coaches and a crowd of graded power-ranking ballots. Each run replaces the previous one.
`--me <username>` makes you the league owner and a co-coach of the first team, `--played N`
(default 3) adds a public round-robin Regular Season paired within each pool with weeks 1–N
played and approved and week N+1 current, `--preseason` is `--played 1`, `--fans`,
`--seed`, and `--remove` deletes it.

`--drafting [round]` (default 6) leaves every pool live in that round instead: rosters cut
back to the picks made so far, the turn `--until N` picks (default 2, 0 puts you on the
clock) before the first team, which `--me` co-coaches, and a full-length clock. No ballots
or schedule. The clock only skips when the local server runs with `DRAFT_JOBS_IN_DEV=true`.

```
npm run seed:test-league -- --drafting --me <username>
npm run seed:test-league -- --drafting 3 --until 0 --me <username>
```

## Demo league

`npm run seed:demo-league` (`demo-league/`) writes the user-facing demo league (slug
`demo-league`, `demo: true`) to a local database as five tournaments, one simulated season cut
at five points. `season.ts` picks the first seed whose results pass `goodStory`, so changing a
team, trade or the simulation can change every result. `--remove` deletes it.

`npm run record:demo-league` is what the site uses: it seeds a throwaway
`draftzone_test_demo`, boots the simulator's API on port 3872, saves every answer the demo
pages need, as the coach and as the organizer, into the client repo's `src/assets/demo/`, then drops the database. The demo
is never in the production database. Run it after changing a response the league pages read;
a new endpoint needs its path added to `record.ts`.

## Power ranking metrics

`npm run metrics:rankings` (`ranking-metrics/`, math in
`src/modules/power-ranking/ranking-metrics.ts`) rebuilds crowd opinion from the grade events
at one or more cutoffs and writes `teams.csv`, `pokemon.csv` and `summary.md` (Spearman:
crowd vs win rate and placement, stats vs both) to `reports/ranking-metrics/<stamp>/`.
Read-only: it boots only the power-ranking modules with `autoIndex`/`autoCreate` off and
Discord disabled, and never takes a snapshot. The normalized grade measures each rater
against their own grades everywhere (at least 10, own team excluded).

```
npm run metrics:rankings -- --source pdbl/s4-singles --cutoff preseason,now
npm run metrics:rankings -- --all --prod
```

Local `draftzone_dev` unless `--prod`. `--cutoff` takes `preseason`, `now` or an ISO date; a
cutoff that hasn't happened is skipped. `--out` sets the folder. Rosters are the drafted ones
(round 0).
