import { Ruleset } from "@core/data/rulesets/rulesets";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { PDZMove } from "@modules/move/move.domain";
import {
  CoverageMove,
  FullCoverageMove,
} from "@modules/matchup/domain/coverage";
import { ID, Specie, toID, TypeName } from "@pkmn/data";
import {
  AbilityName,
  As,
  Condition,
  Dex,
  EggGroup,
  EvoType,
  FormeName,
  GenderName,
  ItemName,
  MoveName,
  Nonstandard,
  SpeciesAbility,
  SpeciesName,
  SpeciesTag,
  StatsTable,
  Tier,
} from "@pkmn/dex-types";
import { abilityModifiers } from "@modules/data/domain/ability-modifiers";
import { getEffectivePower } from "@modules/data/domain/move-power";
import {
  getBST,
  effectiveStats,
  getScores,
  rulesetScorePool,
  scoreEntry,
  StatScores,
} from "@modules/data/domain/specie-stats";

export type DraftOptions = {
  shiny?: boolean;
  nickname?: string;
  draftFormes?: ID[];
  bannedAbilities?: readonly string[];
  modifiers?: {
    abilities?: string[];
    moves?: string[];
  };
  capt?: {
    tera?: TypeName[];
    z?: TypeName[];
    dmax?: boolean;
  };
};

export type Pokemon = {
  id: ID;
  name: string;
};

type RawCoverage = {
  Physical: {
    [key: string]: CoverageMove;
  };
  Special: {
    [key: string]: CoverageMove;
  };
};

type Coverage = {
  physical: CoverageMove[];
  special: CoverageMove[];
};

type FullCoverage = {
  physical: { [key: string]: FullCoverageMove[] };
  special: { [key: string]: FullCoverageMove[] };
};

const learnsetCache = new WeakMap<Ruleset, Map<ID, Promise<PDZMove[]>>>();
const moveCache = new WeakMap<Ruleset, Map<string, PDZMove>>();

function sharedMove(moveId: string, ruleset: Ruleset): PDZMove {
  let moves = moveCache.get(ruleset);
  if (!moves) {
    moves = new Map();
    moveCache.set(ruleset, moves);
  }
  let move = moves.get(moveId);
  if (!move) {
    move = new PDZMove(moveId as ID, ruleset);
    moves.set(moveId, move);
  }
  return move;
}

export class PDZPokemon implements Specie, Pokemon, DraftOptions {
  effectType!: "Pokemon";
  kind!: "Species";
  baseSpecies!: SpeciesName;
  baseForme!: "" | FormeName;
  canHatch!: boolean;
  forme!: "" | FormeName;
  abilities!: SpeciesAbility<"" | AbilityName>;
  types!: [TypeName] | [TypeName, TypeName];
  prevo?: "" | SpeciesName;
  evos?: SpeciesName[];
  nfe!: boolean;
  evoMove?: MoveName;
  cosmeticFormes?: SpeciesName[];
  otherFormes?: SpeciesName[];
  formeOrder?: SpeciesName[];
  isCosmeticForme!: boolean;
  genderRatio!: { M: number; F: number };
  weighthg!: number;
  tags!: SpeciesTag[];
  unreleasedHidden!: boolean | "Past";
  maleOnlyHidden!: boolean;
  changesFrom?: SpeciesName;
  tier!: Tier.Singles | Tier.Other;
  natDexTier!: Tier.Singles | Tier.Other;
  doublesTier!: "Illegal" | Tier.Doubles;
  isMega?: boolean;
  isPrimal?: boolean;
  battleOnly?: SpeciesName | SpeciesName[];
  isGigantamax?: MoveName;
  placeholderFor?: SpeciesName;
  requiredAbility?: AbilityName;
  requiredItem?: ItemName;
  requiredItems?: ItemName[];
  requiredMove?: MoveName;
  id!: ID;
  name!: string & As<"SpeciesName">;
  fullname!: string;
  exists!: boolean;
  num!: number;
  gen!: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  shortDesc!: string;
  desc!: string;
  isNonstandard!: Nonstandard | null;
  duration?: number;
  inherit?: boolean;
  baseStats!: StatsTable;
  eggGroups!: EggGroup[];
  weightkg!: number;
  condition?: Partial<Condition>;
  evoLevel?: number;
  evoCondition?: string;
  evoItem?: string;
  evoType?: EvoType;
  gender?: GenderName;
  maxHP?: number;
  canGigantamax?: MoveName;
  gmaxUnreleased?: boolean;
  cannotDynamax?: boolean;
  forceTeraType?: string;
  shiny?: boolean;
  capt?: Partial<{ tera: TypeName[]; z: TypeName[]; dmax: boolean }>;
  ruleset: Ruleset;
  bst: number;
  scores: StatScores;
  scoreStats: StatsTable;
  inheritsFrom!: ID;
  formes?: SpeciesName[];
  evoRegion?: "Alola" | "Galar";
  dex!: Dex;
  nickname?: string;
  modifiers?: { abilities?: string[]; moves?: string[] };
  draftFormes?: ID[];
  bannedAbilities: readonly string[] = [];

