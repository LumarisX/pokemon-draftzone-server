import { VersionedCache } from "@core/cache/versioned-cache";
import { inTransaction } from "@core/database/transaction-runner";
import { getRuleset } from "@core/data/rulesets/rulesets";
import { LeagueRole } from "@modules/league/league-access";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { toID } from "@pkmn/data";
import { Model, PipelineStage, Types } from "mongoose";
import {
  TierList,
  TierListAccess,
  TierListContent,
  TierListOwner,
} from "./tier-list.domain";
import { TierListMapper } from "./tier-list.mapper";
import {
  ownedByUser,
  TierListDocument,
  TierListEntity,
  TierListVisibility,
} from "./tier-list.schema";
import { TierListState } from "./tier-list.state";

export type TierListScope = "mine" | "leagues" | "public" | "featured";
export type TierListSort = "updated" | "forks" | "uses" | "name";

export type TierListSummaryOwner =
  | { kind: "user"; sub?: string }
  | { kind: "league"; id: string; slug: string | null; name: string | null };

export type TierListSummaryTournament = {
  id: string;
  name: string | null;
  tournamentSlug: string | null;
  leagueSlug: string | null;
};

export type TierListSummary = {
  id: string;
  slug: string;
  name: string;
  description?: string;
  authorName?: string;
  owner: TierListSummaryOwner;
  tournament: TierListSummaryTournament | null;
  format: string;
  ruleset: string;
  tags: string[];
  tierCount: number;
  pokemonCount: number;
  visibility: TierListVisibility;
  featured: boolean;
  official: boolean;
  forkCount: number;
  useCount: number;
  copiedFrom?: { slug: string; name: string } | null;
  access: TierListAccess;
  topPokemon: { id: string; name: string }[];
  updatedAt?: Date;
};

export type BrowseFilter = {
  sub?: string;
  leagueRoles: Map<string, LeagueRole>;
  publicTournamentIds?: string[];
  scope: TierListScope;
  query?: string;
  format?: string;
  ruleset?: string;
  tag?: string;
  pokemon?: string;
  official?: boolean;
  officialFirst?: boolean;
  sort: TierListSort;
  limit: number;
  skip: number;
};

export type NewTierList = {
  name: string;
  description?: string;
  createdBy: string;
  owner: TierListOwner;
  format: string;
  ruleset: string;
  visibility?: TierListVisibility;
  tags?: string[];
  copiedFrom?: Types.ObjectId;
  copiedFromVersion?: number;
  tournament?: Types.ObjectId;
  state?: TierListState;
};

const PRESET = { tournament: { $exists: false } };

const FIRST_VERSION = 1;

const TOP_POKEMON = 8;

export const CACHED_TIER_LISTS = 50;

const WITHOUT_CONTENT = { pokemon: 0, tiers: 0, banned: 0 } as const;

export type TierListRead = { fresh?: boolean };

type PokemonSummary = {
  topPokemon: { id: string; name: string }[];
  pokemonCount: number;
};

type BrowseRow = Record<string, unknown> & {
  _pokemonCount: number;
  _topPokemon: { id: string; name: string }[];
};

export function summarizePokemon(tierList: TierList): PokemonSummary {
  const topTier = [...tierList.tiers].sort((a, b) => b.cost - a.cost)[0];
  const listed = [...tierList.pokemon.entries()].filter(
    ([, entry]) => entry.tierId && !entry.banned,
  );
  return {
    topPokemon: topTier
      ? listed
          .filter(([, entry]) => entry.tierId === topTier.id)
          .map(([id, entry]) => ({ id, name: entry.name }))
          .slice(0, TOP_POKEMON)
      : [],
    pokemonCount: listed.length,
  };
}

