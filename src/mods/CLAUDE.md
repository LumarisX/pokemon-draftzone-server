# Dex mods

## Vendored Showdown mods

`ps-vendor.ts` fetches a mod's data tables from `raw.githubusercontent.com/smogon/pokemon-showdown`
at a **pinned commit** and emits them as TypeScript. `champions/` and `legends/` use it. Both
are **generated**: run `npm run gen:champions` / `npm run gen:legends`, never hand-edit the
output. Every generated directory exports a `SOURCE` naming its upstream path and ref, and the
specs assert it.

Two traps when composing a vendored mod into a `Dex.mod`:

- The species table key is **`Species`**, not `Pokedex`, and the parent dex comes from
  `Scripts`: a mod with no `Scripts.gen` resolves its parent wrong and silently inherits
  nothing.
- A table entry **replaces** the parent entry unless it carries `inherit: true`. Upstream
  uses that flag inconsistently: `gen9legends` formats-data entries set only `isNonstandard`,
  so applying them verbatim strips every `tier`. `legends/index.ts` adds `inherit: true` to
  that table for exactly this reason.

## Champions regulations

Each regulation is its own dex mod, not one dex filtered by an allowlist, in
`champions/{ma,mb,mc,md}/`. M-D is the head regulation (upstream's `data/mods/champions`),
M-C a full copy pinned to its last commit before M-D landed, M-B a delta over M-D
(upstream's `championsregmb`), M-A a delta over M-B. Legality comes from upstream's own
`isNonstandard`/`tier` data, so a regulation gates its own species, items and moves (Iron Ball
is absent in M-A, Salamencite only from M-C, `strengthsap` has different PP either side of
M-C). Champions NatDex reads from M-D.

- **Never derive an older regulation from a moving base.** `@pkmn/mods/champions` tracks
  whatever is current upstream; only the head regulation may float.
- **Upstream keeps just one historical regulation.** It keeps M-B (VGC 2026) and dropped M-A
  and M-C as each was replaced, so both are pinned to their final commits. When the next
  regulation lands, pin the outgoing head *before* moving `MASTER`.
- **Abilities and base species are not vendored.** They come from `@pkmn/mods` and
  `@pkmn/dex` 0.11.0, which predate M-D. `champions/pending-pkmn.ts` carries what upstream
  added since (Mega Heatran's and Mega Tatsugiri's abilities, Special Order, the changed
  ability text) and applies to M-D only. Delete it once `@pkmn` publishes M-D, after pinning
  M-C's abilities, or M-C will float to M-D's.

`CHAMPIONS_EXISTS` treats any `isNonstandard` item as illegal, unlike `_exists`, which exempts
`Past` items with an `itemUser`: right for NatDex, wrong for a regulation.

## ZA National Dex

A full national dex roster (1304 species) under Legends: Z-A data where it exists. The 503
Z-A-native species use Z-A movepools (about half of gen 9's), and Mega Starmie, Mawile and
Medicham use Z-A's higher Attack. Everything else falls back to gen 9.

**Do not apply `legends/za/formats-data.ts` as ruleset legality.** It marks the 588 non-Z-A
species `Past`, which would cut the roster to ~500 and break every stored draft using one
(510 documents at the last sweep). It is exported as `LEGENDS_ZA_NATIVE_SPECIES` for the
"native to Z-A" question only.

It is unrelated to Champions: `gen9legends` declares `inherit: 'gen9'` and `champions` ships
no pokedex override, so Champions uses the *base* mega stats. Don't cross-apply their data.
