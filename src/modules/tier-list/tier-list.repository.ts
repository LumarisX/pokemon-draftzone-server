import { VersionedCache } from "@core/cache/versioned-cache";
import { inTransaction } from "@core/database/transaction-runner";
import { getFormat } from "@core/data/formats/formats";
import { getRuleset } from "@core/data/rulesets/rulesets";
import { getBST } from "@modules/data/domain/specie-stats";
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
} from "./tier-list.domain";
import { TierListMapper } from "./tier-list.mapper";
import {
  ownedByUser,
  TierListDocument,
  TierListEntity,
  TierListVisibility,
} from "./tier-list.schema";
import { TierListRevisionRepository } from "./tier-list-revision.repository";
import { contentOfState, TierListState } from "./tier-list.state";

export type TierListScope =
  | "mine"
  | "leagues"
  | "saved"
  | "public"
  | "featured";
export type TierListSort = "updated" | "forks" | "uses" | "name";

export type TierListSummary = {
  id: string;
  slug: string;
  name: string;
  description?: string;
  owner: string;
  editableBy?: string;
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
  preview?: PreviewTier[];
  updatedAt?: Date;
};

export type PreviewTier = {
  name: string;
  cost?: number;
  pokemon: { id: string; name: string }[];
};

export type BrowseFilter = {
  sub?: string;
  leagueRoles: Map<string, LeagueRole>;
  savedIds?: ReadonlySet<string>;
  scope: TierListScope;
  query?: string;
  format?: string;
  ruleset?: string;
  tag?: string;
  pokemon?: string;
  official?: boolean;
  officialFirst?: boolean;
  featuredFirst?: boolean;
  sort: TierListSort;
  limit: number;
  skip: number;
};

export type NewTierList = {
  name: string;
  description?: string;
  createdBy: string;
  owner: string;
  editableBy?: string;
  format: string;
  ruleset: string;
  visibility?: TierListVisibility;
  tags?: string[];
  copiedFrom?: Types.ObjectId;
  copiedFromVersion?: number;
  state?: TierListState;
};

const NOT_DELETED = { deletedAt: { $exists: false } };

const TOP_POKEMON = 8;
const PREVIEW_TIERS = 5;
const PREVIEW_POKEMON = 4;

export const CACHED_TIER_LISTS = 50;

const WITHOUT_CONTENT = { pokemon: 0, tiers: 0, banned: 0 } as const;

export type TierListRead = { fresh?: boolean };

export type TierListRef = { tierListId: string; tierListVersion?: number };

type PinnedContent = {
  content: TierListContent;
  format?: string;
  ruleset?: string;
};

type RosterFormes = Record<string, { formes?: string[] }>;

export function tierListKey(ref: TierListRef): string {
  return `${ref.tierListId}@${ref.tierListVersion ?? "latest"}`;
}

function namedFormes(
  ruleset: string | undefined,
  pokemon: RosterFormes = {},
): Map<string, { id: string; name: string }[]> {
  const species = ruleset ? getRuleset(ruleset).species : null;
  const named = new Map<string, { id: string; name: string }[]>();
  for (const [pokemonId, entry] of Object.entries(pokemon))
    if (entry.formes?.length)
      named.set(
        pokemonId,
        entry.formes.map((id) => ({ id, name: species?.get(id)?.name ?? id })),
      );
  return named;
}

type PokemonSummary = {
  preview?: PreviewTier[];
  topPokemon: { id: string; name: string }[];
  pokemonCount: number;
};

type StoredTier = { name: string; cost?: number; pokemon: string[] };

type BrowseRow = Record<string, unknown> & {
  _pokemonCount: number;
  _topPokemon: { id: string; name: string }[];
  _previewTiers: StoredTier[];
};

export function previewOf(tiers: StoredTier[], rulesetId: string): PreviewTier[] {
  const { species } = getRuleset(rulesetId);
  return tiers
    .filter((tier) => tier.pokemon.length)
    .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0))
    .slice(0, PREVIEW_TIERS)
    .map((tier) => ({
      name: tier.name,
      cost: tier.cost,
      pokemon: tier.pokemon
        .map((id) => {
          const specie = species.get(id);
          return { id, name: specie?.name ?? id, bst: specie ? getBST(specie) : 0 };
        })
        .sort((a, b) => b.bst - a.bst)
        .slice(0, PREVIEW_POKEMON)
        .map(({ id, name }) => ({ id, name })),
    }));
}