const BROWSE_SUMMARY_STAGES: PipelineStage[] = [
  {
    $addFields: {
      _top: {
        $reduce: {
          input: { $ifNull: ["$tiers", []] },
          initialValue: null,
          in: {
            $cond: [
              {
                $or: [
                  { $eq: ["$$value", null] },
                  { $gt: ["$$this.cost", "$$value.cost"] },
                ],
              },
              "$$this",
              "$$value",
            ],
          },
        },
      },
      _listed: {
        $filter: {
          input: { $objectToArray: { $ifNull: ["$pokemon", {}] } },
          as: "entry",
          cond: {
            $and: [
              { $ne: [{ $ifNull: ["$$entry.v.tierId", null] }, null] },
              { $ne: ["$$entry.v.banned", true] },
            ],
          },
        },
      },
    },
  },
  {
    $addFields: {
      _pokemonCount: { $size: "$_listed" },
      _topPokemon: {
        $slice: [
          {
            $map: {
              input: {
                $filter: {
                  input: "$_listed",
                  as: "entry",
                  cond: { $eq: ["$$entry.v.tierId", "$_top._id"] },
                },
              },
              as: "entry",
              in: { id: "$$entry.k", name: "$$entry.v.name" },
            },
          },
          TOP_POKEMON,
        ],
      },
    },
  },
  { $unset: ["pokemon", "_top", "_listed"] },
];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function atVersion(version: number) {
  return version === 0
    ? { $or: [{ version: 0 }, { version: { $exists: false } }] }
    : { version };
}

@Injectable()
export class TierListRepository {
  private readonly contents = new VersionedCache<TierListContent | null>(
    CACHED_TIER_LISTS,
  );

  constructor(
    @InjectModel(TierListEntity.name)
    private readonly tierListModel: Model<TierListDocument>,
  ) {}

  async findById(
    idOrSlug: string,
    { fresh = false }: TierListRead = {},
  ): Promise<TierList> {
    if (fresh || inTransaction())
      return TierListMapper.fromDatabase(await this.findDocument(idOrSlug));

    const header = await this.findDocument(idOrSlug, WITHOUT_CONTENT);
    const content = await this.contents.get(
      header.id,
      String(header.version ?? 0),
      () => this.loadContent(header),
    );
    return content
      ? TierListMapper.fromDatabase(header, content)
      : this.findById(header.id, { fresh: true });
  }

  private async loadContent(
    header: TierListDocument,
  ): Promise<TierListContent | null> {
    const doc = await this.tierListModel
      .findOne({ _id: header._id, ...atVersion(header.version ?? 0) })
      .select("pokemon tiers banned")
      .exec();
    return doc && TierListMapper.contentOf(doc);
  }

  async findManyByIds(tierListIds: string[]): Promise<Map<string, TierList>> {
    const ids = [...new Set(tierListIds.filter(Boolean))];
    if (ids.length === 0) return new Map();
    const docs = await this.tierListModel.find({ _id: { $in: ids } }).exec();
    return new Map(
      docs.map((doc) => [doc._id.toString(), TierListMapper.fromDatabase(doc)]),
    );
  }

  async findRosterFormes(
    rosters: { tierListId: string; pokemonIds: string[] }[],
  ): Promise<Map<string, Map<string, { id: string; name: string }[]>>> {
    const wanted = new Map<string, Set<string>>();
    for (const roster of rosters) {
      if (!Types.ObjectId.isValid(roster.tierListId)) continue;
      const ids = wanted.get(roster.tierListId) ?? new Set<string>();
      for (const pokemonId of roster.pokemonIds)
        if (/^[a-z0-9]+$/.test(pokemonId)) ids.add(pokemonId);
      wanted.set(roster.tierListId, ids);
    }
    const pokemonIds = [...new Set([...wanted.values()].flatMap((ids) => [...ids]))];
    if (wanted.size === 0 || pokemonIds.length === 0) return new Map();

    const docs = await this.tierListModel
      .find({ _id: { $in: [...wanted.keys()] } })
      .select(["ruleset", ...pokemonIds.map((id) => `pokemon.${id}.formes`)])
      .lean<
        {
          _id: Types.ObjectId;
          ruleset: string;
          pokemon?: Record<string, { formes?: string[] }>;
        }[]
      >()
      .exec();

    return new Map(
      docs.map((doc) => {
        const species = getRuleset(doc.ruleset).species;
        const formes = new Map<string, { id: string; name: string }[]>();
        for (const [pokemonId, entry] of Object.entries(doc.pokemon ?? {})) {
          if (!entry.formes?.length) continue;
          formes.set(
            pokemonId,
            entry.formes.map((formeId) => ({
              id: formeId,
              name: species.get(formeId)?.name ?? formeId,
            })),
          );
        }
        return [doc._id.toString(), formes];
      }),
    );
  }

