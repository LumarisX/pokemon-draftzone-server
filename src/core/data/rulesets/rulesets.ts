import { Data, Generation, ID, Learnsets, Move, Specie } from "@pkmn/data";
import { Dex, ModData, ModdedDex } from "@pkmn/dex";
import {
  CHAMPIONS_NATDEX_DATA,
  CHAMPIONS_REGULATION_DATA,
  ChampionsRegulation,
} from "../../../mods/champions";
import * as InsDex from "../../../mods/insurgance";
import { hasLegendsZALearnset, LEGENDS_ZA_DATA } from "../../../mods/legends";
import * as RRDex from "../../../mods/radicalred";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import {
  DEFAULT_STAT_SYSTEM_ID,
  getStatSystem,
  StatSystem,
  StatSystemId,
} from "@pdz/sets";

const CHAMPIONS_MOD_IDS: Record<ChampionsRegulation, string> = {
  "M-A": "championsrega",
  "M-B": "championsregb",
  "M-C": "championsregc",
  "M-D": "championsregd",
};

const championsDex = (regulation: ChampionsRegulation): ModdedDex =>
  Dex.mod(
    CHAMPIONS_MOD_IDS[regulation] as ID,
    CHAMPIONS_REGULATION_DATA[regulation] as ModData,
  );

const championsNatDexDex = (): ModdedDex =>
  Dex.mod("championsnatdex" as ID, CHAMPIONS_NATDEX_DATA);

const legendsZADex = (): ModdedDex =>
  Dex.mod("gen9legends" as ID, LEGENDS_ZA_DATA);

const NATDEX_UNOBTAINABLE_SPECIES = [
  "Pichu-Spiky-eared",
  "Eternatus-Eternamax",
];

const COSMETIC_SPECIES = [
  "Maushold-Four",
  "Sinistea-Antique",
  "Polteageist-Antique",
  "Dudunsparce-Three-Segment",
  "Poltchageist-Artisan",
  "Sinistcha-Masterpiece",
  "Magearna-Original",
  "Magearna-Original-Mega",
  "Pikachu-Original",
  "Pikachu-Hoenn",
  "Pikachu-Sinnoh",
  "Pikachu-Unova",
  "Pikachu-Kalos",
  "Pikachu-Alola",
  "Pikachu-Partner",
  "Pikachu-World",
  "Vivillon-Pokeball",
  "Vivillon-Fancy",
  "Tatsugiri-Stretchy",
  "Tatsugiri-Droopy",
  "Tatsugiri-Stretchy-Mega",
  "Tatsugiri-Droopy-Mega",
];

const IRRELEVANT_BATTLE_ONLY_SPECIES = [
  "Morpeko-Hangry",
  "Mimikyu-Busted",
  "Cramorant-Gorging",
  "Cramorant-Gulping",
  "Ogerpon-Teal-Tera",
  "Ogerpon-Hearthflame-Tera",
  "Ogerpon-Cornerstone-Tera",
  "Ogerpon-Wellspring-Tera",
];

type ExistFilter = {
  nonstandard?: string[];
  species?: {
    unobtainable?: string[];
    cosmetic?: string[];
    irrelevant?: string[];
  };
};

export function isGmaxForme(forme: string | undefined): boolean {
  return /(^|-)Gmax$/.test(forme ?? "");
}

function isGmax(d: Data) {
  return d.kind === "Species" && isGmaxForme(d.forme);
}

