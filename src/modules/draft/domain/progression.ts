export const ORDER_PROGRESSIONS = ["snake", "linear", "thuemorse"] as const;
export type OrderProgression = (typeof ORDER_PROGRESSIONS)[number];

type SeatRule = (teamCount: number, round: number) => number[];

const seats = (teamCount: number) =>
  Array.from({ length: teamCount }, (_, seat) => seat);

const PROGRESSIONS: Record<OrderProgression, SeatRule> = {
  linear: (teamCount) => seats(teamCount),
  snake: (teamCount, round) =>
    round % 2 === 1 ? seats(teamCount).reverse() : seats(teamCount),
  thuemorse: (teamCount, round) => {
    if (teamCount <= 2) {
      return hasOddOnes(round) ? seats(teamCount).reverse() : seats(teamCount);
    }
    const lead = pairLead(teamCount, Math.floor(round / 2));
    return round % 2 === 1 ? lead.reverse() : lead;
  },
};

function hasOddOnes(value: number): boolean {
  let odd = false;
  for (let rest = value; rest > 0; rest &= rest - 1) odd = !odd;
  return odd;
}

function pairLead(teamCount: number, pair: number): number[] {
  const square = Array.from({ length: teamCount }, () => 0);
  const recent = Array.from({ length: teamCount }, () => 0);
  const quartic = Array.from({ length: teamCount }, () => 0);
  let order = seats(teamCount);
  for (let past = 0; past < pair; past++) {
    const span = 4 * teamCount * past + 2 * teamCount - 1;
    order.forEach((seat, position) => {
      const gap = (2 * (teamCount - position) - 1) ** 2;
      square[seat] += gap;
      recent[seat] += past * gap;
      quartic[seat] += 4 * gap * (3 * span * span - 18 * span + 22) + 2 * gap * gap;
    });
    order = seats(teamCount).sort(
      (a, b) =>
        square[a] - square[b] ||
        recent[b] - recent[a] ||
        quartic[a] - quartic[b] ||
        a - b,
    );
  }
  return order;
}

export function roundSeats(
  teamCount: number,
  round: number,
  progression: OrderProgression,
): number[] {
  return (PROGRESSIONS[progression] ?? PROGRESSIONS.linear)(teamCount, round);
}

export function roundOrder<T>(
  teams: readonly T[],
  round: number,
  progression: OrderProgression,
): T[] {
  return roundSeats(teams.length, round, progression).map(
    (seat) => teams[seat],
  );
}

export function draftSeats(
  teamCount: number,
  rounds: number,
  progression: OrderProgression,
): number[][] {
  return Array.from({ length: rounds }, (_, round) =>
    roundSeats(teamCount, round, progression),
  );
}