  async findDocument(
    idOrSlug: string,
    projection?: Record<string, 0 | 1>,
  ): Promise<TierListDocument> {
    const doc = Types.ObjectId.isValid(idOrSlug)
      ? await this.tierListModel.findById(idOrSlug, projection).exec()
      : await this.tierListModel
          .findOne({ slug: { $eq: idOrSlug } }, projection)
          .exec();
    if (!doc) throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
    return doc;
  }

  async findSlugAndName(
    tierListId: string | undefined,
  ): Promise<{ slug: string; name: string } | null> {
    if (!tierListId || !Types.ObjectId.isValid(tierListId)) return null;
    const doc = await this.tierListModel
      .findById(tierListId)
      .select("slug name")
      .lean()
      .exec();
    return doc ? { slug: doc.slug, name: doc.name } : null;
  }

  async browse(
    filter: BrowseFilter,
  ): Promise<{ rows: TierListSummary[]; total: number }> {
    const conditions: Record<string, unknown>[] = [];

    if (filter.scope === "mine") {
      if (!filter.sub) return { rows: [], total: 0 };
      conditions.push(PRESET, ownedByUser(filter.sub));
    } else if (filter.scope === "leagues") {
      const leagueIds = [...filter.leagueRoles.keys()];
      if (!filter.sub || !leagueIds.length) return { rows: [], total: 0 };
      conditions.push(PRESET, {
        "owner.kind": { $eq: "league" as const },
        "owner.league": { $in: leagueIds.map((id) => new Types.ObjectId(id)) },
      });
    } else if (filter.scope === "featured") {
      conditions.push(PRESET, { "settings.isPublic": true }, { featured: true });
    } else {
      const tournamentIds = (filter.publicTournamentIds ?? []).map(
        (id) => new Types.ObjectId(id),
      );
      conditions.push({
        $or: [
          { ...PRESET, "settings.isPublic": true },
          ...(tournamentIds.length
            ? [
                {
                  tournament: { $in: tournamentIds },
                  retiredAt: { $exists: false },
                  $or: [
                    { copiedFrom: { $exists: false } },
                    { version: { $gt: FIRST_VERSION } },
                  ],
                },
              ]
            : []),
        ],
      });
    }

    if (filter.format) conditions.push({ format: { $eq: filter.format } });
    if (filter.ruleset) conditions.push({ ruleset: { $eq: filter.ruleset } });
    if (filter.tag) conditions.push({ tags: { $eq: normalizeTag(filter.tag) } });
    if (filter.official) conditions.push({ official: true });
    if (filter.pokemon) {
      const id = toID(filter.pokemon);
      if (id) conditions.push({ [`pokemon.${id}.tierId`]: { $exists: true } });
    }
    if (filter.query?.trim()) {
      const pattern = { $regex: escapeRegex(filter.query.trim()), $options: "i" };
      conditions.push({
        $or: [{ name: pattern }, { description: pattern }, { tags: pattern }],
      });
    }

    const order: Record<string, 1 | -1> =
      filter.sort === "forks"
        ? { forkCount: -1, updatedAt: -1 }
        : filter.sort === "uses"
          ? { useCount: -1, updatedAt: -1 }
          : filter.sort === "name"
            ? { name: 1 }
            : { updatedAt: -1 };
    const sort: Record<string, 1 | -1> = filter.officialFirst
      ? { official: -1, ...order }
      : order;

    const query = { $and: conditions };
    const [rows, total] = await Promise.all([
      this.tierListModel
        .aggregate<BrowseRow>([
          { $match: query },
          { $sort: sort },
          { $skip: filter.skip },
          { $limit: filter.limit },
          ...BROWSE_SUMMARY_STAGES,
        ])
        .exec(),
      this.tierListModel.countDocuments(query).exec(),
    ]);

    const docs = rows.map(({ _pokemonCount, _topPokemon, ...row }) => ({
      doc: this.tierListModel.hydrate({ ...row, pokemon: {} }),
      pokemonCount: _pokemonCount,
      topPokemon: _topPokemon,
    }));
    const sources = await this.sourcesFor(
      docs.map(({ doc }) => doc),
      filter.sub,
      filter.leagueRoles,
    );
    return {
      rows: docs.map(({ doc, pokemonCount, topPokemon }) =>
        this.toSummary(doc, filter.sub, filter.leagueRoles, sources, {
          pokemonCount,
          topPokemon,
        }),
      ),
      total,
    };
  }

