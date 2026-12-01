import { Rng } from "./rng";

export type SpendingStyle = "stars" | "balanced" | "depth" | "careless";

export const SPENDING_STYLES: [SpendingStyle, number][] = [
  ["stars", 4],
  ["balanced", 5],
  ["depth", 4],
  ["careless", 1],
];

function weights(style: SpendingStyle, slots: number, rng: Rng): number[] {
  if (style === "stars") {
    const stars = Math.min(slots, 2 + rng.int(2));
    return Array.from({ length: slots }, (_, index) =>
      index < stars ? rng.between(3, 4.5) : rng.between(0.6, 1),
    );
  }
  if (style === "depth")
    return Array.from({ length: slots }, () => rng.between(0.85, 1.25));
  return Array.from({ length: slots }, () => rng.between(0.7, 1.4));
}

export function planTargets(
  style: SpendingStyle,
  budget: number,
  slots: number,
  costs: number[],
  rng: Rng,
): number[] {
  if (slots <= 0 || !costs.length) return [];
  const ladder = [...new Set(costs)].sort((a, b) => a - b);
  const raw = weights(style, slots, rng);
  const total = raw.reduce((sum, weight) => sum + weight, 0);
  const targets = raw.map((weight) => {
    const share = (budget * weight) / total;
    const fitting = ladder.filter((cost) => cost <= share);
    return fitting.length ? fitting[fitting.length - 1] : ladder[0];
  });

  let leftover = budget - targets.reduce((sum, cost) => sum + cost, 0);
  while (leftover < 0) {
    const highest = targets
      .map((cost, index) => ({ cost, index }))
      .filter(({ cost }) => cost > ladder[0])
      .sort((a, b) => b.cost - a.cost)[0];
    if (!highest) break;
    const lower = ladder.filter((cost) => cost < highest.cost);
    const next = lower[lower.length - 1];
    leftover += highest.cost - next;
    targets[highest.index] = next;
  }
  const order = targets
    .map((cost, index) => ({ cost, index }))
    .sort((a, b) => b.cost - a.cost)
    .map((entry) => entry.index);
  for (const index of order) {
    const higher = ladder.filter((cost) => cost > targets[index] && cost - targets[index] <= leftover);
    if (!higher.length) continue;
    const next = style === "depth" ? higher[0] : higher[higher.length - 1];
    leftover -= next - targets[index];
    targets[index] = next;
  }
  return targets.sort((a, b) => b - a);
}