function _exists(d: Data, filters: ExistFilter = {}) {
  if (!d.exists) return false;
  if (d.kind === "Ability" && d.id === "noability") return false;
  if ("isNonstandard" in d && d.isNonstandard) {
    if ("tier" in d && d.tier === "Unreleased") return false;
    if (filters.nonstandard && filters.nonstandard.includes(d.isNonstandard)) {
      return false;
    }
    if (
      d.kind === "Move" &&
      d.isNonstandard !== "Past" &&
      d.isNonstandard !== "Unobtainable"
    ) {
      return false;
    }
  }
  if (d.kind === "Species") {
    if (d.forme === "Totem" || d.forme === "Alola-Totem") return false;
    if (d.isCosmeticForme) return false;
    if (filters.species) {
      if (
        filters.species.unobtainable &&
        filters.species.unobtainable.includes(d.name)
      )
        return false;
      if (filters.species.cosmetic && filters.species.cosmetic.includes(d.name))
        return false;
      if (
        filters.species.irrelevant &&
        filters.species.irrelevant.includes(d.name)
      )
        return false;
    }
  }

  if (
    d.kind === "Item" &&
    d.isNonstandard &&
    ["Past", "Unobtainable"].includes(d.isNonstandard) &&
    !d.zMove &&
    !d.itemUser &&
    !d.forcedForme
  ) {
    return false;
  }
  return true;
}

function ROM_EXISTS(d: Data) {
  return _exists(d, {
    nonstandard: ["CAP", "Custom", "Future", "Legends"],
  });
}

function CHAMPIONS_EXISTS(d: Data) {
  if (d.kind === "Species") {
    if (isGmax(d)) return false;
    if (d.isNonstandard) return false;
    if (d.tier === "Illegal" || d.tier === "Unreleased") return false;
  }
  if (d.kind === "Item" && d.isNonstandard) return false;
  return _exists(d, {
    nonstandard: ["CAP", "Custom", "Future"],
    species: {
      cosmetic: COSMETIC_SPECIES,
      irrelevant: IRRELEVANT_BATTLE_ONLY_SPECIES,
    },
  });
}

function NATDEX_EXISTS(d: Data) {
  return _exists(d, {
    nonstandard: ["CAP", "Custom", "Future", "Legends"],
    species: {
      unobtainable: NATDEX_UNOBTAINABLE_SPECIES,
      cosmetic: COSMETIC_SPECIES,
      irrelevant: IRRELEVANT_BATTLE_ONLY_SPECIES,
    },
  });
}

function GEN9_NATDEX_EXISTS(d: Data) {
  return NATDEX_EXISTS(d) && !(d.kind === "Species" && d.forme === "Gmax");
}

function ZA_EXISTS(d: Data) {
  return _exists(d, {
    nonstandard: ["CAP", "Custom", "Legends"],
    species: {
      unobtainable: NATDEX_UNOBTAINABLE_SPECIES,
      cosmetic: COSMETIC_SPECIES,
      irrelevant: IRRELEVANT_BATTLE_ONLY_SPECIES,
    },
  });
}

function CAP_EXISTS(d: Data) {
  return _exists(d, {
    nonstandard: ["Custom", "Future", "Legends"],
    species: {
      unobtainable: NATDEX_UNOBTAINABLE_SPECIES,
      cosmetic: COSMETIC_SPECIES,
      irrelevant: IRRELEVANT_BATTLE_ONLY_SPECIES,
    },
  });
}

function DRAFT_EXISTS(d: Data) {
  if (!NATDEX_EXISTS(d)) return false;
  if ("isNonstandard" in d && d.isNonstandard) return false;
  if (isGmax(d)) return false;
  return !("tier" in d && ["Illegal"].includes(d.tier));
}

const RULESET_IDS = {
  CHAMPIONS: "Champions",
  CHAMP_MA: "Champions MA",
  CHAMP_MB: "Champions MB",
  CHAMP_MC: "Champions MC",
  CHAMP_MD: "Champions MD",
  CHAMP_NATDEX: "Champions NatDex",
  ZA_NATDEX: "ZA NatDex",
  GEN9_NATDEX: "Gen9 NatDex",
  PALDEA_DEX: "Paldea Dex",
  GEN8_NATDEX: "Gen8 NatDex",
  GALAR_DEX: "Galar Dex",
  ALOLA_DEX: "Alola Dex",
  KALOS_DEX: "Kalos Dex",
  UNOVA_DEX: "Unova Dex",
  SINNOH_DEX: "Sinnoh Dex",
  HOENN_DEX: "Hoenn Dex",
  JOHTO_DEX: "Johto Dex",
  KANTO_DEX: "Kanto Dex",
  SWORD_SHIELD: "Sword/Shield",
  RADICAL_RED: "radicalred",
  INSURGANCE: "insurgance",
  CAP_GEN9: "CAP Gen 9",
} as const;

