export const KO_NOTE_MAX_LENGTH = 200;
export const MAX_KOS_PER_GAME = 60;

export interface KoRef<S extends string = string> {
  team: S;
  pokemon: string;
}

export interface Ko<S extends string = string> {
  victim: KoRef<S>;
  attacker?: KoRef<S>;
  indirect: boolean;
  note?: string;
}

export interface KoCounts {
  direct: number;
  indirect: number;
  teammate: number;
}

function isSameRef(a: KoRef, b: KoRef): boolean {
  return a.team === b.team && a.pokemon === b.pokemon;
}

export function koCountsFor<S extends string>(
  kos: readonly Ko<S>[],
  side: S,
  pokemon: string,
): KoCounts {
  const self: KoRef<S> = { team: side, pokemon };
  const counts: KoCounts = { direct: 0, indirect: 0, teammate: 0 };
  for (const ko of kos) {
    if (!ko.attacker || !isSameRef(ko.attacker, self)) continue;
    if (isSameRef(ko.victim, self)) continue;
    if (ko.victim.team === side) counts.teammate += 1;
    else if (ko.indirect) counts.indirect += 1;
    else counts.direct += 1;
  }
  return counts;
}

export function hasUniqueVictims(kos: unknown): boolean {
  if (!Array.isArray(kos)) return true;
  const victims = kos.map(
    (ko) => `${ko?.victim?.team}:${ko?.victim?.pokemon}`,
  );
  return new Set(victims).size === victims.length;
}

export function copyKos<S extends string>(kos: readonly Ko<S>[]): Ko<S>[] {
  const ref = (value: KoRef<S>): KoRef<S> => ({
    team: value.team,
    pokemon: value.pokemon,
  });
  return kos.map((ko) => {
    const copied: Ko<S> = { victim: ref(ko.victim), indirect: !!ko.indirect };
    if (ko.attacker) copied.attacker = ref(ko.attacker);
    const note = ko.note?.trim();
    if (note) copied.note = note;
    return copied;
  });
}

export function koPokemon<S extends string>(kos: readonly Ko<S>[]): KoRef<S>[] {
  return kos.flatMap((ko) => (ko.attacker ? [ko.victim, ko.attacker] : [ko.victim]));
}
