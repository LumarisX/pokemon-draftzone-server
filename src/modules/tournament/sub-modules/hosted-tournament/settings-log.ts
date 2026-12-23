import { TournamentLogType } from "@modules/tournament-log/tournament-log.schema";
import { mergeDraftClock } from "@modules/draft/domain/draft-clock";
import {
  HostedTournament,
  TournamentMatchSettings,
} from "./hosted-tournament.domain";
import {
  LockableSection,
  UpdateHostedTournamentSettingsDto,
} from "./hosted-tournament.dto";
import { platformNames } from "./platforms";
import { DISCORD_CHANNEL_KEYS, SEASON_CHANNEL_KEYS } from "./discord-channels";

export const SECTION_LABELS: Record<LockableSection, string> = {
  draft: "Draft Rules",
  standings: "Standings",
};

export type SettingChange = {
  field: string;
  label: string;
  before?: unknown;
  after?: unknown;
};

type Watched = {
  field: keyof UpdateHostedTournamentSettingsDto;
  label: string;
  before: (tournament: HostedTournament, tierName: TierName) => unknown;
  after?: (
    dto: UpdateHostedTournamentSettingsDto,
    tierName: TierName,
    tournament: HostedTournament,
  ) => unknown;
  opaque?: true;
};

type TierName = (tierId: string) => string;

export function provided<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value != null),
  ) as Partial<T>;
}

export function mergeMatchSettings(
  current: TournamentMatchSettings | undefined,
  patch: Partial<TournamentMatchSettings>,
): TournamentMatchSettings {
  return {
    ...new TournamentMatchSettings({ ...current, ...provided(patch) }),
  };
}

const day = (value: Date | undefined | null) =>
  value ? new Date(value).toISOString() : null;

const prizes = (list: { place: number; percent: number }[] | undefined) =>
  (list ?? []).map((share) => `Place ${share.place}: ${share.percent}%`);

const questions = (
  list: { options?: string[]; archived?: boolean }[] | undefined,
) =>
  (list ?? []).map((question) => ({
    ...question,
    options: question.options ?? [],
    archived: question.archived ?? false,
  }));

const ads = (
  value:
    | {
        skillLevelRange?: { from: string; to: string };
        prizeValue?: string;
      }
    | undefined,
) =>
  value
    ? {
        skillLevelRange: value.skillLevelRange ?? null,
        prizeValue: value.prizeValue ?? null,
      }
    : null;

const requirements = (
  list: { tierId: string; required: number; max?: number | null }[] | undefined,
  tierName: TierName,
) =>
  (list ?? [])
    .map((entry) => ({
      tier: tierName(entry.tierId),
      required: entry.required,
      max: entry.max ?? null,
    }))
    .sort((a, b) => a.tier.localeCompare(b.tier));

