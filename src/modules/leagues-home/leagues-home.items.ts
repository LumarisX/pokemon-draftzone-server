import { SeasonPhase } from "@modules/league/my-league-entry";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import { SetupStep, SetupStepId } from "./leagues-home.setup";

export type ItemTier = "now" | "soon" | "waiting";

export type HomeItemKind =
  | "pick"
  | "reportScore"
  | "approveScore"
  | "answerTrade"
  | "approveSignUps"
  | "reviewScores"
  | "approveTrades"
  | "match"
  | "grade"
  | "picksUntil"
  | "setup"
  | "signUpsClose"
  | "draftStart"
  | "draftLive"
  | "roundDeadline"
  | "noMatch";

export type ItemOpponent = {
  name: string;
  coach: string | null;
  logo: string | null;
  teamSlug: string | null;
};

export type ItemMatchup = {
  slug: string | null;
  id: string | null;
  round: string;
  opponent: ItemOpponent | null;
};

export type HomeItem = {
  kind: HomeItemKind;
  tier: ItemTier;
  when: string | null;
  exactTime?: boolean;
  count?: number;
  total?: number;
  matchup?: ItemMatchup;
  step?: SetupStepId;
  round?: string;
  team?: string;
};

export type CoachMatch = ItemMatchup & {
  when: string | null;
  exactTime: boolean;
};

export type AwaitingScore = ItemMatchup & {
  when: string | null;
  reported: boolean;
};

export type CoachInput = {
  phase: SeasonPhase;
  onClock: boolean;
  pickDeadline: string | null;
  picksUntil: number | null;
  next: CoachMatch | null;
  awaiting: AwaitingScore[];
  toApprove: CoachMatch[];
  tradeOffers: number;
  coachReporting: boolean;
  grading: { graded: number; total: number } | null;
};

export type OrganizerInput = {
  pendingSignUps: number;
  heldReports: number;
  pendingTrades: number;
  steps: SetupStep[];
};

export type WaitingInput = {
  phase: SeasonPhase;
  tournamentPhase: TournamentPhase | null;
  signUpDeadline: string | null;
  signUpsOpen: boolean;
  draftStart: string | null;
  nextRoundDeadline: { round: string; when: string } | null;
};

const HOUR_MS = 60 * 60 * 1000;
const MATCH_SOON_MS = 72 * HOUR_MS;

const TIER_RANK: Record<ItemTier, number> = { now: 0, soon: 1, waiting: 2 };

function time(value: string | null | undefined): number {
  return value ? new Date(value).getTime() : Number.POSITIVE_INFINITY;
}

function soonOrWaiting(when: string | null, now: number): ItemTier {
  return when && time(when) - now < MATCH_SOON_MS ? "soon" : "waiting";
}

function matchupOf(match: ItemMatchup): ItemMatchup {
  return {
    slug: match.slug,
    id: match.id,
    round: match.round,
    opponent: match.opponent,
  };
}

export function coachItems(input: CoachInput, now = Date.now()): HomeItem[] {
  const items: HomeItem[] = [];

  if (input.onClock)
    items.push({ kind: "pick", tier: "now", when: input.pickDeadline });
  else if (input.phase === "drafting" && input.picksUntil !== null)
    items.push({
      kind: "picksUntil",
      tier: "soon",
      when: null,
      count: input.picksUntil,
    });

  const awaitingSlugs = new Set(
    [...input.awaiting, ...input.toApprove].map((entry) => entry.slug),
  );
  for (const entry of input.awaiting) {
    if (!entry.reported && input.coachReporting)
      items.push({
        kind: "reportScore",
        tier: "now",
        when: entry.when,
        matchup: matchupOf(entry),
      });
  }

  for (const entry of input.toApprove)
    items.push({
      kind: "approveScore",
      tier: "now",
      when: entry.when,
      exactTime: true,
      matchup: matchupOf(entry),
    });

  if (input.tradeOffers)
    items.push({
      kind: "answerTrade",
      tier: "now",
      when: null,
      count: input.tradeOffers,
    });

  if (input.next && !awaitingSlugs.has(input.next.slug))
    items.push({
      kind: "match",
      tier: soonOrWaiting(input.next.when, now),
      when: input.next.when,
      exactTime: input.next.exactTime,
      matchup: matchupOf(input.next),
    });

  if (input.grading && input.grading.graded < input.grading.total)
    items.push({
      kind: "grade",
      tier: "soon",
      when: null,
      count: input.grading.graded,
      total: input.grading.total,
    });

  return items;
}

export function organizerItems(input: OrganizerInput): HomeItem[] {
  const items: HomeItem[] = [];
  if (input.pendingSignUps)
    items.push({
      kind: "approveSignUps",
      tier: "now",
      when: null,
      count: input.pendingSignUps,
    });
  if (input.heldReports)
    items.push({
      kind: "reviewScores",
      tier: "now",
      when: null,
      count: input.heldReports,
    });
  if (input.pendingTrades)
    items.push({
      kind: "approveTrades",
      tier: "now",
      when: null,
      count: input.pendingTrades,
    });
  for (const step of input.steps)
    items.push({
      kind: "setup",
      tier: "soon",
      when: null,
      step: step.id,
      ...(step.count ? { count: step.count } : {}),
    });
  return items;
}

export function waitingItem(input: WaitingInput, now = Date.now()): HomeItem {
  const upcoming =
    input.phase === "upcoming" ||
    input.tournamentPhase === "setup" ||
    input.tournamentPhase === "signups" ||
    input.tournamentPhase === "roster-locked";
  if (upcoming) {
    if (input.signUpsOpen && input.signUpDeadline)
      return { kind: "signUpsClose", tier: "waiting", when: input.signUpDeadline };
    return {
      kind: "draftStart",
      tier: "waiting",
      when: time(input.draftStart) > now ? input.draftStart : null,
    };
  }
  if (input.phase === "drafting" || input.tournamentPhase === "drafting")
    return { kind: "draftLive", tier: "soon", when: null };
  if (input.nextRoundDeadline)
    return {
      kind: "roundDeadline",
      tier: "waiting",
      when: input.nextRoundDeadline.when,
      round: input.nextRoundDeadline.round,
    };
  return { kind: "noMatch", tier: "waiting", when: null };
}

export function sortItems(items: HomeItem[]): HomeItem[] {
  return [...items].sort(
    (a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || time(a.when) - time(b.when),
  );
}

export function rowUrgency(items: HomeItem[]): [number, number] {
  const [top] = sortItems(items);
  return top ? [TIER_RANK[top.tier], time(top.when)] : [3, Number.POSITIVE_INFINITY];
}

export function byUrgency<T extends { items: HomeItem[] }>(
  a: T,
  b: T,
): number {
  const [tierA, whenA] = rowUrgency(a.items);
  const [tierB, whenB] = rowUrgency(b.items);
  return tierA - tierB || whenA - whenB;
}
