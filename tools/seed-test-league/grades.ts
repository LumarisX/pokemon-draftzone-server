import { Db, ObjectId } from "mongodb";
import { FACTORS } from "../../src/modules/power-ranking/power-ranking.domain";
import { Rng } from "../draft-sim/rng";

const MAX_GRADE = 5;
const BLURBS = [
  "Speed control for days.",
  "Hazard stack looks scary.",
  "Too many Ground weaknesses.",
  "One bad matchup away from sweeping the league.",
  "Paper thin on the special side.",
  "Best picks of the draft, no contest.",
  "Overpaid for the first round.",
  "Sleeper team, watch out.",
];

export type GradedTeam = {
  id: ObjectId;
  pool: ObjectId;
  roster: string[];
  coachAccounts: string[];
  quality: number;
};

function clampGrade(value: number): number {
  return Math.min(MAX_GRADE, Math.max(0, Math.round(value)));
}

function factorsFor(rng: Rng, quality: number): Record<string, number> {
  const base = 1 + (quality / MAX_GRADE) * 4;
  return Object.fromEntries(
    FACTORS.map((factor) => [
      factor,
      Math.min(5, Math.max(1, Math.round(base + rng.between(-1.5, 1.5)))),
    ]),
  );
}

export async function seedGrades(
  db: Db,
  rng: Rng,
  tournamentId: ObjectId,
  teams: GradedTeam[],
  graders: string[],
  window: { from: Date; cutoff: Date; now: Date },
  preseason: boolean,
): Promise<{ ballots: number; events: number }> {
  const events: Record<string, unknown>[] = [];
  const ballots: Record<string, unknown>[] = [];
  const span = window.cutoff.getTime() - window.from.getTime();

  for (const account of graders) {
    const bias = rng.between(-0.5, 0.5);
    const coverage = rng.between(0.4, 0.95);
    const grades: {
      team: ObjectId;
      pool: ObjectId;
      grade: number;
      factors?: Record<string, number>;
      note?: string;
    }[] = [];

    for (const team of teams) {
      if (!rng.chance(coverage)) continue;
      const own = team.coachAccounts.includes(account);
      const first = clampGrade(
        team.quality + bias + rng.between(-1, 1) + (own ? 1 : 0),
      );
      const factors = rng.chance(0.35) ? factorsFor(rng, first) : undefined;
      const note = rng.chance(0.08) ? rng.pick(BLURBS) : undefined;
      const at = new Date(window.from.getTime() + rng.next() * span * 0.95);
      events.push({
        tournament: tournamentId,
        account,
        team: team.id,
        pool: team.pool,
        grade: first,
        factors,
        own,
        roster: team.roster,
        at,
      });

      let grade = first;
      if (preseason && rng.chance(0.25)) {
        grade = clampGrade(first + rng.pick([-1, 1]));
        events.push({
          tournament: tournamentId,
          account,
          team: team.id,
          pool: team.pool,
          grade,
          factors,
          own,
          roster: team.roster,
          at: new Date(
            window.cutoff.getTime() +
              rng.next() * (window.now.getTime() - window.cutoff.getTime()),
          ),
        });
      }
      grades.push({ team: team.id, pool: team.pool, grade, factors, note });
    }

    if (!grades.length) continue;
    grades.sort((a, b) => b.grade - a.grade);
    ballots.push({
      tournament: tournamentId,
      account,
      grades: grades.map((grade, order) => ({ ...grade, order })),
      createdAt: window.from,
      updatedAt: window.now,
    });
  }

  if (events.length)
    await db.collection("rankinggradeevents").insertMany(events);
  if (ballots.length) await db.collection("rankingballots").insertMany(ballots);
  return { ballots: ballots.length, events: events.length };
}
