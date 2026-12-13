import { playedInGame } from "./played";

describe("playedInGame", () => {
  it("counts a Pokémon that survived, fainted or scored a KO", () => {
    expect(playedInGame("survived")).toBe(true);
    expect(playedInGame("fainted")).toBe(true);
    expect(playedInGame("brought", 1)).toBe(true);
  });

  it("does not count one that stayed on the bench", () => {
    expect(playedInGame("brought")).toBe(false);
    expect(playedInGame(undefined)).toBe(false);
  });
});
