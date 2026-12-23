import { getRuleset } from "@core/data/rulesets/rulesets";

export const DEMO_LEAGUE_SLUG = "demo-league";
export const DEMO_FORMAT = "Singles";
export const DEMO_RULESET = "Paldea Dex";
export const DEMO_BUDGET = 100;
export const DEMO_VIEWER_TEAM = "dallas-starmies";
export const DEMO_RIVAL_TEAM = "jacksonville-manectrics";

export const TIER_COSTS = { S: 18, A: 15, B: 12, C: 9, D: 6, E: 3, F: 1 };
export type TierName = keyof typeof TIER_COSTS;

const TIER_COLORS: Record<TierName, string> = {
  S: "#e5484d",
  A: "#f76b15",
  B: "#ffc53d",
  C: "#46a758",
  D: "#0090ff",
  E: "#8e4ec6",
  F: "#8b8d98",
};

type Pick = [id: string, tier: TierName, move: string];

export type DemoTeam = {
  key: string;
  name: string;
  coach: string;
  timezone: string;
  picks: Pick[];
};

export const DEMO_TEAMS: DemoTeam[] = [
  {
    key: "indiana-poisons",
    name: "Indiana Poisons",
    coach: "Koga",
    timezone: "America/New_York",
    picks: [
      ["darkrai", "S", "Dark Pulse"],
      ["roaringmoon", "S", "Knock Off"],
      ["rillaboom", "A", "Grassy Glide"],
      ["heatran", "A", "Magma Storm"],
      ["tinkaton", "B", "Gigaton Hammer"],
      ["moltres", "C", "Flamethrower"],
      ["hippowdon", "D", "Earthquake"],
      ["weezinggalar", "D", "Strange Steam"],
    ],
  },
  {
    key: "cinnabar-reds",
    name: "Cinnabar Reds",
    coach: "Blaine",
    timezone: "Europe/London",
    picks: [
      ["landorustherian", "S", "Earthquake"],
      ["ironvaliant", "S", "Moonblast"],
      ["cinderace", "A", "Pyro Ball"],
      ["dragonite", "A", "Extreme Speed"],
      ["zapdos", "B", "Hurricane"],
      ["weavile", "C", "Triple Axel"],
      ["skeledirge", "D", "Torch Song"],
      ["fezandipiti", "D", "Beat Up"],
    ],
  },
  {
    key: "dallas-starmies",
    name: "Dallas Starmies",
    coach: "Misty",
    timezone: "America/Chicago",
    picks: [
      ["dragapult", "S", "Shadow Ball"],
      ["garchomp", "A", "Earthquake"],
      ["kingambit", "A", "Sucker Punch"],
      ["volcarona", "A", "Fiery Dance"],
      ["rotomwash", "B", "Hydro Pump"],
      ["clefable", "C", "Moonblast"],
      ["gliscor", "C", "Earthquake"],
      ["slowkinggalar", "D", "Sludge Bomb"],
    ],
  },
  {
    key: "arizona-lycanrocs",
    name: "Arizona Lycanrocs",
    coach: "Brock",
    timezone: "America/Los_Angeles",
    picks: [
      ["kyurem", "S", "Ice Beam"],
      ["zamazenta", "S", "Body Press"],
      ["samurotthisui", "A", "Ceaseless Edge"],
      ["tornadustherian", "B", "Bleakwind Storm"],
      ["ironcrown", "B", "Tachyon Cutter"],
      ["glimmora", "C", "Power Gem"],
      ["hatterene", "C", "Psychic"],
      ["gastrodon", "D", "Earth Power"],
    ],
  },
  {
    key: "jacksonville-manectrics",
    name: "Jacksonville Manectrics",
    coach: "Lt. Surge",
    timezone: "America/New_York",
    picks: [
      ["greattusk", "S", "Headlong Rush"],
      ["gholdengo", "S", "Make It Rain"],
      ["ironmoth", "A", "Fiery Dance"],
      ["meowscarada", "B", "Flower Trick"],
      ["excadrill", "B", "Iron Head"],
      ["primarina", "C", "Moonblast"],
      ["corviknight", "C", "Brave Bird"],
      ["toxapex", "D", "Surf"],
    ],
  },
  {
    key: "minnesota-vileplume",
    name: "Minnesota Vileplume",
    coach: "Erika",
    timezone: "Europe/Paris",
    picks: [
      ["ogerponwellspring", "S", "Ivy Cudgel"],
      ["walkingwake", "A", "Hydro Steam"],
      ["ursaluna", "A", "Facade"],
      ["tyranitar", "B", "Stone Edge"],
      ["latias", "B", "Draco Meteor"],
      ["garganacl", "B", "Salt Cure"],
      ["scizor", "C", "Bullet Punch"],
      ["mandibuzz", "D", "Foul Play"],
    ],
  },
  {
    key: "minnesota-nidokings",
    name: "Minnesota Nidokings",
    coach: "Giovanni",
    timezone: "America/Denver",
    picks: [
      ["tinglu", "S", "Ruination"],
      ["ragingbolt", "S", "Thunderclap"],
      ["pecharunt", "A", "Malignant Chain"],
      ["serperior", "B", "Leaf Storm"],
      ["hydreigon", "B", "Draco Meteor"],
      ["irontreads", "C", "Earthquake"],
      ["azumarill", "C", "Aqua Jet"],
      ["umbreon", "D", "Foul Play"],
    ],
  },
  {
    key: "los-angeles-unown",
    name: "Los Angeles Unown",
    coach: "Sabrina",
    timezone: "Australia/Sydney",
    picks: [
      ["enamorus", "S", "Moonblast"],
      ["deoxysspeed", "A", "Psycho Boost"],
      ["ceruledge", "A", "Bitter Blade"],
      ["dondozo", "A", "Wave Crash"],
      ["latios", "B", "Luster Purge"],
      ["greninja", "C", "Hydro Pump"],
      ["blissey", "C", "Seismic Toss"],
      ["talonflame", "D", "Brave Bird"],
    ],
  },
];

