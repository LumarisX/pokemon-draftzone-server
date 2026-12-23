export type PoolSettingChange = {
  field: string;
  label: string;
  before?: unknown;
  after?: unknown;
};

type PoolSettings = {
  name: string;
  channelId?: string | null;
  orderProgression: string;
  sequentialTurns: boolean;
  picksVisibleTo: string;
  allowDuplicates: boolean;
  allowRemovals: boolean;
  noTimer?: boolean;
  timerLength?: number | null;
  draftStart?: Date | string | null;
  draftEnd?: Date | string | null;
  orderRevealAt?: Date | string | null;
};

export type PoolSettingsPatch = {
  [K in keyof PoolSettings]?: PoolSettings[K] | null;
};

type Field = {
  key: keyof PoolSettings;
  label: string;
  show?: (value: unknown) => unknown;
  opaque?: true;
};

const WORDS: Record<string, string> = {
  snake: "Snake",
  linear: "Linear",
  thuemorse: "Thue–Morse",
  everyone: "Everyone",
  ownTeam: "Own team only",
};

const word = (value: unknown) =>
  typeof value === "string" ? (WORDS[value] ?? value) : value;

const minutes = (value: unknown) =>
  typeof value === "number" ? `${Math.round(value / 60)} min` : null;

const instant = (value: unknown) =>
  value ? new Date(value as string | Date).toISOString() : null;

const FIELDS: Field[] = [
  { key: "name", label: "Pool name" },
  { key: "channelId", label: "Discord channel", opaque: true },
  { key: "orderProgression", label: "Pick order", show: word },
  { key: "sequentialTurns", label: "Draft in turns" },
  { key: "picksVisibleTo", label: "Who sees picks", show: word },
  { key: "allowDuplicates", label: "Duplicate picks" },
  { key: "allowRemovals", label: "Pick removals" },
  { key: "noTimer", label: "Pick timer", show: (value) => !value },
  { key: "timerLength", label: "Pick timer length", show: minutes },
  { key: "draftStart", label: "Draft start", show: instant },
  { key: "draftEnd", label: "Draft end", show: instant },
  { key: "orderRevealAt", label: "Order reveal", show: instant },
];

export function snapshotPool(pool: PoolSettings): PoolSettings {
  return {
    name: pool.name,
    channelId: pool.channelId ?? null,
    orderProgression: pool.orderProgression,
    sequentialTurns: pool.sequentialTurns,
    picksVisibleTo: pool.picksVisibleTo,
    allowDuplicates: pool.allowDuplicates,
    allowRemovals: pool.allowRemovals,
    noTimer: pool.noTimer ?? false,
    timerLength: pool.timerLength ?? null,
    draftStart: instant(pool.draftStart),
    draftEnd: instant(pool.draftEnd),
    orderRevealAt: instant(pool.orderRevealAt),
  };
}

export function poolChanges(
  before: PoolSettings,
  patch: PoolSettingsPatch,
): PoolSettingChange[] {
  return FIELDS.flatMap((field) => {
    if (patch[field.key] === undefined) return [];
    const show = field.show ?? ((value: unknown) => value);
    const from = show(before[field.key] ?? null) ?? null;
    const to = show(patch[field.key] ?? null) ?? null;
    if (JSON.stringify(from) === JSON.stringify(to)) return [];
    return [
      field.opaque
        ? { field: field.key, label: field.label }
        : { field: field.key, label: field.label, before: from, after: to },
    ];
  });
}

export function describePoolChanges(
  where: string,
  changes: PoolSettingChange[],
): string {
  const labels = changes.map(
    (change) => change.label.charAt(0).toLowerCase() + change.label.slice(1),
  );
  const listed =
    labels.length <= 3
      ? labels.join(", ")
      : `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more`;
  return `Changed ${listed} ${where}`;
}
