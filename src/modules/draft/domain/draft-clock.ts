import { DailyWindow, isTimeOfDay, isTimeZone } from "./clock";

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

export const PAUSE_MODES = ["off", "fixed", "per-coach"] as const;
export type PauseMode = (typeof PAUSE_MODES)[number];

export type PauseHours = {
  mode: PauseMode;
  start: string;
  end: string;
  timezone?: string;
};

export const DEFAULT_PAUSE_HOURS: PauseHours = {
  mode: "off",
  start: "00:00",
  end: "08:00",
};

export type DraftClockRules = {
  skipPenalty: SkipPenalty;
  penaltyWearsOff: boolean;
  pauseHours: PauseHours;
};

export function draftClockRules(
  stored: Partial<DraftClockRules> | null | undefined,
): DraftClockRules {
  return {
    skipPenalty: stored?.skipPenalty ?? DEFAULT_SKIP_PENALTY,
    penaltyWearsOff: stored?.penaltyWearsOff === true,
    pauseHours: pauseHoursRule(stored?.pauseHours),
  };
}

export function mergeDraftClock(
  current: DraftClockRules,
  change: Partial<DraftClockRules> | undefined,
): DraftClockRules {
  const pauseHours = change?.pauseHours
    ? pauseHoursRule({
        ...change.pauseHours,
        timezone:
          change.pauseHours.mode === "fixed"
            ? change.pauseHours.timezone
            : undefined,
      })
    : current.pauseHours;
  return {
    skipPenalty: change?.skipPenalty ?? current.skipPenalty,
    penaltyWearsOff: change?.penaltyWearsOff ?? current.penaltyWearsOff,
    pauseHours,
  };
}

export function pauseHoursRule(
  stored: Partial<PauseHours> | null | undefined,
): PauseHours {
  const mode = PAUSE_MODES.includes(stored?.mode as PauseMode)
    ? (stored!.mode as PauseMode)
    : DEFAULT_PAUSE_HOURS.mode;
  return {
    mode,
    start: isTimeOfDay(stored?.start) ? stored.start : DEFAULT_PAUSE_HOURS.start,
    end: isTimeOfDay(stored?.end) ? stored.end : DEFAULT_PAUSE_HOURS.end,
    ...(isTimeZone(stored?.timezone) ? { timezone: stored.timezone } : {}),
  };
}

export function teamPauseWindow(
  rule: PauseHours,
  teamTimezone: string | null | undefined,
): DailyWindow | null {
  if (rule.mode === "off" || rule.start === rule.end) return null;
  const timeZone = rule.mode === "fixed" ? rule.timezone : teamTimezone;
  if (!isTimeZone(timeZone)) return null;
  return { start: rule.start, end: rule.end, timeZone };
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
