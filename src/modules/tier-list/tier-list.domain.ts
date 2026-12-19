import { getFormat, Format } from "@core/data/formats/formats";
import { getRuleset, Ruleset } from "@core/data/rulesets/rulesets";
import {
  buildScorePool,
  getScores,
  ScoredSpecie,
  ScorePool,
  scoreEntry,
  StatScores,
} from "@modules/data/domain/specie-stats";
import { LeagueRole } from "@modules/league/league-access";
import { Types } from "mongoose";
import { defaultFormes, isTierRow } from "./tier-list.formes";
import { TierListVisibility } from "./tier-list.schema";

export const RESERVED_TIER_NAMES = ["Untiered", "Banned", "Ban"] as const;

const RESERVED_TIER_KEYS = new Set(
  RESERVED_TIER_NAMES.map((name) => name.toLowerCase()),
);

export function isReservedTierName(name: string): boolean {
  return RESERVED_TIER_KEYS.has(name.trim().toLowerCase());
}

export class TierListPokemonAddon {
  name: string;
  cost: number;
  notes?: string;

  constructor(props: { name: string; cost: number; notes?: string }) {
    this.name = props.name;
    this.cost = props.cost;
    this.notes = props.notes;
  }
}

export class TierListPokemon {
  name: string;
  tierId?: string;
  notes?: string;
  addons?: TierListPokemonAddon[];
  banned?: boolean;
  formes?: string[];
  bannedAbilities?: string[];

  constructor(props: {
    name: string;
    tierId?: string;
    notes?: string;
    addons?: TierListPokemonAddon[];
    banned?: boolean;
    formes?: string[];
    bannedAbilities?: string[];
  }) {
    this.name = props.name;
    this.tierId = props.tierId;
    this.notes = props.notes;
    this.addons = props.addons;
    this.banned = props.banned;
    this.formes = props.formes;
    this.bannedAbilities = props.bannedAbilities;
  }
}

export class Tier {
  id: string;
  name: string;
  cost: number;
  color?: string;

  constructor(props: {
    id: string;
    name: string;
    cost: number;
    color?: string;
  }) {
    this.id = props.id;
    this.name = props.name;
    this.cost = props.cost;
    this.color = props.color;
  }
}

export class DraftCount {
  min: number;
  max: number;

  constructor(props: { min: number; max: number }) {
    this.min = props.min;
    this.max = props.max;
  }
}

export type TierListAccess = "manage" | "edit" | "view" | "none";

export type TierListOwner =
  | { kind: "user"; sub: string }
  | { kind: "league"; leagueId: string };

export function upstreamOf(source: {
  id: string;
  version: number;
  tournamentId?: string;
  copiedFrom?: string;
  copiedFromVersion?: number;
}): { id: string; version?: number } {
  if (source.tournamentId && source.copiedFrom)
    return { id: source.copiedFrom, version: source.copiedFromVersion };
  return { id: source.id, version: source.version };
}

export type ClientTierPokemonInput = {
  id: string;
  name: string;
  notes?: string;
  bannedAbilities?: string[];
  formes?: string[];
};

export type ClientTierInput = {
  id?: string;
  name: string;
  cost: number;
  pokemon: ClientTierPokemonInput[];
};

export type TierListContent = {
  readonly pokemon: ReadonlyMap<string, TierListPokemon>;
  readonly tiers: readonly Tier[];
  readonly banned: {
    readonly moves: readonly string[];
    readonly abilities: readonly string[];
  };
};

export class TierList {
  id: string;
  slug: string;
  name: string;
  description?: string;
  createdBy: string;
  owner: TierListOwner;
  copiedFrom?: string;
  copiedFromVersion?: number;
  tournamentId?: string;
  retiredAt?: Date;
  pokemon: TierListContent["pokemon"];
  tiers: TierListContent["tiers"];
  banned: TierListContent["banned"];
  format: Format;
  ruleset: Ruleset;
  visibility: TierListVisibility;
  tags: string[];
  featured: boolean;
  official: boolean;
  version: number;
  forkCount: number;
  useCount: number;
  updatedAt?: Date;

