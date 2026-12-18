export const MAX_MAINTENANCE_MS = 12 * 60 * 60 * 1000;

export type MaintenanceWindow = {
  id: string;
  start: Date;
  end: Date;
};

export type SiteStatusResult =
  | { ok: true; window: MaintenanceWindow | null }
  | { ok: false; reason: string };

function dateOf(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseSiteStatus(body: unknown, now: Date): SiteStatusResult {
  if (!body || typeof body !== "object")
    return { ok: false, reason: "not a JSON object" };
  const maintenance = (body as { maintenance?: unknown }).maintenance;
  if (maintenance === null || maintenance === undefined)
    return { ok: true, window: null };
  if (typeof maintenance !== "object")
    return { ok: false, reason: "maintenance is not an object" };

  const { id, start, end } = maintenance as Record<string, unknown>;
  const startDate = dateOf(start);
  const endDate = dateOf(end);
  if (typeof id !== "string" || !id)
    return { ok: false, reason: "maintenance.id is missing" };
  if (!startDate || !endDate)
    return { ok: false, reason: "maintenance.start or end is not a date" };
  if (endDate.getTime() <= startDate.getTime())
    return { ok: false, reason: "maintenance ends before it starts" };
  if (endDate.getTime() - startDate.getTime() > MAX_MAINTENANCE_MS)
    return { ok: false, reason: "maintenance is longer than 12 hours" };
  if (endDate.getTime() <= now.getTime()) return { ok: true, window: null };
  return { ok: true, window: { id, start: startDate, end: endDate } };
}

export function sameWindow(
  a: MaintenanceWindow | null,
  b: MaintenanceWindow | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.id === b.id &&
    a.start.getTime() === b.start.getTime() &&
    a.end.getTime() === b.end.getTime()
  );
}
