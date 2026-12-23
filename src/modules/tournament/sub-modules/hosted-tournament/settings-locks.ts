import {
  LOCKABLE_SECTIONS,
  LockableSection,
  UpdateHostedTournamentSettingsDto,
} from "./hosted-tournament.dto";
import { SettingChange } from "./settings-log";

export type LockFacts = { draftStarted: boolean; resultsIn: boolean };

export const SECTION_LOCKS: Record<
  LockableSection,
  {
    when: keyof LockFacts;
    fields: readonly (keyof UpdateHostedTournamentSettingsDto)[];
  }
> = {
  draft: {
    when: "draftStarted",
    fields: [
      "draftCount",
      "pointTotal",
      "enforceBudget",
      "tierRequirements",
      "enforceTierLimits",
      "tradePointLimit",
      "tradeSettings",
    ],
  },
  standings: {
    when: "resultsIn",
    fields: ["standingsRules", "diffMode", "forfeit"],
  },
};

export function sectionOf(field: string): LockableSection | null {
  return (
    LOCKABLE_SECTIONS.find((section) =>
      (SECTION_LOCKS[section].fields as readonly string[]).includes(field),
    ) ?? null
  );
}

export function changedSections(changes: SettingChange[]): LockableSection[] {
  const sections = new Set<LockableSection>();
  for (const change of changes) {
    const section = sectionOf(change.field);
    if (section) sections.add(section);
  }
  return LOCKABLE_SECTIONS.filter((section) => sections.has(section));
}

export function blockedSections(
  changes: SettingChange[],
  facts: LockFacts,
  unlocked: readonly LockableSection[],
): LockableSection[] {
  return changedSections(changes).filter(
    (section) =>
      facts[SECTION_LOCKS[section].when] && !unlocked.includes(section),
  );
}