export type RulesetId = (typeof RULESET_IDS)[keyof typeof RULESET_IDS];

const RULESET_ALIASES: Partial<Record<RulesetId, RulesetId>> = {
  [RULESET_IDS.CHAMPIONS]: RULESET_IDS.CHAMP_MB,
};

const RULESET_LABELS: Partial<Record<RulesetId, string>> = {
  [RULESET_IDS.CHAMP_MA]: "Champions Reg M-A",
  [RULESET_IDS.CHAMP_MB]: "Champions Reg M-B",
  [RULESET_IDS.CHAMP_MC]: "Champions Reg M-C",
  [RULESET_IDS.CHAMP_MD]: "Champions Reg M-D",
  [RULESET_IDS.CHAMP_NATDEX]: "Champions National Dex",
  [RULESET_IDS.ZA_NATDEX]: "ZA National Dex",
  [RULESET_IDS.GEN9_NATDEX]: "Gen 9 National Dex",
  [RULESET_IDS.GEN8_NATDEX]: "Gen 8 National Dex",
  [RULESET_IDS.ALOLA_DEX]: "Generation 7",
  [RULESET_IDS.KALOS_DEX]: "Generation 6",
  [RULESET_IDS.UNOVA_DEX]: "Generation 5",
  [RULESET_IDS.SINNOH_DEX]: "Generation 4",
  [RULESET_IDS.HOENN_DEX]: "Generation 3",
  [RULESET_IDS.JOHTO_DEX]: "Generation 2",
  [RULESET_IDS.KANTO_DEX]: "Generation 1",
  [RULESET_IDS.RADICAL_RED]: "Radical Red",
  [RULESET_IDS.INSURGANCE]: "Insurgence",
};

type Restriction = "Pentagon" | "Plus" | "Galar" | "Paldea";

type LearnsetSpecies = Pick<
  Specie,
  | "id"
  | "name"
  | "exists"
  | "gen"
  | "baseSpecies"
  | "changesFrom"
  | "prevo"
  | "isNonstandard"
>;

export type OwnLearnsetFilter = (speciesId: ID) => boolean;

const LEARNSET_PARENT_OVERRIDES: Readonly<Record<string, string>> = {
  rockruff: "rockruffdusk",
  lycanrocdusk: "rockruffdusk",
  gastrodoneast: "gastrodon",
  pumpkaboosuper: "pumpkaboo",
};

class ShowdownLearnsets extends Learnsets {
  constructor(
    gen: Generation,
    private readonly hasOwnLearnset: OwnLearnsetFilter = () => true,
  ) {
    super(gen, gen.dex, gen.exists);
  }

  private get inheritsFromPrevo(): boolean {
    return !this.gen.dex.modid.startsWith("champions");
  }

  async *all(species: Specie) {
    const checked = new Set<ID>();
    let current = this.dexSpecies(species.name);
    while (current?.exists && !checked.has(current.id)) {
      checked.add(current.id);
      const learnset = await this.ownLearnset(current);
      if (learnset) {
        yield learnset;
        current = this.learnsetParent(current);
        continue;
      }
      const base = current.changesFrom || current.baseSpecies;
      if (base !== current.name) {
        current = this.dexSpecies(base);
        continue;
      }
      if (current.isNonstandard || !current.prevo) return;
      const prevo = this.dexSpecies(current.prevo);
      if (!prevo || !(await this.ownLearnset(prevo))) return;
      current = prevo;
    }
  }

  private async ownLearnset(species: LearnsetSpecies) {
    if (!this.hasOwnLearnset(species.id)) return undefined;
    const learnset = await this.get(species.id);
    return learnset?.learnset ? learnset : undefined;
  }