  private async sourcesFor(
    docs: TierListDocument[],
    sub: string | undefined,
    leagueRoles: Map<string, LeagueRole>,
  ): Promise<Map<string, { slug: string; name: string; visible: boolean }>> {
    const ids = [
      ...new Set(
        docs
          .map((doc) => doc.copiedFrom?.toString())
          .filter((id): id is string => !!id),
      ),
    ];
    if (!ids.length) return new Map();
    const found = await this.tierListModel
      .find({ _id: { $in: ids } })
      .select("slug name settings tournament owner")
      .lean()
      .exec();
    return new Map(
      found.map((doc) => {
        const owner = TierListMapper.ownerOf(doc as TierListDocument);
        const ownerSees =
          owner.kind === "league"
            ? leagueRoles.has(owner.leagueId)
            : owner.sub === sub;
        return [
          doc._id.toString(),
          {
            slug: doc.slug,
            name: doc.name,
            visible:
              !doc.tournament &&
              (ownerSees ||
                TierListMapper.visibilityOf(doc as TierListDocument) !== "private"),
          },
        ];
      }),
    );
  }

  toSummary(
    doc: TierListDocument,
    sub: string | undefined,
    leagueRoles: Map<string, LeagueRole> = new Map(),
    sources: Map<string, { slug: string; name: string; visible: boolean }> = new Map(),
    counted?: PokemonSummary,
  ): TierListSummary {
    const tierList = TierListMapper.fromDatabase(doc);
    const leagueId =
      tierList.owner.kind === "league" ? tierList.owner.leagueId : null;
    const access = tierList.tournamentId
      ? "view"
      : tierList.ownerAccess(
          sub,
          leagueId ? (leagueRoles.get(leagueId) ?? null) : null,
        );
    const source = doc.copiedFrom
      ? sources.get(doc.copiedFrom.toString())
      : undefined;
    const { topPokemon, pokemonCount: tiered } =
      counted ?? summarizePokemon(tierList);

    return {
      id: tierList.id,
      slug: tierList.slug,
      name: tierList.name,
      description: tierList.description,
      owner:
        tierList.owner.kind === "league"
          ? { kind: "league", id: tierList.owner.leagueId, slug: null, name: null }
          : { kind: "user", sub: tierList.owner.sub },
      tournament: tierList.tournamentId
        ? {
            id: tierList.tournamentId,
            name: null,
            tournamentSlug: null,
            leagueSlug: null,
          }
        : null,
      format: tierList.format.name,
      ruleset: tierList.ruleset.name,
      tags: tierList.tags,
      tierCount: tierList.tiers.length,
      pokemonCount: tiered,
      visibility: tierList.visibility,
      featured: tierList.featured,
      official: tierList.official,
      forkCount: tierList.forkCount,
      useCount: tierList.useCount,
      copiedFrom: !doc.copiedFrom
        ? undefined
        : source?.visible
          ? { slug: source.slug, name: source.name }
          : null,
      access,
      topPokemon,
      updatedAt: tierList.updatedAt,
    };
  }

  async create(input: NewTierList): Promise<TierList> {
    const state = input.state;
    const visibility = input.visibility ?? "private";
    const [doc] = await this.tierListModel.create([
      {
        name: input.name,
        description: input.description,
        createdBy: input.createdBy,
        owner: TierListMapper.toOwnerEntity(input.owner),
        format: input.format,
        ruleset: input.ruleset,
        copiedFrom: input.copiedFrom,
        copiedFromVersion: input.copiedFromVersion,
        tournament: input.tournament,
        tags: input.tags ?? [],
        tiers: state
          ? state.tiers.map((tier) => ({
              _id: new Types.ObjectId(tier.id),
              name: tier.name,
              cost: tier.cost,
              color: tier.color,
            }))
          : [],
        pokemon: state
          ? new Map(
              Object.entries(state.pokemon).map(([id, entry]) => [
                id,
                {
                  ...entry,
                  tierId: entry.tierId
                    ? new Types.ObjectId(entry.tierId)
                    : undefined,
                },
              ]),
            )
          : new Map(),
        banned: state?.banned ?? { moves: [], abilities: [] },
        settings: { isPublic: visibility === "public", visibility },
        version: 1,
      },
    ]);
    return TierListMapper.fromDatabase(doc);
  }

