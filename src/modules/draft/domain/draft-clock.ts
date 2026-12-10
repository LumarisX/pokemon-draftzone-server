export const MIN_TURN_SECONDS = 60;

export const SKIP_PENALTIES = ["none", "three-quarters", "half"] as const;
export type SkipPenalty = (typeof SKIP_PENALTIES)[number];

export const DEFAULT_SKIP_PENALTY: SkipPenalty = "half";

const PENALTY_FACTOR: Record<SkipPenalty, number> = {
  none: 1,
  "three-quarters": 0.75,
  half: 0.5,
};

export type SkipCause = "clock" | "organizer";

export type DraftClockRules = {
  skipPenalty: SkipPenalty;
  penaltyWearsOff: boolean;
};

export function draftClockRules(
  stored: Partial<DraftClockRules> | null | undefined,
): DraftClockRules {
  return {
    skipPenalty: stored?.skipPenalty ?? DEFAULT_SKIP_PENALTY,
    penaltyWearsOff: stored?.penaltyWearsOff === true,
  };
}

export function turnLengthSeconds(
  timerLength: number | undefined,
  skipCount: number,
  penalty: SkipPenalty,
): number {
  const base = Math.max(MIN_TURN_SECONDS, timerLength ?? MIN_TURN_SECONDS);
  const shortened = base * Math.pow(PENALTY_FACTOR[penalty], skipCount);
  return Math.max(MIN_TURN_SECONDS, Math.round(shortened));
}

export function describeTurnLength(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const unit = (count: number, word: string) =>
    `${count} ${word}${count === 1 ? "" : "s"}`;
  if (!hours) return unit(minutes, "minute");
  if (!minutes) return unit(hours, "hour");
  return `${unit(hours, "hour")} ${unit(minutes, "minute")}`;
}
