import { isGmaxForme, Ruleset } from "@core/data/rulesets/rulesets";
import { Specie } from "@pkmn/data";

export type FormeKind = "row" | "transformation" | "battle" | "duplicate";

type FormeIndex = {
  kind: Map<string, FormeKind>;
  rowOf: Map<string, string>;
  defaults: Map<string, string[]>;
};

const indexes = new WeakMap<Ruleset, FormeIndex>();

function isTransformation(specie: Specie): boolean {
  return (
    !!specie.isMega ||
    !!specie.isPrimal ||
    !!specie.requiredItem ||
    /Mega/.test(specie.forme ?? "") ||
    isGmaxForme(specie.forme)
  );
}

function sameBattler(a: Specie, b: Specie): boolean {
  return (
    (a.gender ?? "") === (b.gender ?? "") &&
    a.types.join("/") === b.types.join("/") &&
    JSON.stringify(a.baseStats) === JSON.stringify(b.baseStats) &&
    JSON.stringify(a.abilities) === JSON.stringify(b.abilities)
  );
}

function sourcesOf(ruleset: Ruleset, specie: Specie): string[] {
  const names = ([] as string[]).concat(specie.battleOnly ?? []);
  return names.flatMap((name) => {
    const id = ruleset.species.get(name)?.id;
    return id ? [id] : [];
  });
}

function buildIndex(ruleset: Ruleset): FormeIndex {
  const kind = new Map<string, FormeKind>();
  const rowOf = new Map<string, string>();
  const defaults = new Map<string, string[]>();
  const families = new Map<string, Specie[]>();

  for (const specie of ruleset.species) {
    const family = families.get(specie.baseSpecies) ?? [];
    family.push(specie);
    families.set(specie.baseSpecies, family);
  }

  const add = (rowId: string, formeId: string) => {
    if (rowId === formeId) return;
    const list = defaults.get(rowId) ?? [];
    if (!list.includes(formeId)) list.push(formeId);
    defaults.set(rowId, list);
  };

  for (const family of families.values()) {
    const rows: Specie[] = [];
    for (const specie of family) {
      if (specie.battleOnly) {
        kind.set(specie.id, isTransformation(specie) ? "transformation" : "battle");
        continue;
      }
      const twin = rows.find((row) => sameBattler(row, specie));
      if (twin) {
        kind.set(specie.id, "duplicate");
        rowOf.set(specie.id, twin.id);
        add(twin.id, specie.id);
        continue;
      }
      kind.set(specie.id, "row");
      rows.push(specie);
    }

    for (const specie of family) {
      if (kind.get(specie.id) !== "battle") continue;
      const sources = sourcesOf(ruleset, specie).filter(
        (id) => kind.get(id) === "row",
      );
      if (!sources.length) continue;
      rowOf.set(specie.id, sources[0]);
      for (const source of sources) add(source, specie.id);
    }

    for (const specie of family) {
      if (kind.get(specie.id) !== "transformation") continue;
      for (const source of sourcesOf(ruleset, specie)) {
        const row = kind.get(source) === "row" ? source : rowOf.get(source);
        if (!row) continue;
        add(specie.id, row);
        for (const forme of defaults.get(row) ?? [])
          if (kind.get(forme) === "battle") add(specie.id, forme);
      }
    }
  }

  return { kind, rowOf, defaults };
}

function formeIndex(ruleset: Ruleset): FormeIndex {
  let index = indexes.get(ruleset);
  if (!index) {
    index = buildIndex(ruleset);
    indexes.set(ruleset, index);
  }
  return index;
}

export function formeKind(ruleset: Ruleset, pokemonId: string): FormeKind | undefined {
  return formeIndex(ruleset).kind.get(pokemonId);
}

export function isTierRow(ruleset: Ruleset, pokemonId: string): boolean {
  const kind = formeKind(ruleset, pokemonId);
  return kind === "row" || kind === "transformation";
}

export function tierRowFor(ruleset: Ruleset, pokemonId: string): string | undefined {
  const index = formeIndex(ruleset);
  const kind = index.kind.get(pokemonId);
  if (!kind) return undefined;
  if (kind === "row" || kind === "transformation") return pokemonId;
  return index.rowOf.get(pokemonId);
}

export function defaultFormes(ruleset: Ruleset, pokemonId: string): string[] {
  return [...(formeIndex(ruleset).defaults.get(pokemonId) ?? [])];
}
