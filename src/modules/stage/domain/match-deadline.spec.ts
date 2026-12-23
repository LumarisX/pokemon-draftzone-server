import { deadlineView, isLate, matchDeadline } from "./match-deadline";

const NOW = new Date("2026-12-23T12:00:00Z").getTime();
const PAST = new Date("2026-12-20T12:00:00Z");
const FUTURE = new Date("2026-12-27T12:00:00Z");

const open = (extra: Record<string, unknown> = {}) => ({
  side1: { team: "a" },
  side2: { team: "b" },
  ...extra,
});

describe("matchDeadline", () => {
  it("uses the match's own deadline before the round's", () => {
    expect(matchDeadline({ deadline: FUTURE }, { matchDeadline: PAST })).toBe(FUTURE);
    expect(matchDeadline({ deadline: null }, { matchDeadline: PAST })).toBe(PAST);
    expect(matchDeadline({}, null)).toBeNull();
  });
});

describe("isLate", () => {
  it("is late once the deadline passes with no result", () => {
    expect(isLate(open(), { matchDeadline: PAST }, NOW)).toBe(true);
    expect(isLate(open(), { matchDeadline: FUTURE }, NOW)).toBe(false);
    expect(isLate(open(), {}, NOW)).toBe(false);
  });

  it("follows a new deadline, even when a match time is set", () => {
    expect(isLate(open({ deadline: FUTURE }), { matchDeadline: PAST }, NOW)).toBe(false);
    expect(isLate(open({ deadline: PAST }), { matchDeadline: FUTURE }, NOW)).toBe(true);
    expect(isLate(open({ scheduledDate: FUTURE }), { matchDeadline: PAST }, NOW)).toBe(true);
  });

  it.each([
    ["it has a result", { winner: "side1" }],
    ["a report waits for review", { report: { submittedAt: PAST } }],
    ["an organizer ruled on who advances", { advances: "none" }],
    ["a side is still unknown", { side2: {} }],
  ])("is not late when %s", (_, extra) => {
    expect(isLate(open(extra), { matchDeadline: PAST }, NOW)).toBe(false);
  });

  it("says whether the deadline is the match's own", () => {
    expect(deadlineView(open({ deadline: PAST }), {})).toEqual({
      deadline: PAST,
      ownDeadline: true,
      late: true,
    });
    expect(deadlineView(open(), {})).toEqual({
      deadline: null,
      ownDeadline: false,
      late: false,
    });
  });
});