export const DEMO_RULES = [
  {
    title: "Draft",
    body: "Snake draft, 8 rounds. Every team has 100 points to spend, and each Pokémon can only be on one team.",
  },
  {
    title: "Matches",
    body: "One best-of-one match a round on Pokémon Showdown. Bring 6 of your 8 Pokémon. Find a time with your opponent before the round's deadline.",
  },
  {
    title: "Playoffs",
    body: "The top 4 teams after round 7 make the playoffs. First plays fourth and second plays third.",
  },
  {
    title: "Trades",
    body: "Teams can trade until round 7. An organizer approves every trade, and it takes effect the following round.",
  },
];

const TIER_BY_USAGE: Record<string, TierName> = {
  OU: "A",
  UUBL: "B",
  UU: "C",
  RUBL: "D",
  RU: "D",
  NUBL: "E",
  NU: "E",
  PUBL: "E",
  PU: "E",
  ZUBL: "F",
  ZU: "F",
};
const BANNED_USAGE = new Set(["Uber", "AG"]);
const SAME_POKEMON = new Set([
  "basculinbluestriped",
  "basculinwhitestriped",
  "meowsticf",
  "oinkolognef",
  "squawkabillyblue",
  "squawkabillyyellow",
  "squawkabillywhite",
  "eiscuenoice",
  "miniormeteor",
  "toxtricitylowkey",
  "zarudedada",
  "greninjabond",
  "keldeoresolute",
  "meloettapirouette",
  "palafinhero",
]);

export type DemoTierEntry = { name: string; tier?: TierName; banned?: true };

export function demoTierList(): Map<string, DemoTierEntry> {
  const drafted = new Map(
    DEMO_TEAMS.flatMap((team) =>
      team.picks.map(([id, tier]) => [id, tier] as const),
    ),
  );
  const entries = new Map<string, DemoTierEntry>();
  for (const species of getRuleset(DEMO_RULESET).species) {
    const id: string = species.id;
    if (SAME_POKEMON.has(id)) continue;
    const tier = drafted.get(id) ?? TIER_BY_USAGE[species.tier];
    if (tier) entries.set(id, { name: species.name, tier });
    else if (BANNED_USAGE.has(species.tier))
      entries.set(id, { name: species.name, banned: true });
  }
  return entries;
}

export function demoTiers(): { name: TierName; cost: number; color: string }[] {
  return (Object.keys(TIER_COSTS) as TierName[]).map((name) => ({
    name,
    cost: TIER_COSTS[name],
    color: TIER_COLORS[name],
  }));
}
