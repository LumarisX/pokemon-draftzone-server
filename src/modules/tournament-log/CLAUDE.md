# Tournament Log

`TournamentLogWriter.record` appends to `tournamentlogs` (per-tournament `seq` from the
tournament's `logSeq`). Call it inside the same transaction as the change. Entries are never
edited or deleted, and reads go through `TournamentLogService`, which honors `logVisibility`.

Tags are derived from the type, never stored: a new type gets an entry in `TYPE_TAGS`
(`tournament-log.tags.ts`), and a new tag gets a label in `TOURNAMENT_LOG_TAGS`. The client
renders tags and filter chips from the response, so it needs no change for either. Filtering
is `tags` (any of) plus `q`, a case-insensitive match on summary, actor, target, reason and
change labels.
