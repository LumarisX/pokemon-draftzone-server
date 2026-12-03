import { ModdedAbilityDataTable, ModdedSpeciesDataTable } from "@pkmn/sim";

export const Species: ModdedSpeciesDataTable = {
  heatranmega: {
    inherit: true,
    abilities: { 0: "Water Compaction" },
  },
  tatsugiricurlymega: {
    inherit: true,
    abilities: { 0: "Special Order" },
  },
  tatsugiridroopymega: {
    inherit: true,
    abilities: { 0: "Special Order" },
  },
  tatsugiristretchymega: {
    inherit: true,
    abilities: { 0: "Special Order" },
  },
};

export const Abilities: ModdedAbilityDataTable = {
  specialorder: {
    flags: {},
    name: "Special Order",
    rating: 4,
    num: 320,
    gen: 9,
    shortDesc: "On switch-in, this Pokemon's Sp. Atk is raised by 1 stage.",
  },
  stalwart: {
    inherit: true,
    desc: "This Pokemon's moves ignore substitutes and cannot be redirected to a different target by any effect.",
    shortDesc:
      "This Pokemon's moves ignore substitutes and cannot be redirected by any effect.",
  },
  toxicboost: {
    inherit: true,
    desc: "While this Pokemon is poisoned, the power of its physical attacks is multiplied by 2.",
    shortDesc:
      "While this Pokemon is poisoned, its physical attacks have 2× power.",
  },
};