  private learnsetParent(
    species: LearnsetSpecies,
  ): LearnsetSpecies | undefined {
    const override = LEARNSET_PARENT_OVERRIDES[species.id];
    if (override && this.inheritsFromPrevo) return this.dexSpecies(override);
    if (species.prevo) {
      if (!this.inheritsFromPrevo) return undefined;
      const prevo = this.dexSpecies(species.prevo);
      return prevo && prevo.gen <= Math.max(2, this.gen.num)
        ? prevo
        : undefined;
    }
    if (species.changesFrom && species.baseSpecies !== "Kyurem") {
      return this.dexSpecies(species.changesFrom);
    }
    return undefined;
  }

  private dexSpecies(name: string): LearnsetSpecies | undefined {
    const species = this.gen.dex.species.get(name);
    return species.exists ? species : undefined;
  }
}

class FallbackLearnsets extends ShowdownLearnsets {
  constructor(
    gen: Generation,
    private readonly fallback: Generation,
  ) {
    super(gen);
  }

  async learnable(name: string, restriction?: Restriction) {
    const own = await super.learnable(name, restriction);
    if (!own) return own;
    const inherited =
      (await this.fallback.learnsets.learnable(
        this.fallbackName(name),
        restriction,
      )) ?? {};
    const moves: { [moveid: string]: string[] } = { ...inherited };
    for (const [moveid, sources] of Object.entries(own)) {
      moves[moveid] = [...new Set([...sources, ...(moves[moveid] ?? [])])];
    }
    return moves;
  }

  async canLearn(name: string, move: Move | string, restriction?: Restriction) {
    if (await super.canLearn(name, move, restriction)) return true;
    const moveId = typeof move === "string" ? move : move.id;
    return this.fallback.learnsets.canLearn(
      this.fallbackName(name),
      moveId,
      restriction,
    );
  }

  private fallbackName(name: string): string {
    if (this.fallback.species.get(name)) return name;
    const species = this.gen.species.get(name);
    if (!species) return name;
    return typeof species.battleOnly === "string"
      ? species.battleOnly
      : species.baseSpecies;
  }
}

export class Ruleset extends Generation {
  name: RulesetId;
  label: string;
  restriction?: Restriction;
  isNatDex: boolean;
  statSystem: StatSystemId;
  constructor(
    dex: ModdedDex,
    exists: (d: Data) => boolean,
    name: RulesetId,
    options?: {
      statSystem?: StatSystemId;
      restriction?: Restriction;
      isNatDex?: boolean;
      learnsetFallback?: Generation;
      hasOwnLearnset?: OwnLearnsetFilter;
    },
  ) {
    super(dex, exists);
    this.name = name;
    this.label = rulesetLabel(name);
    this.restriction = options?.restriction;
    this.isNatDex = options?.isNatDex ?? false;
    this.statSystem = options?.statSystem ?? DEFAULT_STAT_SYSTEM_ID;
    Object.assign(this, {
      learnsets: options?.learnsetFallback
        ? new FallbackLearnsets(this, options.learnsetFallback)
        : new ShowdownLearnsets(this, options?.hasOwnLearnset),
    });
  }

  get statRules(): StatSystem {
    return getStatSystem(this.statSystem);
  }
}

const gen9NatDex = new Ruleset(
  Dex.forGen(9),
  GEN9_NATDEX_EXISTS,
  RULESET_IDS.GEN9_NATDEX,
  { isNatDex: true },
);