  async saveContent(tierList: TierList, expectedVersion: number): Promise<number> {
    const doc = await this.tierListModel
      .findOneAndUpdate(
        { _id: tierList.id, ...atVersion(expectedVersion) },
        {
          $set: {
            tiers: TierListMapper.toTierEntities(tierList.tiers),
            pokemon: TierListMapper.toPokemonEntityMap(tierList.pokemon),
            banned: tierList.banned,
          },
          $inc: { version: 1 },
        },
        { returnDocument: "after", projection: { version: 1 } },
      )
      .exec();
    if (!doc) {
      const exists = await this.tierListModel.exists({ _id: tierList.id });
      if (!exists) throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
      throw new PDZError(ErrorCodes.TIER_LIST.STALE);
    }
    return doc.version;
  }

  async updateSettings(
    tierListId: string,
    update: Partial<{
      name: string;
      description: string | null;
      tags: string[];
      format: string;
      ruleset: string;
      visibility: TierListVisibility;
    }>,
  ): Promise<TierList> {
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, ""> = {};
    if (update.name !== undefined) $set.name = update.name;
    if (update.description !== undefined) {
      if (update.description) $set.description = update.description;
      else $unset.description = "";
    }
    if (update.tags !== undefined) $set.tags = update.tags;
    if (update.format !== undefined) $set.format = update.format;
    if (update.ruleset !== undefined) $set.ruleset = update.ruleset;
    if (update.visibility !== undefined) {
      $set["settings.visibility"] = update.visibility;
      $set["settings.isPublic"] = update.visibility === "public";
      if (update.visibility !== "public") $set.official = false;
    }
    const doc = await this.tierListModel
      .findByIdAndUpdate(
        tierListId,
        { $set, ...(Object.keys($unset).length && { $unset }) },
        { returnDocument: "after" },
      )
      .exec();
    if (!doc) throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
    return TierListMapper.fromDatabase(doc);
  }

  async setFeatured(tierListId: string, featured: boolean): Promise<void> {
    await this.tierListModel
      .updateOne({ _id: tierListId }, { $set: { featured } })
      .exec();
  }

  async setOfficial(tierListId: string, official: boolean): Promise<void> {
    await this.tierListModel
      .updateOne({ _id: tierListId }, { $set: { official } })
      .exec();
  }

  async moveToLeague(
    tierListId: string,
    from: string,
    leagueId: string,
  ): Promise<boolean> {
    const result = await this.tierListModel
      .updateOne(
        { _id: tierListId, ...PRESET, ...ownedByUser(from) },
        {
          $set: {
            owner: { kind: "league", league: new Types.ObjectId(leagueId) },
          },
        },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  async incrementForkCount(tierListId: string): Promise<void> {
    await this.tierListModel
      .updateOne({ _id: tierListId }, { $inc: { forkCount: 1 } })
      .exec();
  }

  async incrementUseCount(tierListId: string): Promise<void> {
    await this.tierListModel
      .updateOne({ _id: tierListId }, { $inc: { useCount: 1 } })
      .exec();
  }

  async retire(tierListId: string): Promise<void> {
    await this.tierListModel
      .updateOne({ _id: tierListId }, { $set: { retiredAt: new Date() } })
      .exec();
  }

  async setCopiedFromVersion(tierListId: string, version: number): Promise<void> {
    await this.tierListModel
      .updateOne({ _id: tierListId }, { $set: { copiedFromVersion: version } })
      .exec();
  }

  async countCopiesOf(tierListId: string): Promise<number> {
    return this.tierListModel
      .countDocuments({ copiedFrom: new Types.ObjectId(tierListId) })
      .exec();
  }

  async deleteById(tierListId: string): Promise<void> {
    const result = await this.tierListModel
      .findByIdAndDelete(tierListId)
      .exec();
    if (!result) throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND);
  }
}

export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 24);
}
