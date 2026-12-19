# Tier Lists

Every tier list has a required `owner`: `{ kind: "user", sub }` or `{ kind: "league", league }`
(`createdBy` only records who made it). A **preset** (no `tournament` field) is managed by its
owner, or by the owning league's owner and organizers, and is otherwise view or 404 by
`visibility` (private/unlisted/public); there are no members, roles or invites. A
**tournament's copy** (`tournament` set) is owned by the tournament's league, edited through
the tournament, and frozen once it completes. `TierListAccessService` resolves access for
both. `ownerFor()` refuses a league the caller doesn't run on create, fork and save-as-preset;
`move` hands a personal list to a league, one way. Edits, Replace and Pull on a tournament's
list check `draftRulesLocked()` (`LR-TIER-011` without `unlocked: true`). Locks follow facts,
never dates: Draft Rules lock once any pool has started (or the tournament completed), so
moving a date can't lift one. Settings saves use the same rule through `SECTION_LOCKS` in
`hosted-tournament/settings-locks.ts` (`TRN-026` for a changed field in a locked section
without `unlocked`; Standings lock once any matchup has a winner).

**Bylines are live** (2026-12-06): no stored author name; a list is credited to its owner's
display name or its league's name (`TierListAccessService.authorOf`/`bylineOf`), and browse
never returns the owner's `sub`. **Featured** is a staff spotlight; **Official** marks the
canonical list for a format and ruleset. Both are ADMIN/OWNER-only toggles, public presets
only, and leaving public clears Official. Browse takes `official=true` and
`officialFirst=true`.

Tournaments always get their own copy (`copiedFrom`/`copiedFromVersion` record the upstream
preset), never a live reference: attach or swap through `tier-list/attach`, never by writing
`tierList` on the tournament. Every content save goes through
`TierListHistoryService.saveState`, which writes a full-snapshot revision. A stale `edit`
save is three-way merged against the revision it started from (`mergeStates` plus
`tierConflicts`) and saved with `merged: true` when nobody changed the same Pokémon or tier;
otherwise it is refused (`LR-TIER-005`, `details.conflicts` names the clashes). Other kinds
(revert, pull, import) are still refused when stale. Diffing and the three-way pull live in `tier-list.state.ts`. The
importer (`import/`) parses pasted sheets, detects the layout and matches names; nothing is
written until the client saves the reviewed result.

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
(`NotReservedTierName`). A Pokémon is draftable only through `TierList.isDraftable()`, and
Play refuses while a tier has no cost. `scripts/migrate-banned-tiers.ts` turns old tiers named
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
