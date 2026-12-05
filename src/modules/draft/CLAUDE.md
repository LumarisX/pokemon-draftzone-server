# Draft

**Stuck teams** (2026-12-01): a pick is legal only if the team can still finish a legal
roster (minimum picks, tier minimums and maximums, budget) from Pokémon nobody has taken yet
(`planAfterPick` in `domain/tier-cost.ts`). A team short of a legal roster with no legal pick
is `stuck` (`teamDraftState`): its turn holds with no clock and no skip job, the board, Draft
Control and pool overview show why (`stuckTeams`), and only an organizer skips it or edits
rosters (`reconcileTurn` restarts the clock once it can pick). Play refuses when a new team
couldn't afford a legal roster (`newTeamProblem`).

**Snipes** (2026-12-04): a drafted Pokémon stays in other teams' queues (the client marks
it taken; auto-pick skips it). The pick stores how many queues held it (`pickLog.snipes`),
and the draft keeps the running `snipeCount`.

`npm run sim:draft` exercises all of this end to end; see `tools/CLAUDE.md`.
