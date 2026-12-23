import { DailyWindow, isTimeOfDay, isTimeZone } from "./clock";

export const MIN_TURN_SECONDS = 60;
export const DEFAULT_TURN_SECONDS = 60 * 60;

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

export const CLOCK_MODES = ["turn", "bank", "none"] as const;
export type ClockMode = (typeof CLOCK_MODES)[number];

export const TIMEOUT_ACTIONS = ["skip", "wait"] as const;
export type TimeoutAction = (typeof TIMEOUT_ACTIONS)[number];

export const MAX_BANK_SECONDS = 30 * 24 * 60 * 60;

export type BankRules = {
  start: number;
  perPick: number;
  max?: number;
  turnLimit?: number;
};

export type BankRulesChange = {
  start?: number;
  perPick?: number;
  max?: number | null;
  turnLimit?: number | null;
};

export const DEFAULT_BANK: BankRules = { start: 60 * 60, perPick: 0 };

export type DraftClockRules = {
  mode: ClockMode;
  onTimeout: TimeoutAction;
  skipPenalty: SkipPenalty;
  penaltyWearsOff: boolean;
  pauseHours: PauseHours;
  bank: BankRules;
};

export type DraftClockChange = Partial<
  Omit<DraftClockRules, "bank" | "pauseHours">
> & {
  pauseHours?: Partial<PauseHours>;
  bank?: BankRulesChange;
};

export function draftClockRules(
  stored: Partial<DraftClockRules> | null | undefined,
): DraftClockRules {
  return {
    mode: CLOCK_MODES.includes(stored?.mode as ClockMode)
      ? (stored!.mode as ClockMode)
      : "turn",
    onTimeout: stored?.onTimeout === "wait" ? "wait" : "skip",
    skipPenalty: stored?.skipPenalty ?? DEFAULT_SKIP_PENALTY,
    penaltyWearsOff: stored?.penaltyWearsOff === true,
    pauseHours: pauseHoursRule(stored?.pauseHours),
    bank: bankRule(stored?.bank),
  };
}

export function clockIsOff(
  rules: Pick<DraftClockRules, "mode">,
  pool: { noTimer?: boolean },
): boolean {
  return rules.mode === "none" || !!pool.noTimer;
}

export function isTurnHeld(draft: {
  skipTime?: Date;
  timeUpFor?: Date;
}): boolean {
  if (!draft.skipTime || !draft.timeUpFor) return false;
  return (
    new Date(draft.skipTime).getTime() === new Date(draft.timeUpFor).getTime()
  );
}

function wholeSeconds(value: unknown, min: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const seconds = Math.round(value);
  return seconds >= min && seconds <= MAX_BANK_SECONDS ? seconds : undefined;
}

export function bankRule(
  stored: Partial<BankRules> | null | undefined,
): BankRules {
  const start = wholeSeconds(stored?.start, MIN_TURN_SECONDS) ?? DEFAULT_BANK.start;
  const perPick = wholeSeconds(stored?.perPick, 0) ?? DEFAULT_BANK.perPick;
  const max = wholeSeconds(stored?.max, start);
  const turnLimit = wholeSeconds(stored?.turnLimit, MIN_TURN_SECONDS);
  return {
    start,
    perPick,
    ...(max !== undefined ? { max } : {}),
    ...(turnLimit !== undefined ? { turnLimit } : {}),
  };
}

export function mergeBank(
  current: BankRules,
  change: BankRulesChange | undefined,
): BankRules {
  if (!change) return current;
  const pick = <K extends "max" | "turnLimit">(key: K) =>
    change[key] === null ? undefined : (change[key] ?? current[key]);
  return bankRule({
    start: change.start ?? current.start,
    perPick: change.perPick ?? current.perPick,
    max: pick("max"),
    turnLimit: pick("turnLimit"),
  });
}

export function bankChangeProblem(
  current: BankRules,
  change: BankRulesChange | undefined,
): string | null {
  if (!change) return null;
  const start = change.start ?? current.start;
  const max = change.max === null ? undefined : (change.max ?? current.max);
  if (max !== undefined && max < start)
    return "The largest bank can't be smaller than the starting bank.";
  return null;
}

export function mergeDraftClock(
  current: DraftClockRules,
  change: DraftClockChange | undefined,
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
    mode: change?.mode ?? current.mode,
    onTimeout: change?.onTimeout ?? current.onTimeout,
    skipPenalty: change?.skipPenalty ?? current.skipPenalty,
    penaltyWearsOff: change?.penaltyWearsOff ?? current.penaltyWearsOff,
    pauseHours,
    bank: mergeBank(current.bank, change?.bank),
  };
}

export function bankTurnSeconds(bankSeconds: number, rules: BankRules): number {
  const limited =
    rules.turnLimit !== undefined
      ? Math.min(bankSeconds, rules.turnLimit)
      : bankSeconds;
  return Math.max(MIN_TURN_SECONDS, Math.round(limited));
}

export function teamBankSeconds(
  rules: DraftClockRules,
  team: { bankSeconds?: number | null },
): number {
  return team.bankSeconds ?? rules.bank.start;
}

export function teamTurnSeconds(
  rules: DraftClockRules,
  timerLength: number | undefined,
  team: { skipCount?: number; bankSeconds?: number | null },
): number {
  return rules.mode === "bank"
    ? bankTurnSeconds(teamBankSeconds(rules, team), rules.bank)
    : turnLengthSeconds(timerLength, team.skipCount || 0, rules.skipPenalty);
}

export function settleBank(
  bankSeconds: number,
  usedSeconds: number,
  rules: BankRules,
  topUp: boolean,
): number {
  const left = Math.max(0, Math.round(bankSeconds - Math.max(0, usedSeconds)));
  if (!topUp) return left;
  const topped = left + rules.perPick;
  return rules.max !== undefined
    ? Math.max(left, Math.min(topped, rules.max))
    : topped;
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
  const base = Math.max(MIN_TURN_SECONDS, timerLength ?? DEFAULT_TURN_SECONDS);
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
