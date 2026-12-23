import { ExternalTournament } from "@modules/tournament/sub-modules/external-tournament/external-tournament.domain";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { externalRow, tournamentFacts } from "./leagues-home.domain";

const NOW = new Date("2026-12-05T12:00:00Z").getTime();
const at = (hours: number) => new Date(NOW + hours * 3600 * 1000);

function hosted(overrides: Record<string, unknown> = {}): HostedTournament {
  return {
    rounds: [],
    trades: [],
    matchSettings: undefined,
    tradeSettings: { teams: true, freeAgents: true, approvedBy: "organizers" },
    signUpDeadline: at(24),
    draftStart: undefined,
    publicSignUpsOpen: () => true,
    ...overrides,
  } as unknown as HostedTournament;
}

describe("tournamentFacts", () => {
  it("finds the next round deadline still ahead", () => {
    const facts = tournamentFacts(
      hosted({
        rounds: [
          { name: "Week 1", matchDeadline: at(-24) },
          { name: "Week 3", matchDeadline: at(96) },
          { name: "Week 2", matchDeadline: at(48) },
        ],
      }),
      NOW,
    );
    expect(facts.nextRoundDeadline).toEqual({
      round: "Week 2",
      when: at(48).toISOString(),
    });
  });

  it("lets coaches report unless the organizer turned it off", () => {
    expect(tournamentFacts(hosted(), NOW).coachReporting).toBe(true);
    expect(
      tournamentFacts(
        hosted({ matchSettings: { coachReporting: false } }),
        NOW,
      ).coachReporting,
    ).toBe(false);
  });
});

describe("externalRow", () => {
  function external(next: unknown, score = { wins: 0, losses: 0 }) {
    return {
      slug: "ext-1",
      teamName: "Away Team",
      leagueName: "Off-Site League",
      format: { name: "VGC" },
      ruleset: { name: "Paldea Dex" },
      team: [],
      unresolvedTeam: [],
      getScore: () => score,
      getForm: () => [],
      getNextMatch: () => next,
    } as unknown as ExternalTournament;
  }

  it("shows the next match and no record before a game is played", () => {
    const row = externalRow(
      external({
        round: "Week 4",
        matchupId: "m9",
        when: at(24).toISOString(),
        exactTime: true,
        opponent: { name: "Rivals", coach: null },
      }),
      NOW,
    );
    expect(row.teams[0].record).toBeNull();
    expect(row.items).toEqual([
      expect.objectContaining({
        kind: "match",
        tier: "soon",
        matchup: expect.objectContaining({ id: "m9", slug: null }),
      }),
    ]);
  });

  it("falls back to no match when nothing is scheduled", () => {
    const row = externalRow(external(null, { wins: 2, losses: 1 }), NOW);
    expect(row.teams[0].record).toEqual({ wins: 2, draws: 0, losses: 1 });
    expect(row.items).toEqual([{ kind: "noMatch", tier: "waiting", when: null }]);
  });
});