export function summarizePokemon(tierList: TierList): PokemonSummary {
  const topTier = [...tierList.tiers].sort(
    (a, b) => (b.cost ?? 0) - (a.cost ?? 0),
  )[0];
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
                  {
                    $gt: [
                      { $ifNull: ["$$this.cost", 0] },
                      { $ifNull: ["$$value.cost", 0] },
                    ],
                  },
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
      _previewTiers: {
        $map: {
          input: { $ifNull: ["$tiers", []] },
          as: "tier",
          in: {
            name: "$$tier.name",
            cost: "$$tier.cost",
            pokemon: {
              $map: {
                input: {
                  $filter: {
                    input: "$_listed",
                    as: "entry",
                    cond: { $eq: ["$$entry.v.tierId", "$$tier._id"] },
                  },
                },
                as: "entry",
                in: "$$entry.k",
              },
            },
          },
        },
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
  private readonly pinned = new VersionedCache<PinnedContent | null>(
    CACHED_TIER_LISTS,
  );

  constructor(
    @InjectModel(TierListEntity.name)
    private readonly tierListModel: Model<TierListDocument>,
    private readonly revisionRepo: TierListRevisionRepository,
  ) {}

  async findById(
    idOrSlug: string,
    { fresh = false }: TierListRead = {},
  ): Promise<TierList> {
    if (fresh || inTransaction())
      return TierListMapper.fromDatabase(await this.findDocument(idOrSlug));

    return this.withContent(
      await this.findDocument(idOrSlug, WITHOUT_CONTENT),
    );
  }

  async findForTournament(tournament: TierListRef): Promise<TierList> {
    const { tierListId, tierListVersion: version } = tournament;
    if (version === undefined) return this.findById(tierListId);

    const header = await this.findDocument(tierListId, WITHOUT_CONTENT);
    if ((header.version ?? 0) === version) {
      const latest = await (inTransaction()
        ? this.findById(tierListId)
        : this.withContent(header));
      if (latest.version === version) return latest;
    }

    const load = () => this.loadPinned(header.id, version);
    const pinned = await (inTransaction()
      ? load()
      : this.pinned.get(`${header.id}@${version}`, "", load));
    if (!pinned)
      throw new PDZError(ErrorCodes.TIER_LIST.NOT_FOUND, {
        tierList: header.slug,
        version,
      });
    const tierList = TierListMapper.fromDatabase(header, pinned.content);
    tierList.version = version;
    if (pinned.format) tierList.format = getFormat(pinned.format);
    if (pinned.ruleset) tierList.ruleset = getRuleset(pinned.ruleset);
    return tierList;
  }

  private async loadPinned(
    tierListId: string,
    version: number,
  ): Promise<PinnedContent | null> {
    const state = await this.revisionRepo.stateAt(tierListId, version);
    return (
      state && {
        content: contentOfState(state),
        format: state.format,
        ruleset: state.ruleset,
      }
    );
  }

  private async withContent(header: TierListDocument): Promise<TierList> {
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
    rosters: (TierListRef & { pokemonIds: string[] })[],
  ): Promise<Map<string, Map<string, { id: string; name: string }[]>>> {
    const refs = new Map<string, TierListRef>();
    const pokemonIds = new Set<string>();
    for (const roster of rosters) {
      if (!Types.ObjectId.isValid(roster.tierListId)) continue;
      refs.set(tierListKey(roster), roster);
      for (const pokemonId of roster.pokemonIds)
        if (/^[a-z0-9]+$/.test(pokemonId)) pokemonIds.add(pokemonId);
    }
    if (refs.size === 0 || pokemonIds.size === 0) return new Map();

    const ids = [...pokemonIds];
    const pins: { tierListId: string; version: number }[] = [];
    const latest: string[] = [];
    for (const { tierListId, tierListVersion } of refs.values()) {
      if (tierListVersion === undefined) latest.push(tierListId);
      else pins.push({ tierListId, version: tierListVersion });
    }

    const [lists, revisions] = await Promise.all([
      latest.length
        ? this.tierListModel
            .find({ _id: { $in: latest } })
            .select(["ruleset", ...ids.map((id) => `pokemon.${id}.formes`)])
            .lean<
              {
                _id: Types.ObjectId;
                ruleset: string;
                pokemon?: RosterFormes;
              }[]
            >()
            .exec()
        : [],
      this.revisionRepo.formesAt(pins, ids),
    ]);

    return new Map([
      ...lists.map(
        (doc) =>
          [
            tierListKey({ tierListId: doc._id.toString() }),
            namedFormes(doc.ruleset, doc.pokemon),
          ] as const,
      ),
      ...revisions.map(
        ({ tierList, version, state }) =>
          [
            tierListKey({
              tierListId: tierList.toString(),
              tierListVersion: version,
            }),
            namedFormes(state.ruleset, state.pokemon),
          ] as const,
      ),
    ]);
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
    const conditions: Record<string, unknown>[] = [NOT_DELETED];

    if (filter.scope === "mine") {
      if (!filter.sub) return { rows: [], total: 0 };
      conditions.push(ownedByUser(filter.sub));
    } else if (filter.scope === "leagues") {
      const leagueIds = [...filter.leagueRoles.keys()];
      if (!filter.sub || !leagueIds.length) return { rows: [], total: 0 };
      conditions.push({
        editableBy: { $in: leagueIds.map((id) => new Types.ObjectId(id)) },
        "owner.sub": { $ne: filter.sub },
      });
    } else if (filter.scope === "saved") {
      if (!filter.sub || !filter.savedIds?.size) return { rows: [], total: 0 };
      conditions.push({
        _id: { $in: [...filter.savedIds].map((id) => new Types.ObjectId(id)) },
        "owner.sub": { $ne: filter.sub },
        editableBy: {
          $nin: [...filter.leagueRoles.keys()].map(
            (id) => new Types.ObjectId(id),
          ),
        },
        $or: [
          { "settings.visibility": { $in: ["public", "unlisted"] } },
          { "settings.visibility": { $exists: false }, "settings.isPublic": true },
        ],
      });
    } else if (filter.scope === "featured") {
      conditions.push({ "settings.isPublic": true }, { featured: true });
    } else {
      conditions.push({ "settings.isPublic": true });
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
    const pinned = filter.featuredFirst
      ? "$featured"
      : filter.officialFirst
        ? "$official"
        : null;

    const query = { $and: conditions };
    const [rows, total] = await Promise.all([
      this.tierListModel
        .aggregate<BrowseRow>([
          { $match: query },
          ...(pinned
            ? [
                { $addFields: { _pinned: { $eq: [pinned, true] } } },
                { $sort: { _pinned: -1 as const, ...order } },
                { $unset: "_pinned" },
              ]
            : [{ $sort: order }]),
          { $skip: filter.skip },
          { $limit: filter.limit },
          ...BROWSE_SUMMARY_STAGES,
        ])
        .exec(),
      this.tierListModel.countDocuments(query).exec(),
    ]);

    const docs = rows.map(({ _pokemonCount, _topPokemon, _previewTiers, ...row }) => ({
      doc: this.tierListModel.hydrate({ ...row, pokemon: {} }),
      pokemonCount: _pokemonCount,
      topPokemon: _topPokemon,
      preview: previewOf(_previewTiers, row.ruleset as string),
    }));
    const sources = await this.sourcesFor(
      docs.map(({ doc }) => doc),
      filter.sub,
      filter.leagueRoles,
    );
    return {
      rows: docs.map(({ doc, pokemonCount, topPokemon, preview }) =>
        this.toSummary(doc, filter.sub, filter.leagueRoles, sources, {
          pokemonCount,
          topPokemon,
          preview,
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
      .select("slug name settings owner editableBy deletedAt")
      .lean()
      .exec();
    return new Map(
      found.map((doc) => {
        const ownerSees =
          (!!sub && doc.owner.sub === sub) ||
          (!!doc.editableBy && leagueRoles.has(doc.editableBy.toString()));
        return [
          doc._id.toString(),
          {
            slug: doc.slug,
            name: doc.name,
            visible:
              !doc.deletedAt &&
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
    const access = tierList.accessFor(
      sub,
      !!tierList.editableBy && leagueRoles.has(tierList.editableBy),
    );
    const source = doc.copiedFrom
      ? sources.get(doc.copiedFrom.toString())
      : undefined;
    const { topPokemon, preview, pokemonCount: tiered } =
      counted ?? summarizePokemon(tierList);

    return {
      id: tierList.id,
      slug: tierList.slug,
      name: tierList.name,
      description: tierList.description,
      owner: tierList.owner,
      editableBy: tierList.editableBy,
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
      preview,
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
        owner: { sub: input.owner },
        ...(input.editableBy && {
          editableBy: new Types.ObjectId(input.editableBy),
        }),
        format: input.format,
        ruleset: input.ruleset,
        copiedFrom: input.copiedFrom,
        copiedFromVersion: input.copiedFromVersion,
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
            format: tierList.format.name,
            ruleset: tierList.ruleset.name,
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
      visibility: TierListVisibility;
      editableBy: string | null;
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
    if (update.visibility !== undefined) {
      $set["settings.visibility"] = update.visibility;
      $set["settings.isPublic"] = update.visibility === "public";
      if (update.visibility !== "public") $set.official = false;
    }
    if (update.editableBy !== undefined) {
      if (update.editableBy)
        $set.editableBy = new Types.ObjectId(update.editableBy);
      else $unset.editableBy = "";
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

  async hide(tierListId: string): Promise<void> {
    await this.tierListModel
      .updateOne(
        { _id: tierListId },
        {
          $set: {
            deletedAt: new Date(),
            "settings.visibility": "private",
            "settings.isPublic": false,
            featured: false,
            official: false,
          },
        },
      )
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
