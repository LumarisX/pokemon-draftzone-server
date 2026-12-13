import { copyKos, hasUniqueVictims, koCountsFor, koPokemon } from "./kos";

const kos = [
  {
    victim: { team: "b", pokemon: "gengar" },
    attacker: { team: "a", pokemon: "garchomp" },
    indirect: false,
  },
  {
    victim: { team: "b", pokemon: "snorlax" },
    attacker: { team: "a", pokemon: "garchomp" },
    indirect: true,
    note: " Stealth Rock ",
  },
  {
    victim: { team: "a", pokemon: "toxapex" },
    attacker: { team: "a", pokemon: "garchomp" },
    indirect: false,
  },
  {
    victim: { team: "a", pokemon: "pikachu" },
    attacker: { team: "a", pokemon: "pikachu" },
    indirect: false,
  },
];

describe("kos", () => {
  it("splits an attacker's KOs into direct, indirect and teammate", () => {
    expect(koCountsFor(kos, "a", "garchomp")).toEqual({
      direct: 1,
      indirect: 1,
      teammate: 1,
    });
  });

  it("credits nobody for a self KO", () => {
    expect(koCountsFor(kos, "a", "pikachu")).toEqual({
      direct: 0,
      indirect: 0,
      teammate: 0,
    });
  });

  it("rejects a Pokémon knocked out twice in one game", () => {
    expect(hasUniqueVictims(kos)).toBe(true);
    expect(hasUniqueVictims([...kos, kos[0]])).toBe(false);
    expect(hasUniqueVictims(undefined)).toBe(true);
  });

  it("copies refs and trims notes, dropping empty ones", () => {
    const copied = copyKos([...kos, { ...kos[0], note: "  " }]);
    expect(copied[1].note).toBe("Stealth Rock");
    expect(copied[4]).not.toHaveProperty("note");
    expect(copied[0].victim).not.toBe(kos[0].victim);
  });

  it("lists every Pokémon a KO names", () => {
    expect(koPokemon([kos[0], { victim: kos[1].victim, indirect: false }])).toEqual(
      [kos[0].victim, kos[0].attacker, kos[1].victim],
    );
  });
});