export const Rulesets: {
  [key: string]: {
    [key: string]: {
      desc?: string;
      id: RulesetId;
      ruleset: Ruleset;
    };
  };
} = {
  Champions: {
    "Reg M-D": {
      id: RULESET_IDS.CHAMP_MD,
      desc: "Only Pokémon allowed in Champions Regulation M-D.",
      ruleset: new Ruleset(
        championsDex("M-D"),
        CHAMPIONS_EXISTS,
        RULESET_IDS.CHAMP_MD,
        { statSystem: "statPoints" },
      ),
    },
    "Reg M-C": {
      id: RULESET_IDS.CHAMP_MC,
      desc: "Only Pokémon allowed in Champions Regulation M-C.",
      ruleset: new Ruleset(
        championsDex("M-C"),
        CHAMPIONS_EXISTS,
        RULESET_IDS.CHAMP_MC,
        { statSystem: "statPoints" },
      ),
    },
    "Reg M-B": {
      id: RULESET_IDS.CHAMP_MB,
      desc: "Only Pokémon allowed in Champions Regulation M-B.",
      ruleset: new Ruleset(
        championsDex("M-B"),
        CHAMPIONS_EXISTS,
        RULESET_IDS.CHAMP_MB,
        { statSystem: "statPoints" },
      ),
    },
    "Reg M-A": {
      id: RULESET_IDS.CHAMP_MA,
      desc: "Only Pokémon allowed in Champions Regulation M-A.",
      ruleset: new Ruleset(
        championsDex("M-A"),
        CHAMPIONS_EXISTS,
        RULESET_IDS.CHAMP_MA,
        { statSystem: "statPoints" },
      ),
    },
    "National Dex": {
      id: RULESET_IDS.CHAMP_NATDEX,
      desc: "Champions data from the newest regulation, with every Pokémon, move and item outside it falling back to the National Dex",
      ruleset: new Ruleset(
        championsNatDexDex(),
        GEN9_NATDEX_EXISTS,
        RULESET_IDS.CHAMP_NATDEX,
        {
          statSystem: "statPoints",
          isNatDex: true,
          learnsetFallback: gen9NatDex,
        },
      ),
    },
  },
  "Gen 9": {
    "National Dex": {
      id: RULESET_IDS.GEN9_NATDEX,
      desc: "Only Pokémon available in Generation 9 and before",
      ruleset: gen9NatDex,
    },
    "Paldea Dex": {
      id: RULESET_IDS.PALDEA_DEX,
      desc: "Only Pokémon available in the Paldea Dex",
      ruleset: new Ruleset(
        Dex.forGen(9),
        DRAFT_EXISTS,
        RULESET_IDS.PALDEA_DEX,
        {
          restriction: "Paldea",
        },
      ),
    },
    "ZA National Dex": {
      id: RULESET_IDS.ZA_NATDEX,
      desc: "Generation 9 and before, with Legends: Z-A movepools and stats",
      ruleset: new Ruleset(
        legendsZADex(),
        (d: Data) =>
          !(!ZA_EXISTS(d) || (d.kind === "Species" && d.forme === "Gmax")),
        RULESET_IDS.ZA_NATDEX,
        { hasOwnLearnset: hasLegendsZALearnset },
      ),
    },
  },
  "Gen 8": {
    "National Dex": {
      id: RULESET_IDS.GEN8_NATDEX,
      desc: "All Pokémon available in Generation 8 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(8), NATDEX_EXISTS, this.id, {
          isNatDex: true,
        });
      },
    },
    "Sword/Shield": {
      id: RULESET_IDS.SWORD_SHIELD,
      desc: "All Pokémon available to be transferred to Sword/Shield",
      get ruleset() {
        return new Ruleset(Dex.forGen(8), DRAFT_EXISTS, this.id);
      },
    },
    "Galar Dex": {
      id: RULESET_IDS.GALAR_DEX,
      desc: "Only Pokémon available in the Galar Dex",
      get ruleset() {
        return new Ruleset(Dex.forGen(8), DRAFT_EXISTS, this.id, {
          restriction: "Galar",
        });
      },
    },
  },
  "Older Gens": {
    "Generation 7": {
      id: RULESET_IDS.ALOLA_DEX,
      desc: "All Pokémon available in Generation 7 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(7), DRAFT_EXISTS, this.id);
      },
    },
    "Generation 6": {
      id: RULESET_IDS.KALOS_DEX,
      desc: "All Pokémon available in Generation 6 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(6), DRAFT_EXISTS, this.id);
      },
    },
    "Generation 5": {
      id: RULESET_IDS.UNOVA_DEX,
      desc: "All Pokémon available in Generation 5 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(5), DRAFT_EXISTS, this.id);
      },
    },
    "Generation 4": {
      id: RULESET_IDS.SINNOH_DEX,
      desc: "All Pokémon available in Generation 4 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(4), DRAFT_EXISTS, this.id);
      },
    },
    "Generation 3": {
      id: RULESET_IDS.HOENN_DEX,
      desc: "All Pokémon available in Generation 3 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(3), DRAFT_EXISTS, this.id);
      },
    },
    "Generation 2": {
      id: RULESET_IDS.JOHTO_DEX,
      desc: "All Pokémon available in Generation 2 and before",
      get ruleset() {
        return new Ruleset(Dex.forGen(2), DRAFT_EXISTS, this.id);
      },
    },
    "Generation 1": {
      id: RULESET_IDS.KANTO_DEX,
      desc: "All Pokémon available in Generation 1",
      get ruleset() {
        return new Ruleset(Dex.forGen(1), DRAFT_EXISTS, this.id);
      },
    },
  },
  "Rom Hacks": {
    "Radical Red": {
      id: RULESET_IDS.RADICAL_RED,
      desc: "All Pokémon from the Radical Red rom hack",
      get ruleset() {
        let mod = new ModdedDex("radicalred" as ID, RRDex as ModData);
        return new Ruleset(mod, ROM_EXISTS, this.id);
      },
    },
    Insurgence: {
      id: RULESET_IDS.INSURGANCE,
      desc: "All Pokémon from the Insurgence rom hack",
      get ruleset() {
        let mod = new ModdedDex("insurgance" as ID, InsDex as ModData);
        return new Ruleset(mod, ROM_EXISTS, this.id);
      },
    },
  },
  CAP: {
    "Generation 9": {
      id: RULESET_IDS.CAP_GEN9,
      desc: "All Pokémon in Gen 9 and CAP Pokémon",
      get ruleset() {
        return new Ruleset(
          Dex.forGen(9),
          (d: Data) =>
            !(!CAP_EXISTS(d) || (d.kind === "Species" && d.forme === "Gmax")),
          this.id,
        );
      },
    },
  },
};