  constructor(props: {
    id: string;
    slug: string;
    name: string;
    description?: string;
    createdBy: string;
    owner: TierListOwner;
    copiedFrom?: string;
    copiedFromVersion?: number;
    tournamentId?: string;
    retiredAt?: Date;
    pokemon: TierListContent["pokemon"];
    tiers: TierListContent["tiers"];
    banned: TierListContent["banned"];
    format: string;
    ruleset: string;
    visibility?: TierListVisibility;
    tags?: string[];
    featured?: boolean;
    official?: boolean;
    version?: number;
    forkCount?: number;
    useCount?: number;
    updatedAt?: Date;
  }) {
    this.id = props.id;
    this.slug = props.slug;
    this.name = props.name;
    this.description = props.description;
    this.createdBy = props.createdBy;
    this.owner = props.owner;
    this.copiedFrom = props.copiedFrom;
    this.copiedFromVersion = props.copiedFromVersion;
    this.tournamentId = props.tournamentId;
    this.retiredAt = props.retiredAt;
    this.pokemon = props.pokemon;
    this.tiers = props.tiers;
    this.banned = props.banned;
    this.format = getFormat(props.format);
    this.ruleset = getRuleset(props.ruleset);
    this.visibility = props.visibility ?? "private";
    this.tags = props.tags ?? [];
    this.featured = props.featured ?? false;
    this.official = props.official ?? false;
    this.version = props.version ?? 0;
    this.forkCount = props.forkCount ?? 0;
    this.useCount = props.useCount ?? 0;
    this.updatedAt = props.updatedAt;
  }

  get isTournamentCopy(): boolean {
    return !!this.tournamentId;
  }

  isOwnedBy(sub: string | undefined): boolean {
    return !!sub && this.owner.kind === "user" && this.owner.sub === sub;
  }

  ownerAccess(
    sub: string | undefined,
    leagueRole: LeagueRole | null = null,
  ): TierListAccess {
    if (this.owner.kind === "league" ? !!leagueRole : this.isOwnedBy(sub))
      return "manage";
    return this.visibility === "private" ? "none" : "view";
  }

  getTierById(tierId: string | undefined): Tier | undefined {
    if (!tierId) return undefined;
    return this.tiers.find((tier) => tier.id === tierId);
  }

  getPokemonTier(pokemonId: string): Tier | undefined {
    return this.getTierById(this.pokemon.get(pokemonId)?.tierId);
  }

  isDraftable(pokemonId: string): boolean {
    const entry = this.pokemon.get(pokemonId);
    return !!entry && !entry.banned && !!this.getTierById(entry.tierId);
  }

  unpricedTiers(): Tier[] {
    return this.tiers.filter((tier) => !Number.isFinite(tier.cost));
  }

  hasPokemon(pokemonId: string): boolean {
    return this.pokemon.has(pokemonId);
  }

  getPokemonCost(pokemonId: string, addonNames?: string[]): number | undefined {
    const pokemon = this.pokemon.get(pokemonId);
    if (!pokemon) return undefined;

    if (addonNames?.length && pokemon.addons) {
      const addon = pokemon.addons.find((a) => a.name === addonNames[0]);
      if (addon) return addon.cost;
    }

    return this.getTierById(pokemon.tierId)?.cost;
  }

  getPokemonIds(): string[] {
    return Array.from(this.pokemon.keys());
  }

  getPokemonFormeIds(pokemonId: string): string[] | undefined {
    const formes = this.pokemon.get(pokemonId)?.formes;
    return formes?.length ? [...formes] : undefined;
  }

  getPokemonFormes(
    pokemonId: string,
  ): { id: string; name: string }[] | undefined {
    return this.getPokemonFormeIds(pokemonId)?.map((formeId) => ({
      id: formeId,
      name: this.ruleset.species.get(formeId)?.name ?? formeId,
    }));
  }

  bannedAbilitiesFor(pokemonId: string): string[] {
    return [
      ...new Set([
        ...this.banned.abilities,
        ...(this.pokemon.get(pokemonId)?.bannedAbilities ?? []),
      ]),
    ];
  }

