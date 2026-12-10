import { draftSeats, roundOrder, roundSeats } from "./progression";

describe("roundSeats", () => {
  it("keeps the same seats every round for linear", () => {
    expect(draftSeats(3, 3, "linear")).toEqual([
      [0, 1, 2],
      [0, 1, 2],
      [0, 1, 2],
    ]);
  });

  it("reverses every odd round for snake", () => {
    expect(draftSeats(3, 4, "snake")).toEqual([
      [0, 1, 2],
      [2, 1, 0],
      [0, 1, 2],
      [2, 1, 0],
    ]);
  });

  it("follows classic Thue–Morse for two teams", () => {
    expect(draftSeats(2, 8, "thuemorse").map((seats) => seats[0])).toEqual([
      0, 1, 1, 0, 1, 0, 0, 1,
    ]);
  });

  it("matches the greedy fair sequence for three teams", () => {
    expect(draftSeats(3, 12, "thuemorse").map((seats) => seats.join(""))).toEqual([
      "012", "210", "210", "012", "120", "021",
      "021", "120", "210", "012", "102", "201",
    ]);
  });

  it("matches the greedy fair sequence for four teams", () => {
    expect(draftSeats(4, 12, "thuemorse").map((seats) => seats.join(""))).toEqual([
      "0123", "3210", "3210", "0123", "2130", "0312",
      "0312", "2130", "1320", "0231", "2031", "1302",
    ]);
  });

  it("reverses the first round of each pair in the second", () => {
    const rounds = draftSeats(18, 12, "thuemorse");
    for (let round = 0; round < rounds.length; round += 2) {
      expect(rounds[round + 1]).toEqual([...rounds[round]].reverse());
    }
  });

  it("falls back to linear for an unknown progression", () => {
    expect(roundSeats(3, 1, "bogus" as never)).toEqual([0, 1, 2]);
  });

  it("seats every team exactly once in every round", () => {
    for (const progression of ["linear", "snake", "thuemorse"] as const) {
      for (const seats of draftSeats(5, 8, progression)) {
        expect([...seats].sort()).toEqual([0, 1, 2, 3, 4]);
      }
    }
  });
});

describe("roundOrder", () => {
  it("maps seats onto the teams it is given", () => {
    expect(roundOrder(["A", "B", "C"], 1, "snake")).toEqual(["C", "B", "A"]);
  });

  it("returns nothing for no teams", () => {
    expect(roundOrder([], 0, "snake")).toEqual([]);
  });
});
