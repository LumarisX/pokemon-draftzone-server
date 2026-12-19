import {
  Tier,
  TierList,
  TierListContent,
  TierListOwner,
  TierListPokemon,
  TierListPokemonAddon,
} from "./tier-list.domain";
import { Types } from "mongoose";
import {
  TierEntity,
  TierListDocument,
  TierListOwnerEntity,
  TierListPokemonAddonEntity,
  TierListPokemonEntity,
  TierListVisibility,
} from "./tier-list.schema";

export class TierListMapper {
  static contentOf(
    doc: Pick<TierListDocument, "pokemon" | "tiers" | "banned">,
  ): TierListContent {
    const pokemon = new Map<string, TierListPokemon>();
    for (const [id, data] of doc.pokemon.entries()) {
      pokemon.set(
        id,
        new TierListPokemon({
          name: data.name,
          tierId: data.tierId?.toString(),
          notes: data.notes,
          banned: data.banned,
          formes: data.formes ? [...data.formes] : undefined,
          bannedAbilities: data.bannedAbilities?.length
            ? [...data.bannedAbilities]
            : undefined,
          addons: data.addons?.map(
            (addon) =>
              new TierListPokemonAddon({
                name: addon.name,
                cost: addon.cost,
                notes: addon.notes,
              }),
          ),
        }),
      );
    }

    return {
      pokemon,
      tiers: doc.tiers.map(
        (tier) =>
          new Tier({
            id: tier._id.toString(),
            name: tier.name,
            cost: tier.cost,
            color: tier.color,
          }),
      ),
      banned: {
        moves: [...doc.banned.moves],
        abilities: [...doc.banned.abilities],
      },
    };
  }

  static fromDatabase(
    doc: TierListDocument,
    content: TierListContent = TierListMapper.contentOf(doc),
  ): TierList {
    return new TierList({
      ...content,
      id: doc._id.toString(),
      slug: doc.slug,
      name: doc.name,
      description: doc.description,
      createdBy: doc.createdBy,
      owner: TierListMapper.ownerOf(doc),
      copiedFrom: doc.copiedFrom?.toString(),
      copiedFromVersion: doc.copiedFromVersion,
      tournamentId: doc.tournament?.toString(),
      retiredAt: doc.retiredAt,
      format: doc.format,
      ruleset: doc.ruleset,
      visibility: TierListMapper.visibilityOf(doc),
      tags: [...(doc.tags ?? [])],
      featured: doc.featured ?? false,
      official: doc.official ?? false,
      version: doc.version ?? 0,
      forkCount: doc.forkCount ?? 0,
      useCount: doc.useCount ?? 0,
      updatedAt: doc.updatedAt,
    });
  }

  static ownerOf(doc: Pick<TierListDocument, "owner">): TierListOwner {
    return doc.owner.kind === "league"
      ? { kind: "league", leagueId: String(doc.owner.league) }
      : { kind: "user", sub: doc.owner.sub ?? "" };
  }

  static toOwnerEntity(owner: TierListOwner): TierListOwnerEntity {
    return owner.kind === "league"
      ? { kind: "league", league: new Types.ObjectId(owner.leagueId) }
      : { kind: "user", sub: owner.sub };
  }

  static visibilityOf(doc: Pick<TierListDocument, "settings">): TierListVisibility {
    return (
      doc.settings?.visibility ?? (doc.settings?.isPublic ? "public" : "private")
    );
  }

  static toSettingsPayload(tierList: TierList) {
    return {
      name: tierList.name,
      description: tierList.description,
      visibility: tierList.visibility,
      tags: tierList.tags,
      format: tierList.format.name,
      ruleset: tierList.ruleset.name,
      isTournamentCopy: tierList.isTournamentCopy,
    };
  }

  static toTierEntities(tiers: readonly Tier[]): TierEntity[] {
    return tiers.map((tier) => ({
      _id: new Types.ObjectId(tier.id),
      name: tier.name,
      cost: tier.cost,
      color: tier.color,
    }));
  }

  static toPokemonEntityMap(
    pokemon: ReadonlyMap<string, TierListPokemon>,
  ): Map<string, TierListPokemonEntity> {
    const entries = new Map<string, TierListPokemonEntity>();
    for (const [id, data] of pokemon.entries()) {
      entries.set(id, {
        name: data.name,
        tierId: data.tierId ? new Types.ObjectId(data.tierId) : undefined,
        notes: data.notes,
        banned: data.banned,
        formes: data.formes?.length ? [...data.formes] : undefined,
        bannedAbilities: data.bannedAbilities?.length
          ? [...data.bannedAbilities]
          : undefined,
        addons: data.addons?.map(
          (addon): TierListPokemonAddonEntity => ({
            name: addon.name,
            cost: addon.cost,
            notes: addon.notes,
          }),
        ),
      });
    }
    return entries;
  }
}
