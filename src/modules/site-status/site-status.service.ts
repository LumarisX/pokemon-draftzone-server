import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Subject } from "rxjs";
import { ClockInterval } from "@modules/draft/domain/clock";
import { MaintenanceWindow, parseSiteStatus, sameWindow } from "./site-status";

export const SITE_STATUS_URL = "https://pokemondraftzone.com/status/site-status.json";
const POLL_INTERVAL_MS = 2 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

@Injectable()
export class SiteStatusService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SiteStatusService.name);
  private current: MaintenanceWindow | null = null;
  private loaded = false;
  private timer?: ReturnType<typeof setInterval>;
  readonly changes = new Subject<MaintenanceWindow | null>();

  constructor(private readonly config: ConfigService) {}

  async onModuleInit() {
    if (!this.url()) return;
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.changes.complete();
  }

  maintenance(): MaintenanceWindow | null {
    if (this.current && this.current.end.getTime() <= Date.now()) return null;
    return this.current;
  }

  pauses(): ClockInterval[] {
    const window = this.maintenance();
    return window ? [{ start: window.start, end: window.end }] : [];
  }

  async refresh(): Promise<void> {
    const url = this.url();
    if (!url) return;
    let body: unknown;
    try {
      const response = await fetch(`${url}?t=${Date.now()}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`Site status returned ${response.status}; keeping the last known window`);
        return;
      }
      body = await response.json();
    } catch (error) {
      this.logger.warn(`Site status unreachable; keeping the last known window (${String(error)})`);
      return;
    }
    const parsed = parseSiteStatus(body, new Date());
    if (!parsed.ok) {
      this.logger.error(`Ignoring site status: ${parsed.reason}`);
      return;
    }
    this.apply(parsed.window);
  }

  apply(window: MaintenanceWindow | null) {
    const first = !this.loaded;
    this.loaded = true;
    if (!first && sameWindow(this.current, window)) return;
    this.current = window;
    if (window)
      this.logger.warn(
        `Maintenance window ${window.id}: ${window.start.toISOString()} to ${window.end.toISOString()}; draft clocks pause across it`,
      );
    else if (!first) this.logger.log("Maintenance window cleared");
    this.changes.next(window);
  }

  private url(): string | null {
    const configured = this.config.get<string>("SITE_STATUS_URL");
    if (configured) return configured === "off" ? null : configured;
    return this.config.get<string>("NODE_ENV") === "development"
      ? null
      : SITE_STATUS_URL;
  }
}