  applyTierUpdate(
    clientTiers: ClientTierInput[],
    clientBanned: ClientTierPokemonInput[] = [],
    listBans: { moves?: string[]; abilities?: string[] } = {},
  ): void {
    this.banned = {
      moves: [...new Set(listBans.moves ?? this.banned.moves)],
      abilities: [...new Set(listBans.abilities ?? this.banned.abilities)],
    };
    const ownBans = (pokemon: ClientTierPokemonInput) => {
      const own = new Set(pokemon.bannedAbilities);
      for (const ability of this.banned.abilities) own.delete(ability);
      return own.size ? [...own] : undefined;
    };
    const existingTierMap = new Map(this.tiers.map((t) => [t.id, t]));
    const nextTiers = clientTiers.map((tier) => {
      const existing = tier.id ? existingTierMap.get(tier.id) : undefined;
      return {
        input: tier,
        tier: new Tier({
          id: existing?.id ?? new Types.ObjectId().toString(),
          name: tier.name,
          cost: tier.cost,
          color: existing?.color,
        }),
      };
    });
    this.tiers = nextTiers.map((entry) => entry.tier);

    const pokemonMap = new Map<string, TierListPokemon>();
    const submitted = new Set([
      ...clientTiers.flatMap((tier) => tier.pokemon.map((pokemon) => pokemon.id)),
      ...clientBanned.map((pokemon) => pokemon.id),
    ]);
    const formesFor = (pokemon: ClientTierPokemonInput) => {
      const existing = this.pokemon.get(pokemon.id);
      const placed = !!existing && (!!existing.tierId || !!existing.banned);
      const formes =
        pokemon.formes ??
        (placed
          ? undefined
          : defaultFormes(this.ruleset, pokemon.id).filter(
              (forme) =>
                isTierRow(this.ruleset, forme) || !submitted.has(forme),
            ));
      return formes?.length ? formes : undefined;
    };

    for (const { input: tier, tier: resolvedTier } of nextTiers) {
      for (const pokemon of tier.pokemon) {
        const existingData = this.pokemon.get(pokemon.id);
        pokemonMap.set(
          pokemon.id,
          new TierListPokemon({
            name: pokemon.name,
            tierId: resolvedTier.id,
            notes: pokemon.notes,
            addons: existingData?.addons,
            formes: formesFor(pokemon),
            bannedAbilities: ownBans(pokemon),
          }),
        );
      }
    }

    const keptTierIds = new Set(this.tiers.map((tier) => tier.id));
    for (const pokemon of clientBanned) {
      const existingData = this.pokemon.get(pokemon.id);
      const tierId = existingData?.tierId;
      pokemonMap.set(
        pokemon.id,
        new TierListPokemon({
          name: pokemon.name,
          tierId: tierId && keptTierIds.has(tierId) ? tierId : undefined,
          banned: true,
          notes: pokemon.notes,
          addons: existingData?.addons,
          formes: formesFor(pokemon),
          bannedAbilities: ownBans(pokemon),
        }),
      );
    }

    this.pokemon = pokemonMap;
  }
}

export function tierListScorer(
  tierList: TierList,
): (
  specie: ScoredSpecie & { bannedAbilities: readonly string[] },
) => StatScores {
  const pool = tierListScorePool(tierList);
  return (specie) =>
    getScores(
      scoreEntry(specie, tierList.ruleset.species, specie.bannedAbilities),
      pool,
    );
}

export function tierListScorePool(tierList: TierList): ScorePool {
  const tierIds = new Set(tierList.tiers.map((tier) => tier.id));
  const entries = Array.from(tierList.pokemon.entries())
    .filter(
      ([, entry]) => !entry.banned && !!entry.tierId && tierIds.has(entry.tierId),
    )
    .map(([id]) => tierList.ruleset.species.get(id))
    .filter((specie) => !!specie)
    .map((specie) =>
      scoreEntry(
        specie,
        tierList.ruleset.species,
        tierList.bannedAbilitiesFor(specie.id),
      ),
    );
  return buildScorePool(entries, tierList.ruleset.types);
}
