import { ModData } from "@pkmn/dex";
import * as Substrate from "@pkmn/mods/champions";
import * as MA from "./ma";
import * as MB from "./mb";
import * as MC from "./mc";
import * as MD from "./md";
import * as Pending from "./pending-pkmn";
import { VendoredSource } from "../ps-source";

export type ChampionsRegulation = "M-A" | "M-B" | "M-C" | "M-D";

type Table = Record<string, unknown> | undefined;

const layer = (base: Table, over: Table): Table =>
  over ? { ...base, ...over } : base;

const substrate = Substrate as unknown as Record<string, unknown>;

const md = {
  ...substrate,
  FormatsData: MD.FormatsData,
  Learnsets: MD.Learnsets,
  Items: MD.Items,
  Moves: MD.Moves,
  Species: Pending.Species,
  Abilities: layer(Substrate.Abilities as Table, Pending.Abilities as Table),
};

const mc = {
  ...substrate,
  FormatsData: MC.FormatsData,
  Learnsets: MC.Learnsets,
  Items: MC.Items,
  Moves: MC.Moves,
};

const mb = {
  ...substrate,
  FormatsData: MB.FormatsData,
  Learnsets: layer(MD.Learnsets as Table, MB.Learnsets as Table),
  Items: layer(MD.Items as Table, MB.Items as Table),
  Moves: layer(MD.Moves as Table, MB.Moves as Table),
};

const ma = {
  ...mb,
  FormatsData: MA.FormatsData,
  Items: layer(mb.Items as Table, MA.Items as Table),
  Moves: layer(mb.Moves as Table, MA.Moves as Table),
};

type Entry = Record<string, unknown>;

const isChampionsLegal = (entry: Entry): boolean =>
  !entry.isNonstandard &&
  entry.tier !== "Illegal" &&
  entry.tier !== "Unreleased";

const onlyChampionsLegal = (table: Table): Table =>
  Object.fromEntries(
    Object.entries(table ?? {})
      .filter(([, entry]) => isChampionsLegal(entry as Entry))
      .map(([id, entry]) => [
        id,
        { ...(entry as Entry), natDexTier: (entry as Entry).tier },
      ]),
  );

const withParentAvailability = (table: Table): Table =>
  Object.fromEntries(
    Object.entries(table ?? {}).map(([id, entry]) => {
      const { isNonstandard, ...rest } = entry as Entry;
      return rest.inherit && typeof isNonstandard === "string"
        ? [id, rest]
        : [id, entry];
    }),
  );

const natdex = {
  ...md,
  FormatsData: onlyChampionsLegal(md.FormatsData as Table),
  Items: withParentAvailability(md.Items as Table),
  Moves: withParentAvailability(md.Moves as Table),
};

export const CHAMPIONS_NATDEX_DATA = natdex as ModData;

export const CHAMPIONS_REGULATION_DATA: Record<ChampionsRegulation, ModData> = {
  "M-A": ma as unknown as ModData,
  "M-B": mb as unknown as ModData,
  "M-C": mc as unknown as ModData,
  "M-D": md as unknown as ModData,
};

export const CHAMPIONS_REGULATION_SOURCES: Record<
  ChampionsRegulation,
  VendoredSource
> = {
  "M-A": MA.SOURCE,
  "M-B": MB.SOURCE,
  "M-C": MC.SOURCE,
  "M-D": MD.SOURCE,
};
