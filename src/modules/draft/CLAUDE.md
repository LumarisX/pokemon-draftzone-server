# Draft

**Shared pool rules** (2026-12-23): the tournament's `poolRules` holds the rules every pool
shares, but each draft keeps its own final values, and those are what the engine reads. A
pool follows a shared rule when its value matches (`domain/pool-rules.ts`), so change them
through `updatePoolRules` (`PATCH pools`), which moves the matching pools and saves all or
nothing. Turns, order, timer length and duplicates are fixed once a pool starts.

**Stuck teams** (2026-12-01): a pick is legal only if the team can still finish a legal
roster (minimum picks, tier minimums and maximums, budget) from Pokémon nobody has taken yet
(`planAfterPick` in `domain/tier-cost.ts`). A team short of a legal roster with no legal pick
is `stuck` (`teamDraftState`): its turn holds with no clock and no skip job, the board, Draft
Control and pool overview show why (`stuckTeams`), and only an organizer skips it or edits
rosters (`reconcileTurn` restarts the clock once it can pick). A team that has reached its
minimum but can't afford another pick is `done`, not stuck, and its turns pass. A team can't
pick itself into being stuck, so it only gets there when others take what it needed; the
pick that does it posts a Discord heads-up (`flagNewlyStuck`) so organizers can fix it
before the turn arrives (owner, 12-07). Play refuses when a new team couldn't afford a legal
roster (`newTeamProblem`). With the tournament's `enforceBudget` or `enforceTierLimits` off,
`planRoster` ignores that rule everywhere, so it never blocks a pick, a start or a turn;
totals and tier counts are still reported.

**Make-up picks** (2026-12-07): the pool completes when its turn order runs out (or an
organizer finishes it), even with picks owed. No pool is ever reopened. In a completed
sequential pool a team owes `draftCount.max - pickLog.length` picks while it can still pick
(`makeupPicksOwed`); its coach makes them whenever they like, with no clock or turn, while
the pool is Done or Playing (`makeup-picks` in `PHASE_RULES`). `turnState` lists those teams
in `canDraftTeams`/`canDraftCounts`. Coaches can't remove picks from a completed pool.

**Order draw** (2026-12-07): a random pool's order is drawn once with `crypto`
(`drawTeamOrder`) and revealed the same moment, all at once (owner: no paced reveal yet).
Three triggers: Reveal Now (`POST order/draw`), the pool's `orderRevealAt` (an agenda
job plus the minute sweep; it fires only while `draw-order` allows, so a reveal time that
passes before Lock Roster fires once the roster is locked), and Start, which draws first
if nothing was drawn. All share `applyDraw` inside the draft transaction, which posts the
order to Discord, emits `league.draft.order` and logs it. Before the draw nobody sees the
order, organizers included. A drawn order is never redrawn: an organizer can hand-edit it
(the badge reads Edited by Organizer) but not switch back to random. A team that joins a
drawn pool later gets a random slot (`seatLateTeams`), logged.

**Automatic start** (2026-12-23): with the tournament's `autoStart.drafts` on, the agenda's minute
sweep starts every `PRE_DRAFT` pool whose `draftStart` has passed (`startScheduled`), through
the same path as the Start button. `autoStartWait` (`domain/auto-start.ts`) is the one list of
what holds it back; a held pool starts on the first sweep after that clears.

**Snipes** (2026-12-04): a drafted Pokémon stays in other teams' queues (the client marks
it taken; auto-pick skips it). The pick stores how many queues held it (`pickLog.snipes`),
and the draft keeps the running `snipeCount`.

**Skip penalty** (2026-12-10): turn length is `turnLengthSeconds` in `domain/draft-clock.ts`,
the one place for it: the pool's `timerLength` shortened by the tournament's
`draftClock.skipPenalty` per skip, never under `MIN_TURN_SECONDS` (60). Only the clock
running out adds a skip (`skipCurrentPick(..., "clock")`); the organizer Skip button and a
queued auto-pick never do. With `draftClock.penaltyWearsOff`, a pick the team's own coach
or queue makes on its turn takes one off; catch-up and organizer picks don't. Organizers set
a team's count with `POST teams/:teamId/skips`, which restarts that team's clock if it is
on it. Plan for pause hours and the time bank: client `docs/draft-timer-plan.md`.

**No clock, or a clock that waits** (2026-12-23): `draftClock.mode: "none"` turns every pool's
clock off; ask `clockIsOff(rules, draft)`, never `draft.noTimer` alone. With
`draftClock.onTimeout: "wait"`, time running out adds no skip: `skipCurrentPick` marks the
turn held (`draft.timeUpFor` equals `skipTime`, read through `isTurnHeld`), posts once and
leaves the turn open for the coach's pick or an organizer's skip. A held turn has no jobs.

`npm run sim:draft` exercises all of this end to end; see `tools/CLAUDE.md`.
