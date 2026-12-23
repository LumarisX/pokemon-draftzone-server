import {
  DEFAULT_POOL_RULES,
  PoolRules,
  planPoolRules,
  readRules,
  sharedPoolRules,
} from "./pool-rules";

const pool = (rules: Partial<PoolRules> = {}, status = "PRE_DRAFT") => ({
  ...DEFAULT_POOL_RULES,
  ...rules,
  status,
});

describe("sharedPoolRules", () => {
  it("falls back to the defaults with no pools", () => {
    expect(sharedPoolRules(undefined, [])).toEqual(DEFAULT_POOL_RULES);
  });

  it("is whatever the only pool uses, over anything stored", () => {
    expect(
      sharedPoolRules({ orderProgression: "linear" }, [
        pool({ orderProgression: "thuemorse" }),
      ]).orderProgression,
    ).toBe("thuemorse");
  });

  it("takes the most common value when an older tournament has none stored", () => {
    const pools = [
      pool({ timerLength: 600 }),
      pool({ timerLength: 7200 }),
      pool({ timerLength: 7200 }),
    ];
    expect(sharedPoolRules(undefined, pools).timerLength).toBe(7200);
  });

  it("compares dates by time", () => {
    const at = "2027-01-05T00:00:00.000Z";
    const pools = [
      pool({ draftStart: new Date("2027-01-01T00:00:00.000Z") }),
      pool({ draftStart: new Date(at) }),
      pool({ draftStart: new Date(at) }),
    ];
    expect(sharedPoolRules(undefined, pools).draftStart).toEqual(new Date(at));
  });

  it("shares a channel only when every pool posts there", () => {
    const split = [pool({ channelId: "1" }), pool({ channelId: "2" })];
    const same = [pool({ channelId: "1" }), pool({ channelId: "1" })];
    expect(sharedPoolRules(undefined, split).channelId).toBeNull();
    expect(sharedPoolRules(undefined, same).channelId).toBe("1");
  });
});

describe("planPoolRules", () => {
  it("changes the pools that follow and leaves a pool with its own value", () => {
    const { shared, pools } = planPoolRules(
      { timerLength: 3600 },
      [pool(), pool({ timerLength: 600 })],
      { timerLength: 7200 },
      [],
    );
    expect(shared.timerLength).toBe(7200);
    expect(pools).toEqual([
      { own: {}, followed: { timerLength: 7200 } },
      { own: {}, followed: {} },
    ]);
  });

  it("lets a pool keep a value it was sent, even one that matched before", () => {
    const { pools } = planPoolRules(
      { timerLength: 3600 },
      [pool(), pool()],
      { timerLength: 7200 },
      [{}, { timerLength: 3600 }],
    );
    expect(pools[1]).toEqual({ own: {}, followed: {} });
  });

  it("never moves what is fixed in a pool that has started", () => {
    const { pools } = planPoolRules(
      {},
      [pool({}, "IN_PROGRESS"), pool()],
      { orderProgression: "linear", allowRemovals: true },
      [],
    );
    expect(pools[0].followed).toEqual({ allowRemovals: true });
    expect(pools[1].followed).toEqual({
      orderProgression: "linear",
      allowRemovals: true,
    });
  });
});

describe("readRules", () => {
  it("reads dates, clears what can be empty and ignores other nulls", () => {
    expect(
      readRules({
        draftStart: "2027-01-05T00:00:00.000Z",
        draftEnd: null,
        channelId: null,
        sequentialTurns: null,
      }),
    ).toEqual({
      draftStart: new Date("2027-01-05T00:00:00.000Z"),
      draftEnd: null,
      channelId: null,
    });
  });
});