  toString: () => SpeciesName;
  toJSON: () => { [key: string]: any };
  constructor(
    pokemonData: ID | ({ id: string } & DraftOptions) | (Specie & DraftOptions),
    ruleset: Ruleset,
  ) {
    if (typeof pokemonData === "string") pokemonData = { id: pokemonData };
    const specie =
      pokemonData instanceof Specie
        ? pokemonData
        : ruleset.species.get(pokemonData.id);
    if (!specie)
      throw new PDZError(ErrorCodes.SPECIES.NOT_FOUND, { pokemonData });

    Object.assign(this, specie);
    this.ruleset = ruleset;
    const TYPES = Array.from(this.ruleset.types).map((type) => type.name);
    const ZTYPES = TYPES.filter((name) => name !== "Stellar");
    this.capt = {
      tera: pokemonData.capt?.tera
        ? pokemonData.capt.tera.length >= TYPES.length
          ? []
          : (pokemonData.capt.tera as TypeName[])
        : undefined,
      z: pokemonData.capt?.z
        ? pokemonData.capt.z.length >= ZTYPES.length
          ? []
          : (pokemonData.capt.z as TypeName[])
        : undefined,
      dmax: pokemonData.capt?.dmax,
    };
    this.nickname = pokemonData.nickname;
    this.modifiers = {
      moves: pokemonData.modifiers?.moves,
      abilities: pokemonData.modifiers?.abilities,
    };
    this.draftFormes = pokemonData.draftFormes;
    this.bannedAbilities = pokemonData.bannedAbilities ?? [];
    this.toString = specie.toString;
    this.toJSON = specie.toJSON;
    this.shiny = pokemonData.shiny;

    if (specie.unreleasedHidden) {
      this.abilities = {
        0: specie.abilities[0],
        1: specie.abilities[1],
        S: specie.abilities.S,
      };
    } else {
      this.abilities = specie.abilities;
    }
    this.natDexTier = specie.natDexTier || specie.tier;
    this.bst = getBST(specie);
    const entry = scoreEntry(this, ruleset.species, this.bannedAbilities);
    this.scores = getScores(entry, rulesetScorePool(ruleset));
    this.scoreStats = effectiveStats(entry);
  }

  get formeNum() {
    return this.baseSpecies === this.name
      ? this.formeOrder
        ? this.formeOrder.findIndex((name) => name === this.name)
        : 0
      : (this.ruleset.species
          .get(this.baseSpecies)!
          .formeOrder?.findIndex(
            (name) => name === (this.placeholderFor || this.name),
          ) ?? 0);
  }

