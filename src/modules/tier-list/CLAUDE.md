# Tier Lists

Every tier list has one owner, always a person (2026-12-19): `owner: { sub }` (`createdBy`
only records who made it). `editableBy` is an optional league whose owner and organizers may
edit it: they get `edit`, the owner gets `manage`, anyone else view or 404 by `visibility`
(private/unlisted/public). Visibility, tags, `editableBy` and deletion are the owner's alone.
`leagueRunBy()` refuses an `editableBy` league the caller doesn't run. There are no members,
roles or invites, and a list never points at a tournament, only the other way round.
`TierListAccessService` resolves access. Deleting a tournament or league never deletes a list. Deleting a list a tournament
uses sets `deletedAt` instead: it leaves the owner's library and Find but the tournament keeps
its version. Deleting an account
keeps the lists tournaments use, private and with `owner.sub: ""`, so never treat an empty
`sub` as a match. Changing a tournament's list or version, or editing it from the tournament,
checks `draftRulesLocked()` (`LR-TIER-011` without `unlocked: true`); editing the list on its
own never does. Locks follow facts,
never dates: Draft Rules lock once any pool has started (or the tournament completed), so
moving a date can't lift one. Settings saves use the same rule through `SECTION_LOCKS` in
`hosted-tournament/settings-locks.ts` (`TRN-026` for a changed field in a locked section
without `unlocked`; Standings lock once any matchup has a winner).

**Bylines are live** (2026-12-06): no stored author name; a list is credited to its owner's
display name (`TierListAccessService.authorOf`, null when the account is gone), and nothing
returns the owner's `sub`. Browse holds only lists their owner made public, never a list
because a listed tournament uses it, and `usedBy` names only tournaments the viewer may see.
**Featured** is a staff spotlight; **Official** marks the
canonical list for a format and ruleset. Both are ADMIN/OWNER-only toggles, public presets
only, and leaving public clears Official. Browse takes `official=true` and
`officialFirst=true`.

**Saved lists** (2026-12-19) are bookmarks in `tierlistsaves`, one row per account and list.
Only someone with plain `view` access can save, and `scope=saved` re-checks visibility and
editing on every read, so a list that goes private or becomes theirs to edit drops out.

**Tournaments reference a list, they don't copy it** (2026-12-19). Attach, swap or change
version through the tournament's `tier-list/attach`, never by writing `tierList` on the
tournament. `tier-list/copy` makes the caller their own copy of the tournament's version and
switches the tournament to it. A tournament edit (`PATCH` on `tier-list` or its `settings`) is
refused when the list is past the tournament's version (`LR-TIER-012`), or when the list is
public or used elsewhere (`LR-TIER-013` without `shared: true`). A copy made from a version
the tournament no longer uses is refused (`LR-TIER-005`), so it can't drop another
organizer's save. Every content save goes through
`TierListHistoryService.saveState`, which writes a full-snapshot revision. A stale `edit`
save is three-way merged against the revision it started from (`mergeStates` plus
`tierConflicts`) and saved with `merged: true` when nobody changed the same Pokémon or tier;
otherwise it is refused (`LR-TIER-005`, `details.conflicts` names the clashes). Other kinds
(revert, import) are still refused when stale. Diffing and merging live in
`tier-list.state.ts`. The
importer (`import/`) parses pasted sheets, detects the layout and matches names; nothing is
written until the client saves the reviewed result.

**Format and ruleset are part of a version** (2026-12-19): they live in `TierListState`, and
changing either goes through `saveState` like any other content. They are optional there only
because versions saved earlier lack them; a missing one means unknown, never "changed".

**A tournament uses one version of its list** (2026-12-19): `tierListPin` on the tournament
holds the version plus its format and ruleset, always written together with `pinOf()`. Read a
tournament's list with `TierListRepository.findForTournament(tournament)`, never
`findById(tournament.tierListId)`, which returns the latest. No pin means the latest (not yet
migrated). A saved edit moves the pin only when it comes from the tournament. A script that
edits a tournament's list must also write the revision and move the pin, and a data migration
must rewrite the revisions in use, not only the list. Clients read it at
`GET leagues/:l/tournaments/:t/tier-list`.

**Content is cached in memory by version** (2026-12-17): `TierListRepository.findById` reads
settings from the database every time and reuses tiers, Pokémon and bans while `version` is
unchanged; `TierListService` keeps the built view the same way, also keyed by ruleset. So
every write to `tiers`, `pokemon` or `banned`, scripts included, must bump `version` (or the
server must restart). Never change a loaded list's content in place, only replace it. A path
that saves content loads with `{ fresh: true }`; reads inside a transaction skip the cache.

**Banned and Untiered are built-in groups, never tiers** (2026-12-01): banned is the
per-Pokémon `banned` flag, untiered is no `tierId`. Nothing reads a tier's name: `GET`
returns `tierList` (custom tiers only), `banned` and, in edit mode, `untiered`; saves send
`tiers` plus a separate `banned` list. Tier names Untiered, Banned and Ban are refused
(`NotReservedTierName`). A Pokémon is draftable only through `TierList.isDraftable()`. A
tier's cost is optional: no cost means free (0), never "not ready". `scripts/migrate-banned-tiers.ts` turns old tiers named
Ban/Banned into the flag.

**Move and ability bans** (2026-12-18): `banned.moves` and `banned.abilities` cover the whole
list, sent as `bannedMoves`/`bannedAbilities` (left out means unchanged). A Pokémon's own
`bannedAbilities` covers only it and never repeats a list-wide one. Read what applies to a
Pokémon through `TierList.bannedAbilitiesFor(id)`, never `banned.abilities` alone.

**Formes** (2026-12-04) come from `tier-list.formes.ts`, never from forme names. A row is any
non-battle forme (Rotom-Wash, Meowstic-F, Arceus-Fire) or a transformation (mega, primal,
Gmax, item-forced like Zacian-Crowned); a transformation's default `formes` are the formes
it comes from, and a base never gets its mega. Battle forms (Palafin-Hero, Terapagos-Terastal)
and formes that battle identically (Genesect drives, Keldeo-Resolute) are not rows: they fold
into their base's default `formes`. Untiered and the importer offer rows only. A newly placed
Pokémon sent without `formes` gets the defaults; `formes: []` means the organizer removed
them. `scripts/migrate-tier-list-formes.ts` folds old rows (and renames the tournament's picks
and results) and backfills defaults.
