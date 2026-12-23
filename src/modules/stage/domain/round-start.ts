import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { AdvancementMatchup, bracketExits } from "./advancement";

export type LiveRoundSet = { at: Date; back: boolean };

export type RoundStartMatch = AdvancementMatchup & {
  round: string | null;
  hidden: boolean;
  pending: boolean;
};

export type RoundStartTournament = {
  phase: TournamentPhase;
  seasonStart?: Date | null;
  rounds: readonly { _id: unknown; name: string; matchDeadline?: Date | null }[];
  currentRoundIndex: number;
  autoStart: { rounds: boolean; roundsEarly: boolean };
  liveRoundSet?: LiveRoundSet | null;
};

export type RoundStart = {
  index: number;
  name: string;
  at: Date | null;
  wait: string | null;
  due: boolean;
};

type Trigger = { at: Date | null; wait: string | null };

function startTrigger(
  tournament: RoundStartTournament,
  next: string,
  liveDone: boolean,
  now: Date,
): Trigger {
  const live = tournament.rounds[tournament.currentRoundIndex];
  const set = tournament.liveRoundSet;
  const early = tournament.autoStart.roundsEarly && !!live && !set?.back;
  if (early && liveDone) return { at: now, wait: null };

  const at = (live ? live.matchDeadline : tournament.seasonStart) ?? null;
  if (at && set && at.getTime() <= set.at.getTime())
    return {
      at: null,
      wait: `The live round was set by hand, so start ${next} yourself.`,
    };
  if (at) return { at, wait: null };
  if (early)
    return {
      at: null,
      wait: `${next} starts once every ${live.name} result is approved.`,
    };
  return {
    at: null,
    wait: live
      ? `${live.name} has no match deadline, so start ${next} yourself.`
      : `The season has no start date, so start ${next} yourself.`,
  };
}

export function nextRoundStart(
  tournament: RoundStartTournament,
  matches: readonly RoundStartMatch[],
  now = new Date(),
): RoundStart | null {
  const index = tournament.currentRoundIndex + 1;
  const round = tournament.rounds[index];
  if (!round || tournament.phase === "completed") return null;

  const exits = bracketExits([...matches]);
  const playableIn = (target: { _id: unknown } | undefined) =>
    matches.filter(
      (match) => !match.hidden && !!target && match.round === String(target._id),
    );
  const done = (match: RoundStartMatch) =>
    !match.pending && !!exits.get(match.id)?.settled;

  const live = playableIn(tournament.rounds[tournament.currentRoundIndex]);
  const upcoming = playableIn(round);
  const trigger = startTrigger(
    tournament,
    round.name,
    live.length > 0 && live.every(done),
    now,
  );
  const reached = !!trigger.at && trigger.at.getTime() <= now.getTime();

  let wait = trigger.wait;
  if (!wait && !upcoming.length)
    wait = `${round.name} has no matches coaches can see yet.`;
  else if (!wait && reached && tournament.phase !== "matches")
    wait = `${round.name} starts once every draft is done.`;
  else if (
    !wait &&
    reached &&
    upcoming.some(
      (match) =>
        !exits.get(match.id)?.settled && !(match.side1.team && match.side2.team),
    )
  )
    wait = `${round.name} is waiting for all of its teams.`;

  return { index, name: round.name, at: trigger.at, wait, due: reached && !wait };
}

export function mayStartRound(
  tournament: RoundStartTournament,
  now = new Date(),
): boolean {
  const { currentRoundIndex: index, rounds, autoStart } = tournament;
  if (!autoStart.rounds || tournament.phase !== "matches" || !rounds[index + 1])
    return false;
  if (autoStart.roundsEarly && index >= 0) return true;
  const at = index < 0 ? tournament.seasonStart : rounds[index].matchDeadline;
  return !!at && at.getTime() <= now.getTime();
}
