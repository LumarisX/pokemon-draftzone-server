import type { TierListDocument } from "@modules/tier-list/tier-list.schema";
import type { Model, Types } from "mongoose";
import type { TournamentTierListMeta } from "./hosted-tournament.mapper";

export type TierListPin = { version: number; format: string; ruleset: string };

type PinnedDoc = {
  _id: Types.ObjectId;
  tierList?: Types.ObjectId;
  tierListPin?: TierListPin;
};

export function pinOf(tierList: {
  version: number;
  format: { name: string };
  ruleset: { name: string };
}): TierListPin {
  return {
    version: tierList.version,
    format: tierList.format.name,
    ruleset: tierList.ruleset.name,
  };
}

export async function tierListMetas(
  tierLists: Model<TierListDocument>,
  docs: readonly PinnedDoc[],
): Promise<Map<string, TournamentTierListMeta>> {
  const unpinned = docs.flatMap((doc) =>
    doc.tierList && !doc.tierListPin ? [doc.tierList.toString()] : [],
  );
  const rows = unpinned.length
    ? await tierLists
        .find({ _id: { $in: [...new Set(unpinned)] } })
        .select("format ruleset")
        .lean()
        .exec()
    : [];
  const latest = new Map(
    rows.map((row) => [
      row._id.toString(),
      { format: row.format, ruleset: row.ruleset },
    ]),
  );
  return new Map(
    docs.map((doc) => [
      doc._id.toString(),
      !doc.tierList
        ? null
        : doc.tierListPin
          ? { format: doc.tierListPin.format, ruleset: doc.tierListPin.ruleset }
          : (latest.get(doc.tierList.toString()) ?? null),
    ]),
  );
}