const rulesetInstances = new Map<string, Ruleset>();

export function getRuleset(rulesetId: string): Ruleset {
  const resolvedId = RULESET_ALIASES[rulesetId as RulesetId] ?? rulesetId;
  const cached = rulesetInstances.get(resolvedId);
  if (cached) return cached;
  for (const groupKey in Rulesets) {
    for (const rulesetKey in Rulesets[groupKey]) {
      if (Rulesets[groupKey][rulesetKey].id === resolvedId) {
        const ruleset = Rulesets[groupKey][rulesetKey].ruleset;
        rulesetInstances.set(resolvedId, ruleset);
        return ruleset;
      }
    }
  }
  throw new PDZError(ErrorCodes.RULESET.NOT_FOUND, { ruleset: rulesetId });
}

export function getRulesets() {
  return Object.values(Rulesets).flatMap((rulesetgroup) =>
    Object.values(rulesetgroup).map((ruleset) => ruleset.id),
  );
}

export function rulesetLabel(rulesetId: string): string {
  const id = rulesetId as RulesetId;
  const resolvedId = RULESET_ALIASES[id] ?? id;
  return RULESET_LABELS[resolvedId] ?? resolvedId;
}

export function getRulesetsGrouped(): [
  string,
  { name: string; label: string; id: string; desc?: string }[],
][] {
  return Object.entries(Rulesets).map(([groupName, rulesetgroup]) => [
    groupName,
    Object.entries(rulesetgroup).flatMap(([rulesetName, rulesetData]) => ({
      name: rulesetName,
      label: rulesetLabel(rulesetData.id),
      id: rulesetData.id,
      desc: rulesetData.desc,
    })),
  ]);
}
