import { takeProblems } from "@core/telemetry/problem-tap";
import { SERVER_VERSION } from "@core/version";
import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { bandOf, REQUEST_BANDS } from "./domain/bands";
import {
  cleanText,
  errorType,
  problemKey,
  serverStack,
} from "./domain/clean";
import { CounterBuffer } from "./domain/counter-buffer";
import { browserOf, isBot, NameLimiter, parseIntake } from "./domain/intake";
import { TelemetryAlertsService } from "./telemetry-alerts.service";
import { ProblemSighting, TelemetryRepository } from "./telemetry.repository";

const FLUSH_INTERVAL_MS = 60 * 1000;
const WAITING_PROBLEMS_LIMIT = 100;

@Injectable()
export class TelemetryService
  implements OnModuleInit, BeforeApplicationShutdown
{
  private readonly logger = new Logger(TelemetryService.name);
  private readonly counters = new CounterBuffer();
  private readonly names = new NameLimiter();
  private sightings = new Map<string, ProblemSighting>();
  private timer?: ReturnType<typeof setInterval>;
  private flushing: Promise<void> = Promise.resolve();

  constructor(
    private readonly repository: TelemetryRepository,
    private readonly alerts: TelemetryAlertsService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.timer.unref?.();
  }

  async beforeApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.flush();
  }

  enabled(): boolean {
    const setting = this.config.get<string>("TELEMETRY");
    if (setting === "on" || setting === "off") return setting === "on";
    return this.config.get<string>("NODE_ENV") !== "development";
  }

  recordRequest(
    endpoint: string,
    ms: number,
    status: number,
    errorCode?: string,
  ): void {
    if (!this.enabled()) return;
    const now = new Date();
    this.counters.add("request", endpoint, bandOf(ms, REQUEST_BANDS), 1, now);
    this.counters.add("hour", "requests", String(now.getUTCHours()), 1, now);
    if (status >= 400 && status < 500 && errorCode)
      this.counters.add("refusal", errorCode, "all", 1, now);
  }

  accept(body: unknown, userAgent: string | undefined): void {
    if (!this.enabled() || isBot(userAgent)) return;
    const intake = parseIntake(body);
    if (!intake || !this.names.allows("version", intake.version)) return;

    for (const { kind, name, variant, count } of intake.counts)
      if (this.names.allows(kind, name))
        this.counters.add(kind, name, variant, count);

    for (const crash of intake.crashes) {
      this.counters.add("crash", intake.version);
      this.addSighting({
        source: "browser",
        type: crash.type,
        message: crash.message,
        where: crash.page,
        stack: crash.stack,
        browsers: { [browserOf(userAgent ?? "")]: 1 },
        version: intake.version,
      });
    }
  }

  flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.save());
    return this.flushing;
  }

  private addSighting(
    seen: Omit<ProblemSighting, "key" | "count" | "at">,
  ): void {
    const key = problemKey(seen.source, seen.type, seen.message, seen.where);
    const mapKey = `${key} ${seen.version}`;
    const held = this.sightings.get(mapKey);
    if (held) {
      held.count += 1;
      held.at = new Date();
      for (const [name, n] of Object.entries(seen.browsers))
        held.browsers[name] = (held.browsers[name] ?? 0) + n;
      return;
    }
    if (this.sightings.size >= WAITING_PROBLEMS_LIMIT) return;
    this.sightings.set(mapKey, { ...seen, key, count: 1, at: new Date() });
  }

  private async save(): Promise<void> {
    const problems = takeProblems();
    if (!this.enabled()) return;

    for (const { source, message, where, stack } of problems)
      this.addSighting({
        source,
        type: errorType(stack),
        message: cleanText(message) || "No message",
        where,
        stack: serverStack(stack),
        browsers: {},
        version: SERVER_VERSION,
      });

    const sightings = [...this.sightings.values()];
    this.sightings = new Map();
    const rows = this.counters.take();

    try {
      await this.repository.addCounts(rows);
      for (const sighting of sightings) {
        const outcome = await this.repository.recordSighting(sighting);
        if (outcome !== "known") await this.alerts.announce(sighting, outcome);
      }
      await this.alerts.reportHeldBack();
    } catch (error) {
      this.logger.warn(`Telemetry was not saved: ${String(error)}`);
    }
  }
}