  async toTeambuilder() {
    const items = Array.from(this.ruleset.items)
      .filter((item) => {
        if (this.requiredItem && item.name === this.requiredItem) return true;
        if (item.itemUser && !item.itemUser.includes(this.name)) return false;
        return true;
      })
      .map((item) => {
        const tags: string[] = [];
        if (item.isBerry) tags.push("Berry");
        if (item.isGem) tags.push("Gem");
        if (item.isChoice) tags.push("Choice");
        if (item.isPokeball) tags.push("Ball");
        if (item.zMove) tags.push("Z");
        if (item.megaStone) tags.push("Mega");
        if (item.onPlate) tags.push("Plate");
        if (item.onDrive) tags.push("Drive");
        if (item.onMemory) tags.push("Memory");
        return {
          name: item.name,
          id: item.id,
          pngId: `https://play.pokemonshowdown.com/sprites/itemicons/${item.name
            .replaceAll(" ", "-")
            .toLowerCase()}.png`,
          desc: item.shortDesc,
          tags,
        };
      });

    const genders: ("M" | "F")[] = [];
    if (this.genderRatio.M > 0) genders.push("M");
    if (this.genderRatio.F > 0) genders.push("F");

    const item = this.requiredItem
      ? this.ruleset.items.get(this.requiredItem)?.name
      : this.requiredItems
        ? this.ruleset.items.get(this.requiredItems[0])?.name
        : undefined;

    return {
      id: this.id,
      name: this.name,
      abilities: this.getAbilities() as AbilityName[],
      items,
      item,
      teraType: this.forceTeraType,
      types: this.types,
      baseStats: this.baseStats,
      genders,
    };
  }

  formeOf(id: ID): PDZPokemon | undefined {
    return PDZPokemon.tryCreate(id, this.ruleset, this.bannedAbilities);
  }

  static tryCreate(
    id: ID,
    ruleset: Ruleset,
    bannedAbilities: readonly string[] = [],
  ): PDZPokemon | undefined {
    try {
      return new PDZPokemon({ id, bannedAbilities }, ruleset);
    } catch {
      return undefined;
    }
  }

  static typeWeak(types: [TypeName] | [TypeName, TypeName], ruleset: Ruleset) {
    return Array.from(ruleset.types).reduce(
      (acc, type) => {
        acc[type.name] = type.totalEffectiveness(types);
        return acc;
      },
      {} as Record<TypeName, number>,
    );
  }

  private $typechart?: {
    [key: string]: number;
  };
  typechart(): { [key: string]: number } {
    if (this.$typechart) return this.$typechart;
    const weak = PDZPokemon.typeWeak(this.types, this.ruleset);
    this.getAbilities().forEach((abilityName) => {
      const modifier = abilityModifiers[abilityName as AbilityName];
      if (modifier) {
        modifier(weak, this);
      }
    });
    this.$typechart = weak;
    return weak;
  }

  getWeak() {
    let tc = this.typechart();
    return Object.entries(tc)
      .filter((value: [string, number]) => value[1] > 1)
      .map((value: [string, number]) => value[0]);
  }

  getResists() {
    let tc = this.typechart();
    return Object.entries(tc)
      .filter((value: [string, number]) => value[1] < 1)
      .map((value: [string, number]) => value[0]);
  }

  getImmune() {
    let tc = this.typechart();
    return Object.entries(tc)
      .filter((value: [string, number]) => value[1] === 0)
      .map((value: [string, number]) => value[0]);
  }

  getAbilities(): string[] {
    const abilities = this.modifiers?.abilities?.length
      ? this.modifiers.abilities
      : Object.values(this.abilities).filter(
          (ability): ability is string => !!ability,
        );
    return abilities.filter(
      (ability) => !this.bannedAbilities.includes(ability),
    );
  }

