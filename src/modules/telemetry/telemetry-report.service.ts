import { PDZError } from "@core/pdz-error";
import { ErrorCodes, ErrorDefinition } from "@core/pdz-error-codes";
import { SERVER_VERSION } from "@core/version";
import { Injectable } from "@nestjs/common";
import {
  HEALTH_KINDS,
  HealthReport,
  healthReport,
  periodOf,
  ProblemView,
  USAGE_KINDS,
  UsageReport,
  usageReport,
} from "./domain/report";
import { TelemetryAlertsService } from "./telemetry-alerts.service";
import { StoredProblem, TelemetryRepository } from "./telemetry.repository";
import { TelemetryService } from "./telemetry.service";

const PROBLEMS_SHOWN = 200;
const WEEK = 7;

const ERROR_MESSAGES: ReadonlyMap<string, string> = new Map([
  ...Object.values(ErrorCodes).flatMap((group) =>
    Object.values(group as Record<string, ErrorDefinition>).map(
      ({ code, message }): [string, string] => [code, message],
    ),
  ),
  ["ERR-400", "The request was not valid."],
  ["ERR-401", "Not signed in, or the session ended."],
  ["ERR-403", "Not allowed."],
  ["ERR-429", "Too many requests."],
]);

function toView(problem: StoredProblem): ProblemView {
  return {
    key: problem.key,
    source: problem.source,
    type: problem.type,
    message: problem.message,
    where: problem.where,
    stack: problem.stack ?? [],
    browsers: Object.entries(problem.browsers ?? {})
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count),
    count: problem.count,
    firstVersion: problem.firstVersion,
    lastVersion: problem.lastVersion,
    firstSeen: problem.firstSeen.toISOString(),
    lastSeen: problem.lastSeen.toISOString(),
    fixed: !!problem.fixedAt,
  };
}

@Injectable()
export class TelemetryReportService {
  constructor(
    private readonly repository: TelemetryRepository,
    private readonly telemetry: TelemetryService,
    private readonly alerts: TelemetryAlertsService,
  ) {}

  async usage(days: number): Promise<UsageReport> {
    const now = new Date();
    const { before } = periodOf(days, now);
    const rows = await this.repository.countsSince(USAGE_KINDS, before);
    return usageReport(rows, days, now);
  }

  async health(days: number): Promise<HealthReport> {
    const now = new Date();
    const { from } = periodOf(days, now);
    const [rows, problems] = await Promise.all([
      this.repository.countsSince(HEALTH_KINDS, from),
      this.repository.listProblems(PROBLEMS_SHOWN),
    ]);
    return healthReport(
      rows,
      problems.map(toView),
      ERROR_MESSAGES,
      SERVER_VERSION,
      days,
      now,
    );
  }

  async setFixed(key: string, fixed: boolean): Promise<{ fixed: boolean }> {
    if (!(await this.repository.setFixed(key, fixed)))
      throw new PDZError(ErrorCodes.SYSTEM.PROBLEM_NOT_FOUND);
    return { fixed };
  }

  async postWeekly(): Promise<void> {
    if (!this.telemetry.enabled()) return;
    await this.telemetry.flush();
    const [usage, health] = await Promise.all([
      this.usage(WEEK),
      this.health(WEEK),
    ]);
    await this.alerts.postWeekly(usage, health);
  }
}
