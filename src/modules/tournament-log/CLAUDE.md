# Tournament Log

`TournamentLogWriter.record` appends to `tournamentlogs` (per-tournament `seq` from the
tournament's `logSeq`). Call it inside the same transaction as the change. Entries are never
edited or deleted, and reads go through `TournamentLogService`, which honors `logVisibility`.
