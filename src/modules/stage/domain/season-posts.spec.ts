import {
  matchLine,
  plain,
  reminderDue,
  reminderLead,
  roundPost,
  splitMessage,
} from "./season-posts";

const HOUR = 60 * 60 * 1000;
const day = (date: number) => new Date(Date.UTC(2026, 0, date));
const rounds = (...dates: (number | null)[]) =>
  dates.map((date) => ({ matchDeadline: date ? day(date) : null }));

describe("season posts", () => {
  it("reminds a day ahead, sooner when the round is short", () => {
    expect(reminderLead(rounds(1, 8), 1)).toBe(24 * HOUR);
    expect(reminderLead(rounds(1, 4), 1)).toBe(18 * HOUR);
    expect(reminderLead(rounds(3), 0, day(1))).toBe(12 * HOUR);
    expect(reminderLead(rounds(null, 8), 1)).toBe(24 * HOUR);
    expect(reminderLead(rounds(8), 0)).toBe(24 * HOUR);
  });

  it("is due only inside the lead and never after the deadline", () => {
    expect(reminderDue(day(3), 24 * HOUR, day(1))).toBe(false);
    expect(reminderDue(day(3), 24 * HOUR, day(2))).toBe(true);
    expect(reminderDue(day(3), 24 * HOUR, day(3))).toBe(false);
    expect(reminderDue(null, 24 * HOUR, day(3))).toBe(false);
  });

  it("keeps a team name from pinging or formatting", () => {
    expect(plain("<@123456789012345678>")).not.toContain("<@1");
    expect(plain("@everyone")).not.toContain("@everyone");
    expect(plain("**Loud**")).toBe("\\*\\*Loud\\*\\*");
  });

  it("pings only coaches still to play", () => {
    const side1 = { name: "Reds", tag: "<@123456789012345678>" };
    const side2 = { name: "Unown", tag: "Sabrina" };
    expect(matchLine({ side1, side2, state: "open" })).toBe(
      "- **Reds** (<@123456789012345678>) vs **Unown** (Sabrina)",
    );
    expect(matchLine({ side1, side2, state: "reported" })).toBe(
      "- **Reds** vs **Unown**, result in review",
    );
    expect(
      matchLine({ side1, side2, state: "done", score: { side1: 2, side2: 1 } }),
    ).toBe("- **Reds** 2 – 1 **Unown**");
    expect(
      matchLine({ side1: { ...side1, dropped: true }, side2, state: "open" }),
    ).toContain("**Reds** (dropped)");
  });

  it("splits a long round between lines", () => {
    const parts = splitMessage(["a".repeat(6), "b".repeat(6), "c".repeat(2)], 10);
    expect(parts).toEqual(["aaaaaa", "bbbbbb\ncc"]);
  });

  it("leaves out a deadline that has passed and a lone stage's name", () => {
    const [text] = roundPost({
      tournament: "Cup",
      round: "Round 2",
      deadline: day(1),
      groups: [{ name: "Regular Season", matches: [] }],
      url: "https://x.test/schedule",
      again: false,
      now: day(2),
    });
    expect(text).toBe("**Round 2** of **Cup** has started!\n<https://x.test/schedule>");
  });
});
