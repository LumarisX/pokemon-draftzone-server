import { getName } from "@modules/data/domain/pokedex";
import { TierList } from "@modules/tier-list/tier-list.domain";

export function rosterRow(
  pokemon: { id: string; addons?: string[] },
  tierList: TierList,
) {
  return {
    id: pokemon.id,
    name: getName(pokemon.id),
    cost: tierList.getPokemonCost(pokemon.id, pokemon.addons),
    draftFormes: tierList.getPokemonFormes(pokemon.id),
    ...(tierList.hasPokemon(pokemon.id)
      ? {}
      : { missingFromTierList: true as const }),
  };
}

export function pokemonTierLookup(
  tierList: TierList,
): (pokemonId: string) => { tier: string; tierRank: number } | undefined {
  const baseOf = new Map<string, string>();
  for (const [id, entry] of tierList.pokemon)
    for (const forme of entry.formes ?? [])
      if (!tierList.pokemon.has(forme)) baseOf.set(forme, id);
  return (pokemonId) => {
    const tier = tierList.getPokemonTier(baseOf.get(pokemonId) ?? pokemonId);
    if (!tier) return undefined;
    return { tier: tier.name, tierRank: tierList.tiers.indexOf(tier) };
  };
}

export function captainRosterRow(
  pokemon: { id: string; addons?: string[] },
  tierList: TierList,
) {
  return {
    ...rosterRow(pokemon, tierList),
    capt: { tera: pokemon.addons?.includes("Tera Captain") },
  };
}
