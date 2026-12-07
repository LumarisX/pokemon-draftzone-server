import { CERTIFIED_SHUFFLE_ALGORITHM, certifiedRandomSeedOrder } from "./bracket";

describe("certifiedRandomSeedOrder", () => {
  const teamIds = ["team-c", "team-a", "team-e", "team-b", "team-d"];

  it("returns a permutation of the input", () => {
    const { seedOrder } = certifiedRandomSeedOrder(teamIds);
    expect([...seedOrder].sort()).toEqual([...teamIds].sort());
  });

  it("hashes the canonicalized input so submission order cannot matter", () => {
    const a = certifiedRandomSeedOrder(teamIds);
    const b = certifiedRandomSeedOrder([...teamIds].reverse());
    expect(a.inputTeamsHash).toBe(b.inputTeamsHash);
    expect(a.inputTeamsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.algorithmVersion).toBe(CERTIFIED_SHUFFLE_ALGORITHM);
  });

  it("actually randomizes", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      seen.add(certifiedRandomSeedOrder(teamIds).seedOrder.join(","));
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});
