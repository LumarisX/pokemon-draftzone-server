import { HealthReport, NamedCount, UsageReport } from "./report";

const LISTED = 5;
const ENOUGH_OPENS = 100;

function changeText({ count, previous }: NamedCount): string {
  if (!previous) return "";
  const change = Math.round(((count - previous) / previous) * 100);
  return change ? ` (${change > 0 ? "+" : ""}${change}%)` : "";
}

function lines(rows: string[], empty: string): string {
  return (rows.length ? rows.join("\n") : empty).slice(0, 1000);
}

export function weeklySummary(
  usage: UsageReport,
  health: HealthReport,
): { name: string; value: string }[] {
  const since = new Date(health.generatedAt);
  since.setUTCDate(since.getUTCDate() - health.days);
  const fresh = health.problems.filter(
    ({ firstSeen, fixed }) => !fixed && new Date(firstSeen) >= since,
  );
  const moved = usage.pages
    .filter(
      ({ count, previous }) =>
        previous > 0 && Math.max(count, previous) >= ENOUGH_OPENS,
    )
    .sort(
      (a, b) =>
        Math.abs(b.count - b.previous) / b.previous -
        Math.abs(a.count - a.previous) / a.previous,
    );

  return [
    {
      name: "Site Loads",
      value: `${usage.loads.count.toLocaleString("en-US")}${changeText(usage.loads)}`,
    },
    {
      name: "Busiest Pages",
      value: lines(
        usage.pages
          .filter(({ count }) => count > 0)
          .slice(0, LISTED)
          .map(
            (page) =>
              `\`${page.name}\` ${page.count.toLocaleString("en-US")}${changeText(page)}`,
          ),
        "No page opens yet.",
      ),
    },
    {
      name: "Biggest Changes",
      value: lines(
        moved
          .slice(0, LISTED)
          .map((page) => `\`${page.name}\`${changeText(page) || " (no change)"}`),
        "Nothing to compare yet.",
      ),
    },
    {
      name: "New Problems",
      value: lines(
        fresh
          .slice(0, LISTED)
          .map(
            ({ type, message, count }) =>
              `${type}: ${message.slice(0, 120)} (${count})`,
          )
          .concat(
            fresh.length > LISTED ? [`${fresh.length - LISTED} more`] : [],
          ),
        "None.",
      ),
    },
    {
      name: "Slowest Requests",
      value: lines(
        health.endpoints
          .slice(0, LISTED)
          .map(
            ({ name, typicalMs, slowMs }) =>
              `\`${name}\` ${typicalMs} ms, slow end ${slowMs} ms`,
          ),
        "No requests yet.",
      ),
    },
  ];
}