  async coverage(): Promise<Coverage> {
    let baseCoverage: Coverage;

    const coverage: RawCoverage = { Physical: {}, Special: {} };
    const learnset = await this.learnset();

    if (learnset) {
      for (const move of learnset) {
        if (move.category !== "Status") {
          const ePower = getEffectivePower(move);
          let type = move.type;
          if (move.id === "ivycudgel") {
            if (this.requiredItem === "Wellspring Mask") {
              type = "Water";
            } else if (this.requiredItem === "Cornerstone Mask") {
              type = "Rock";
            } else if (this.requiredItem === "Hearthflame Mask") {
              type = "Fire";
            }
          } else if (
            (move.id === "multiattack" &&
              this.getAbilities().includes("RKS System")) ||
            (move.id === "judgement" &&
              this.getAbilities().includes("Multitype")) ||
            move.id === "revelationdance"
          ) {
            type = this.types[0];
          } else if (move.id === "ragingbull" && this.types[1]) {
            type = this.types[1];
          }
          if (
            !(type in coverage[move.category]) ||
            coverage[move.category][type].ePower < ePower
          ) {
            coverage[move.category][type] = {
              id: move.id,
              name: move.name,
              ePower: ePower,
              cPower:
                ePower *
                (this.types.includes(type) ? 1.5 : 1) *
                (move.category === "Special"
                  ? this.baseStats.spa
                  : this.baseStats.atk),
              type: type,
              stab: this.types.includes(type) || undefined,
              category: move.category,
            };
          }
        }
      }
    }
    baseCoverage = {
      physical: Object.values(coverage.Physical),
      special: Object.values(coverage.Special),
    };

    if (
      !this.capt?.tera ||
      this.capt.tera.length === 0 ||
      !learnset.some((move) => move.id === "terablast")
    ) {
      return baseCoverage;
    }

    const finalCoverage: Coverage = JSON.parse(JSON.stringify(baseCoverage));

    if (learnset.some((move) => move.id === "terablast")) {
      for (const type of this.capt.tera) {
        if (type === "Stellar") continue;
        if (finalCoverage.physical.every((move) => move.type !== type)) {
          finalCoverage.physical.push({
            id: "terablast" as ID,
            ePower: -1,
            cPower: -1,
            name: "Tera Blast",
            category: "Physical",
            type: type,
          });
        }
        if (finalCoverage.special.every((move) => move.type !== type)) {
          finalCoverage.special.push({
            id: "terablast" as ID,
            ePower: -1,
            cPower: -1,
            name: "Tera Blast",
            category: "Special",
            type: type,
          });
        }
      }
    }
    return finalCoverage;
  }

  async fullcoverage(): Promise<FullCoverage> {
    let baseFullCoverage: FullCoverage;

    const learnset = await this.learnset();
    const coverage: {
      physical: { [key: string]: PDZMove[] };
      special: { [key: string]: PDZMove[] };
    } = { physical: {}, special: {} };

    if (learnset) {
      const addMove = (
        list: { [key: string]: PDZMove[] },
        move: PDZMove,
        type: TypeName,
      ) => {
        if (!(type in list)) list[type] = [];
        list[type].push(move);
      };

      learnset.forEach((move) => {
        if (move.category === "Status") return;
        let type = move.type;
        if (move.id === "ivycudgel") {
          if (this.requiredItem === "Wellspring Mask") type = "Water";
          else if (this.requiredItem === "Cornerstone Mask") type = "Rock";
          else if (this.requiredItem === "Hearthflame Mask") type = "Fire";
        }
        const category =
          move.category === "Physical" ? coverage.physical : coverage.special;
        addMove(category, move, type);
      });
    }

    const formatMoves = (movesByType: {
      [key: string]: PDZMove[];
    }): { [key: string]: FullCoverageMove[] } => {
      return Object.fromEntries(
        Object.entries(movesByType).map(([type, moves]) => [
          type,
          moves
            .sort((a, b) => getEffectivePower(b) - getEffectivePower(a))
            .map((move) => ({
              value: 1 / moves.length,
              id: move.id,
              name: move.name,
              accuracy: move.accuracy === true ? "-" : move.accuracy.toFixed(0),
              basePower: move.basePower ? move.basePower.toFixed(0) : "-",
              desc: move.shortDesc,
              type: type as TypeName,
              pp: (move.pp * 8) / 5,
              category: move.category,
            })),
        ]),
      );
    };

    baseFullCoverage = {
      physical: formatMoves(coverage.physical),
      special: formatMoves(coverage.special),
    };

    if (
      !this.capt?.tera ||
      this.capt.tera.length === 0 ||
      !learnset.some((m) => m.id === "terablast")
    ) {
      return baseFullCoverage;
    }

    const finalCoverage: FullCoverage = JSON.parse(
      JSON.stringify(baseFullCoverage),
    );
    const teraBlastMove = learnset.find((m) => m.id === "terablast");

    if (teraBlastMove) {
      for (const type of this.capt.tera) {
        if (type === "Stellar") continue;

        const teraBlastEntry: Omit<FullCoverageMove, "category"> = {
          value: 1,
          id: "terablast" as ID,
          name: "Tera Blast",
          accuracy:
            teraBlastMove.accuracy === true
              ? "-"
              : teraBlastMove.accuracy.toFixed(0),
          basePower: teraBlastMove.basePower
            ? teraBlastMove.basePower.toFixed(0)
            : "-",
          desc: teraBlastMove.shortDesc,
          type: type,
          pp: (teraBlastMove.pp * 8) / 5,
        };

        if (!finalCoverage.physical[type]) finalCoverage.physical[type] = [];
        finalCoverage.physical[type].unshift({
          ...teraBlastEntry,
          category: "Physical",
        });

        if (!finalCoverage.special[type]) finalCoverage.special[type] = [];
        finalCoverage.special[type].unshift({
          ...teraBlastEntry,
          category: "Special",
        });
      }
    }

    return finalCoverage;
  }

