# Tournament Log

`TournamentLogWriter.record` appends to `tournamentlogs` (per-tournament `seq` from the
tournament's `logSeq`). Call it inside the same transaction as the change, for every
organizer change from the tournament's creation on; there is no "once live" gate. Long text
settings (description, questions) log the label only, not the text. Entries are never
edited or deleted, and reads go through `TournamentLogService`.

Each type has a minimum reader in `TYPE_AUDIENCE` (`public` < `coach` < `organizer`); a new
type must get one. The log is always open: the reader is organizer (`viewStaff`), else an
approved coach, else `public`, and reads return only types at or below that level, tag
chips included. There is no per-tournament visibility setting. Anything naming who was turned away is `organizer`.
A team's drop or leave reason never goes in an entry (it stays in `teamdrops`, organizers only).

Tags are derived from the type, never stored: a new type gets an entry in `TYPE_TAGS`
(`tournament-log.tags.ts`), and a new tag gets a label in `TOURNAMENT_LOG_TAGS`. The client
renders tags and filter chips from the response, so it needs no change for either. Filtering
is `tags` (any of) plus `q`, a case-insensitive match on summary, actor, target, reason and
change labels.
