import { Types } from "mongoose";
import {
  canDisputeReport,
  isReportOpponent,
  missingReplays,
  reportReviewer,
} from "./report-review";

const at = (iso: string) => new Date(iso);
const now = at("2026-12-10T00:00:00Z").getTime();
const round = { matchDeadline: at("2026-12-12T00:00:00Z") };
const report = { submittedAt: at("2026-12-09T00:00:00Z") };

describe("reportReviewer", () => {
  it("is nobody's job without a report", () => {
    expect(reportReviewer({}, round, true, now)).toBeNull();
  });

  it("is the opponent's before the deadline and the organizers' after it", () => {
    expect(reportReviewer({ report }, round, true, now)).toBe("opponent");
    expect(
      reportReviewer({ report }, round, true, round.matchDeadline.getTime()),
    ).toBe("organizers");
  });

  it("is always the organizers' while opponents can't approve", () => {
    expect(reportReviewer({ report }, round, false, now)).toBe("organizers");
  });

  it("goes to the organizers once disputed, or with no deadline", () => {
    expect(
      reportReviewer(
        { report: { ...report, dispute: { at: at("2026-12-09T01:00:00Z") } } },
        round,
        true,
        now,
      ),
    ).toBe("organizers");
    expect(reportReviewer({ report }, {}, true, now)).toBe("organizers");
  });

  it("puts a match's own deadline before the round's", () => {
    const early = { report, deadline: at("2026-12-09T12:00:00Z") };
    const later = { report, deadline: at("2026-12-20T00:00:00Z") };
    expect(reportReviewer(early, round, true, now)).toBe("organizers");
    expect(
      reportReviewer(later, round, true, at("2026-12-15T00:00:00Z").getTime()),
    ).toBe("opponent");
  });
});

describe("isReportOpponent", () => {
  const side1 = { team: { _id: new Types.ObjectId() } };
  const side2 = { team: { _id: new Types.ObjectId() } };

  it("names the side that didn't send the report", () => {
    const matchup = { side1, side2, report: { team: side1.team._id } };
    expect(isReportOpponent(matchup, "side2")).toBe(true);
    expect(isReportOpponent(matchup, "side1")).toBe(false);
    expect(isReportOpponent(matchup, null)).toBe(false);
    expect(isReportOpponent({ side1, side2, report: {} }, "side2")).toBe(false);
  });
});

describe("missingReplays", () => {
  it("wants a replay for every game, and at least one game", () => {
    expect(missingReplays([])).toBe(true);
    expect(missingReplays([{ replay: "https://a" }, {}])).toBe(true);
    expect(missingReplays([{ replay: "https://a" }])).toBe(false);
  });
});

describe("canDisputeReport", () => {
  it("allows one dispute per version of the report", () => {
    const submittedAt = at("2026-12-09T00:00:00Z");
    expect(canDisputeReport({ submittedAt })).toBe(true);
    expect(
      canDisputeReport({
        submittedAt,
        dispute: { at: at("2026-12-09T01:00:00Z") },
      }),
    ).toBe(false);
    expect(
      canDisputeReport({
        submittedAt,
        dispute: { at: at("2026-12-08T01:00:00Z") },
      }),
    ).toBe(true);
  });
});