const WATCHED: Watched[] = [
  { field: "name", label: "Tournament name", before: (t) => t.name },
  {
    field: "description",
    label: "Description",
    before: (t) => t.description ?? "",
    opaque: true,
  },
  { field: "logo", label: "Logo", before: (t) => t.logo ?? null, opaque: true },
  {
    field: "discord",
    label: "Discord invite",
    before: (t) => t.discord ?? "",
    opaque: true,
  },
  {
    field: "platforms",
    label: "Played on",
    before: (t) => platformNames(t.platforms),
    after: (dto) => platformNames(dto.platforms),
  },
  {
    field: "discordSettings",
    label: "Discord notifications",
    before: (t) => ({
      coachRoleId: t.discordSettings?.coachRoleId ?? null,
      ...Object.fromEntries(
        DISCORD_CHANNEL_KEYS.map((key) => [
          key,
          t.discordSettings?.[key] ?? null,
        ]),
      ),
      autoGrantCoachRole: t.discordSettings?.autoGrantCoachRole ?? null,
    }),
    after: (dto, _tierName, t) => ({
      coachRoleId: dto.discordSettings!.coachRoleId ?? null,
      ...Object.fromEntries(
        SEASON_CHANNEL_KEYS.map((key) => [
          key,
          (dto.discordSettings![key] === undefined
            ? t.discordSettings?.[key]
            : dto.discordSettings![key]) ?? null,
        ]),
      ),
      signUpChannelId: dto.discordSettings!.signUpChannelId ?? null,
      autoGrantCoachRole:
        dto.discordSettings!.autoGrantCoachRole ??
        t.discordSettings?.autoGrantCoachRole ??
        null,
    }),
    opaque: true,
  },
  {
    field: "signUpQuestions",
    label: "Sign-up questions",
    before: (t) => questions(t.signUpQuestions),
    after: (dto) => questions(dto.signUpQuestions),
    opaque: true,
  },
  {
    field: "adSettings",
    label: "Find a League listing",
    before: (t) => ads(t.adSettings),
    after: (dto) => ads(dto.adSettings),
    opaque: true,
  },
  {
    field: "prizeSplit",
    label: "Prize split",
    before: (t) => prizes(t.prizeSplit),
    after: (dto) => prizes(dto.prizeSplit),
  },
  {
    field: "draftCount",
    label: "Roster size",
    before: (t) => ({ min: t.draftCount.min, max: t.draftCount.max }),
    after: (dto) => ({ min: dto.draftCount!.min, max: dto.draftCount!.max }),
  },
  { field: "pointTotal", label: "Point total", before: (t) => t.pointTotal ?? null },
  {
    field: "enforceBudget",
    label: "Budget enforcement",
    before: (t) => t.enforceBudget,
  },
  {
    field: "enforceTierLimits",
    label: "Tier requirement enforcement",
    before: (t) => t.enforceTierLimits,
  },
  {
    field: "tierRequirements",
    label: "Tier requirements",
    before: (t, tierName) => requirements(t.tierRequirements, tierName),
    after: (dto, tierName) => requirements(dto.tierRequirements, tierName),
  },
  {
    field: "tradePointLimit",
    label: "Trade point limit",
    before: (t) => t.tradePointLimit ?? null,
  },
  {
    field: "standingsRules",
    label: "Standings rules",
    before: (t) => t.effectiveStandingsRules(),
    after: (dto) => dto.standingsRules,
  },
  { field: "forfeit", label: "Forfeit scores", before: (t) => ({ ...t.forfeit }) },
  { field: "diffMode", label: "Differential", before: (t) => t.diffMode },
  { field: "maxTeams", label: "Team cap", before: (t) => t.maxTeams ?? null },
  {
    field: "signUpDeadline",
    label: "Sign-up deadline",
    before: (t) => day(t.signUpDeadline),
    after: (dto) => day(dto.signUpDeadline),
  },
  {
    field: "draftStart",
    label: "Draft start",
    before: (t) => day(t.draftStart),
    after: (dto) => day(dto.draftStart),
  },
  {
    field: "draftEnd",
    label: "Draft end",
    before: (t) => day(t.draftEnd),
    after: (dto) => day(dto.draftEnd),
  },
  {
    field: "seasonStart",
    label: "Season start",
    before: (t) => day(t.seasonStart),
    after: (dto) => day(dto.seasonStart),
  },
  {
    field: "seasonEnd",
    label: "Season end",
    before: (t) => day(t.seasonEnd),
    after: (dto) => day(dto.seasonEnd),
  },
  { field: "signUpAccess", label: "Sign-up access", before: (t) => t.signUpAccess },
  { field: "visibility", label: "Visibility", before: (t) => t.visibility },
  {
    field: "advertised",
    label: "Advertise on Find a League",
    before: (t) => t.advertised,
  },
  {
    field: "requireDiscord",
    label: "Require Discord",
    before: (t) => t.requireDiscord,
  },
  {
    field: "matchSettings",
    label: "Match settings",
    before: (t) => mergeMatchSettings(t.matchSettings, {}),
    after: (dto, _tierName, t) =>
      mergeMatchSettings(t.matchSettings, dto.matchSettings ?? {}),
  },
  {
    field: "tradeSettings",
    label: "Trade settings",
    before: (t) => ({ ...t.tradeSettings }),
    after: (dto, _tierName, t) => ({
      ...t.tradeSettings,
      ...provided(dto.tradeSettings ?? {}),
    }),
  },
  {
    field: "autoStart",
    label: "Automatic starts",
    before: (t) => t.autoStart,
    after: (dto, _tierName, t) => ({ ...t.autoStart, ...dto.autoStart }),
  },
  {
    field: "draftClock",
    label: "Draft clock",
    before: (t) => ({ ...t.draftClock }),
    after: (dto, _tierName, t) => mergeDraftClock(t.draftClock, dto.draftClock),
  },
];

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key, entry]) => key !== "_id" && entry !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  return value;
}

function same(a: unknown, b: unknown): boolean {
  const plain = (value: unknown) =>
    JSON.stringify(canonical(JSON.parse(JSON.stringify(value ?? null))));
  return plain(a) === plain(b);
}

export function settingsChanges(
  tournament: HostedTournament,
  dto: UpdateHostedTournamentSettingsDto,
  tierName: TierName,
): SettingChange[] {
  const changes: SettingChange[] = [];
  for (const watched of WATCHED) {
    if (dto[watched.field] === undefined) continue;
    const before = watched.before(tournament, tierName);
    const after = watched.after
      ? watched.after(dto, tierName, tournament)
      : (dto[watched.field] ?? null);
    if (same(before, after)) continue;
    changes.push(
      watched.opaque
        ? { field: watched.field, label: watched.label }
        : { field: watched.field, label: watched.label, before, after },
    );
  }
  return changes;
}

export function describeChanges(changes: SettingChange[]): string {
  if (changes.length === 1 && changes[0].field === "rules")
    return "Edited the rules";
  const labels = changes.map(
    (change) => change.label.charAt(0).toLowerCase() + change.label.slice(1),
  );
  if (labels.length <= 3) return `Changed ${labels.join(", ")}`;
  return `Changed ${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more`;
}

export const SIGN_UP_DECISIONS: Record<
  "pending" | "waitlisted" | "denied",
  (name: string) => { type: TournamentLogType; summary: string }
> = {
  waitlisted: (name) => ({
    type: "signup.waitlisted",
    summary: `Waitlisted ${name}'s sign-up`,
  }),
  denied: (name) => ({
    type: "signup.denied",
    summary: `Denied ${name}'s sign-up`,
  }),
  pending: (name) => ({
    type: "signup.reopened",
    summary: `Moved ${name}'s sign-up back to pending`,
  }),
};

export function describeAssignment(change: {
  label: string;
  before: string;
  after: string;
}): string {
  const dropped = (value: string) => value.endsWith("· Dropped");
  if (dropped(change.after) && !dropped(change.before))
    return `Dropped ${change.label}`;
  if (dropped(change.before) && !dropped(change.after))
    return `Reinstated ${change.label} in ${change.after}`;
  return `Moved ${change.label} from ${change.before} to ${change.after}`;
}
