# Power Rankings

The preseason cutoff is the moment the tournament's first result was submitted (a coach
report or an organizer's entry), stamped once on `HostedTournament.firstResultAt` by
`submitMatchupReport`; tournaments without the stamp fall back to the earliest result in
their matchups.

Ballots lock at that cutoff (owner, 2026-12-04): `PUT`/`DELETE /ballot` refuse with
`RANKINGS_LOCKED` (`TRN-027`) and the view returns `lockedAt`. Nothing is snapshotted;
`PreseasonService.locked()` rebuilds the crowd from grade events up to the cutoff, and the
rankings page, team achievements and person achievements all read that one function.

`npm run seed:test-league` and `npm run metrics:rankings` are described in `tools/CLAUDE.md`.
