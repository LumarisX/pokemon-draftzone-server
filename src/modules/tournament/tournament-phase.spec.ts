import { ErrorCodes } from "@core/pdz-error-codes";
import {
  assertAllowed,
  assertWhen,
  inferPhase,
  laterPhase,
  phaseAllows,
  phaseForPools,
  phasesBefore,
  poolsAllow,
  poolStateOf,
} from "./tournament-phase";

describe("tournament phase", () => {
  it("names the phases before a phase", () => {
    expect(phasesBefore("drafting")).toEqual(["setup", "signups", "roster-locked"]);
    expect(phasesBefore("setup")).toEqual([]);
  });

  it("picks the later of two phases", () => {
    expect(laterPhase("roster-locked", "signups")).toBe("roster-locked");
    expect(laterPhase("signups", "matches")).toBe("matches");
  });

  it.each([
    [[], null],
    [["PRE_DRAFT", "PRE_DRAFT"], null],
    [["PRE_DRAFT", "IN_PROGRESS"], "drafting"],
    [["PAUSED"], "drafting"],
    [["COMPLETED", "IN_PROGRESS"], "drafting"],
    [["COMPLETED", "PRE_DRAFT"], "drafting"],
    [["COMPLETED", "COMPLETED"], "matches"],
  ] as const)("pools %j put the tournament in %s", (statuses, phase) => {
    expect(phaseForPools(statuses)).toBe(phase);
  });

  it("infers a phase from what a tournament already holds", () => {
    const base = {
      completed: false,
      poolStatuses: [],
      signUpsOpen: false,
      applications: 0,
    };
    expect(inferPhase(base)).toBe("setup");
    expect(inferPhase({ ...base, signUpsOpen: true })).toBe("signups");
    expect(inferPhase({ ...base, applications: 3 })).toBe("signups");
    expect(inferPhase({ ...base, poolStatuses: ["IN_PROGRESS"] })).toBe("drafting");
    expect(inferPhase({ ...base, poolStatuses: ["COMPLETED"] })).toBe("matches");
    expect(
      inferPhase({ ...base, completed: true, poolStatuses: ["IN_PROGRESS"] }),
    ).toBe("completed");
  });

  it("allows trades once drafting starts and until completion", () => {
    expect(phaseAllows({ phase: "drafting" }, "trades")).toBe(true);
    expect(phaseAllows({ phase: "matches" }, "trades")).toBe(true);
    expect(phaseAllows({ phase: "roster-locked" }, "trades")).toBe(false);
    expect(phaseAllows({ phase: "completed" }, "trades")).toBe(false);
  });

  it.each([
    [{ status: "PRE_DRAFT" }, "forming"],
    [{ status: "IN_PROGRESS" }, "drafting"],
    [{ status: "PAUSED" }, "drafting"],
    [{ status: "COMPLETED" }, "done"],
    [{ status: "COMPLETED", playingAt: null }, "done"],
    [{ status: "COMPLETED", playingAt: new Date() }, "playing"],
  ] as const)("pool %j is %s", (pool, state) => {
    expect(poolStateOf({ name: "Pool A", ...pool })).toBe(state);
  });

  it("names the first pool that blocks an action", () => {
    const pools = [
      { name: "Pool A", status: "COMPLETED" as const, playingAt: new Date() },
      { name: "Pool B", status: "PAUSED" as const },
    ];
    expect(poolsAllow(pools, "trades")?.name).toBe("Pool B");
    expect(poolsAllow([pools[0]], "trades")).toBeNull();
    expect(poolsAllow([pools[0]], "makeup-picks")).toBeNull();
    expect(poolsAllow([pools[1]], "makeup-picks")?.name).toBe("Pool B");
    expect(() => assertWhen({ phase: "matches" }, "play-matchups", pools)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: "Pool B is still drafting." }),
      }),
    );
  });

  it("checks the tournament phase before the pools", () => {
    expect(() =>
      assertWhen({ phase: "completed" }, "trades", [
        { name: "Pool A", status: "COMPLETED" },
      ]),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ phase: "completed" }),
      }),
    );
  });

  it("checks the role before the phase", () => {
    const tournament = { owner: "auth0|owner", staff: [], phase: "matches" as const };
    expect(() => assertAllowed(tournament, "auth0|stranger", "lock-roster")).toThrow(
      expect.objectContaining({ code: ErrorCodes.AUTH.FORBIDDEN.code }),
    );
    expect(() => assertAllowed(tournament, "auth0|owner", "lock-roster")).toThrow(
      expect.objectContaining({
        code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code,
        details: expect.objectContaining({
          reason: "Not while the tournament is in Matches. Allowed in Sign-Ups.",
        }),
      }),
    );
  });
});
