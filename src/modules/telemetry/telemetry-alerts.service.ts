import { clientUrl } from "@core/client-url";
import { DiscordService } from "@modules/discord/discord.service";
import { ERROR_REPORT_CHANNEL_ID } from "@modules/error-report/error-report.constants";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EmbedBuilder } from "discord.js";
import { UsageReport, HealthReport } from "./domain/report";
import { weeklySummary } from "./domain/weekly-summary";
import { ProblemSighting } from "./telemetry.repository";

const POSTS_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

const SOURCE_TITLE: Record<ProblemSighting["source"], string> = {
  server: "Server Error",
  job: "Background Job Failed",
  discord: "Discord Post Failed",
  browser: "Browser Crash",
};

@Injectable()
export class TelemetryAlertsService {
  private posted: number[] = [];
  private heldBack = 0;

  constructor(
    private readonly discord: DiscordService,
    private readonly config: ConfigService,
  ) {}

  async announce(
    problem: ProblemSighting,
    outcome: "new" | "reopened",
  ): Promise<void> {
    if (problem.source === "discord" || !this.discord.isEnabled()) return;
    if (!this.hasRoom()) {
      this.heldBack += 1;
      return;
    }
    this.posted.push(Date.now());

    const title = `${outcome === "new" ? "New" : "Back Again"}: ${SOURCE_TITLE[problem.source]}`;
    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor("#FB8C00")
      .setURL(clientUrl(this.config, "/admin/health"))
      .setDescription(`${problem.type}: ${problem.message}`.slice(0, 1000))
      .addFields(
        { name: "Where", value: `\`${problem.where}\``.slice(0, 1000) },
        { name: "Version", value: problem.version, inline: true },
      )
      .setTimestamp(problem.at);
    const browsers = Object.keys(problem.browsers).join(", ");
    if (browsers)
      embed.addFields({ name: "Browser", value: browsers, inline: true });

    await this.discord.sendMessage(ERROR_REPORT_CHANNEL_ID, {
      embeds: [embed],
    });
  }

  async reportHeldBack(): Promise<void> {
    if (!this.heldBack || !this.hasRoom()) return;
    const count = this.heldBack;
    this.heldBack = 0;
    this.posted.push(Date.now());
    await this.discord.sendMessage(ERROR_REPORT_CHANNEL_ID, {
      content: `${count} more new problem${count === 1 ? "" : "s"}. See ${clientUrl(this.config, "/admin/health")}`,
    });
  }

  async postWeekly(usage: UsageReport, health: HealthReport): Promise<void> {
    if (!this.discord.isEnabled()) return;
    const embed = new EmbedBuilder()
      .setTitle("DraftZone This Week")
      .setColor("#1E88E5")
      .setURL(clientUrl(this.config, "/admin/usage"))
      .addFields(weeklySummary(usage, health))
      .setTimestamp(new Date());
    await this.discord.sendMessage(
      this.config.get<string>("TELEMETRY_SUMMARY_CHANNEL_ID") ||
        ERROR_REPORT_CHANNEL_ID,
      { embeds: [embed] },
    );
  }

  private hasRoom(): boolean {
    const since = Date.now() - HOUR_MS;
    this.posted = this.posted.filter((at) => at > since);
    return this.posted.length < POSTS_PER_HOUR;
  }
}