  async bestCoverage(oppTeam: PDZPokemon[]) {
    const coverage = await this.coverage();
    const recommendedCoverage: Coverage = JSON.parse(JSON.stringify(coverage));
    const allMoves = [
      ...recommendedCoverage.physical,
      ...recommendedCoverage.special,
    ];
    const numMoves = allMoves.length;
    const numOpponents = oppTeam.length;

    if (numMoves <= 4) {
      allMoves.forEach((move) => (move.recommended = true));
      return recommendedCoverage;
    }

    const damages: number[][] = allMoves.map((move) => {
      const stat =
        move.category === "Physical" ? this.baseStats.atk : this.baseStats.spa;
      return oppTeam.map((oppPokemon) => {
        const typeEffectiveness = oppPokemon.typechart();
        let value = move.ePower * (typeEffectiveness[move.type] || 1) * stat;
        if (move.stab) value *= 1.5;
        return value;
      });
    });

    const selectedMoveIndices = new Set<number>();
    const remainingMoveIndices = new Set<number>(
      Array.from({ length: numMoves }, (_, i) => i),
    );
    const maxEffectivenessPerOpponent = Array(numOpponents).fill(0);

    for (let i = 0; i < 4 && remainingMoveIndices.size > 0; i++) {
      let bestMoveIndex = -1;
      let maxGain = -1;

      for (const moveIndex of remainingMoveIndices) {
        let currentGain = 0;
        for (let j = 0; j < numOpponents; j++) {
          currentGain += Math.max(
            0,
            damages[moveIndex][j] - maxEffectivenessPerOpponent[j],
          );
        }

        if (currentGain > maxGain) {
          maxGain = currentGain;
          bestMoveIndex = moveIndex;
        }
      }

      if (bestMoveIndex !== -1) {
        selectedMoveIndices.add(bestMoveIndex);
        remainingMoveIndices.delete(bestMoveIndex);

        for (let j = 0; j < numOpponents; j++) {
          maxEffectivenessPerOpponent[j] = Math.max(
            maxEffectivenessPerOpponent[j],
            damages[bestMoveIndex][j],
          );
        }
      } else {
        break;
      }
    }

    selectedMoveIndices.forEach((index) => {
      allMoves[index].recommended = true;
    });
    return recommendedCoverage;
  }

  async learnset(): Promise<PDZMove[]> {
    let bySpecies = learnsetCache.get(this.ruleset);
    if (!bySpecies) {
      bySpecies = new Map();
      learnsetCache.set(this.ruleset, bySpecies);
    }
    let pending = bySpecies.get(this.id);
    if (!pending) {
      const cache = bySpecies;
      const id = this.id;
      const ruleset = this.ruleset;
      pending = (async () => {
        const learnset = await ruleset.learnsets.learnable(
          id,
          ruleset.restriction,
        );
        if (!learnset) return [];
        return Object.keys(learnset).map((move) => sharedMove(move, ruleset));
      })();
      pending.catch(() => {
        if (cache.get(id) === pending) cache.delete(id);
      });
      cache.set(id, pending);
    }
    return [...(await pending)];
  }

  async canLearn(moveString: string): Promise<boolean> {
    if (this.id === "smeargle") return true;
    let moveID = toID(moveString);
    return (await this.learnset()).some((move) => move.id === moveID);
  }
}
