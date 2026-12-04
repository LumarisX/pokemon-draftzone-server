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

Tournaments always get their own copy (`copiedFrom`/`copiedFromVersion` record the upstream
preset), never a live reference: attach or swap through `tier-list/attach`, never by writing
`tierList` on the tournament. Every content save goes through
`TierListHistoryService.saveState`, which refuses a stale `version` and writes a
full-snapshot revision. Diffing and the three-way pull live in `tier-list.state.ts`. The
importer (`import/`) parses pasted sheets, detects the layout and matches names; nothing is
written until the client saves the reviewed result.

**Banned and Untiered are built-in groups, never tiers** (2026-12-01): banned is the
per-Pokémon `banned` flag, untiered is no `tierId`. Nothing reads a tier's name: `GET`
returns `tierList` (custom tiers only), `banned` and, in edit mode, `untiered`; saves send
`tiers` plus a separate `banned` list. Tier names Untiered, Banned and Ban are refused
(`NotReservedTierName`). A Pokémon is draftable only through `TierList.isDraftable()`, and
Play refuses while a tier has no cost. `scripts/migrate-banned-tiers.ts` turns old tiers named
Ban/Banned into the flag.
