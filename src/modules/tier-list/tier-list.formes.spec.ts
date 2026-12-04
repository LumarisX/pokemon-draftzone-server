import { getRuleset } from "@core/data/rulesets/rulesets";
import {
  defaultFormes,
  formeKind,
  isTierRow,
  tierRowFor,
} from "./tier-list.formes";

describe("tier list formes", () => {
  const natdex = getRuleset("Gen9 NatDex");
  const za = getRuleset("ZA NatDex");

  it.each([
    ["charizardmegax", ["charizard"]],
    ["kyogreprimal", ["kyogre"]],
    ["zaciancrowned", ["zacian"]],
    ["necrozmaultra", ["necrozmadawnwings", "necrozmaduskmane"]],
  ])("lets %s use the forme it comes from", (id, formes) => {
    expect(formeKind(natdex, id)).toBe("transformation");
    expect(isTierRow(natdex, id)).toBe(true);
    expect(defaultFormes(natdex, id)).toEqual(formes);
  });

  it.each(["charizard", "kyogre", "zacian"])(
    "leaves the mega or item forme off %s",
    (id) => {
      expect(defaultFormes(natdex, id)).toEqual([]);
    },
  );

  it.each([
    ["terapagos", ["terapagosterastal", "terapagosstellar"]],
    ["palafin", ["palafinhero"]],
    ["aegislash", ["aegislashblade"]],
    ["darmanitangalar", ["darmanitangalarzen"]],
    ["greninjabond", ["greninjaash"]],
  ])("folds the battle forms into %s", (id, formes) => {
    expect(defaultFormes(natdex, id)).toEqual(formes);
    for (const forme of formes) {
      expect(isTierRow(natdex, forme)).toBe(false);
      expect(tierRowFor(natdex, forme)).toBe(id);
    }
  });

  it("folds formes that battle identically into the first of them", () => {
    expect(tierRowFor(natdex, "genesectdouse")).toBe("genesect");
    expect(tierRowFor(natdex, "keldeoresolute")).toBe("keldeo");
    expect(tierRowFor(natdex, "zarudedada")).toBe("zarude");
    expect(tierRowFor(natdex, "squawkabillywhite")).toBe("squawkabillyyellow");
  });

  it.each([
    "rotomwash",
    "rotomheat",
    "meowsticf",
    "indeedeef",
    "basculegionf",
    "oinkolognef",
    "arceusfire",
    "silvallywater",
    "ogerponwellspring",
    "giratinaorigin",
    "taurospaldeacombat",
  ])("keeps %s as its own row", (id) => {
    expect(formeKind(natdex, id)).toBe("row");
  });

  it("treats megas the data does not flag as megas", () => {
    expect(formeKind(za, "meowsticfmega")).toBe("transformation");
    expect(defaultFormes(za, "meowsticfmega")).toEqual(["meowsticf"]);
    expect(formeKind(za, "tatsugiricurlymega")).toBe("transformation");
  });

  it("hides a battle forme whose source is not in the ruleset", () => {
    expect(isTierRow(natdex, "mimikyubustedtotem")).toBe(false);
    expect(tierRowFor(natdex, "mimikyubustedtotem")).toBeUndefined();
  });
});
