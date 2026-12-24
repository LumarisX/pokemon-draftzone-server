import { nullIfNotFound } from "@core/pdz-error";
import {
  getCurrentPickingTeam,
  orderHidden,
} from "@modules/draft/domain/pick-order";
import { SYSTEM_ACTOR } from "@modules/tournament-log/tournament-log.schema";
import { RoundStartService } from "@modules/stage/round-start.service";
import { SeasonPostsService } from "@modules/stage/season-posts.service";
import { PHASE_RULES, phaseAllows } from "@modules/tournament/tournament-phase";
import { DraftEngineService } from "@modules/draft/draft-engine.service";
import {
  DraftRepository,
  PopulatedTournament,
} from "@modules/draft/draft.repository";
import { DraftDocument } from "@modules/draft/draft.schema";
import { ClockInterval, wallTimeBefore } from "@modules/draft/domain/clock";
import { isTurnHeld } from "@modules/draft/domain/draft-clock";
import { DiscordService } from "@modules/discord/discord.service";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { UploadsService } from "@modules/upload/upload.service";
import { AccountDeletionService } from "@modules/user/account-deletion.service";
import { DiscordTagService } from "@modules/user/discord-tag.service";
import { SiteStatusService } from "@modules/site-status/site-status.service";
import { TelemetryReportService } from "@modules/telemetry/telemetry-report.service";
import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Agenda, Job, JobParameters } from "agenda";
import { Types } from "mongoose";
import { Subscription } from "rxjs";
import { AGENDA_CLIENT } from "./agenda.constants";

const ONE_HOUR_MS = 60 * 60 * 1000;
const SKIP_RETRY_DELAY_MS = 5 * 1000;
const SKIP_MAX_RETRIES = 10;
const SKIP_TIME_TOLERANCE_MS = 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;

const SKIP_PICK_JOB = "skip-draft-pick";
const SKIP_REMINDER_JOB = "skip-draft-reminder";
const DRAFT_JOB_NAMES = [SKIP_PICK_JOB, SKIP_REMINDER_JOB] as const;
const ORDER_REVEAL_JOB = "reveal-draft-order";
const WEEKLY_SUMMARY_JOB = "weekly-telemetry-summary";

type RevealJobData = { tournamentId: string; draftId: string };

type SkipJobData = {
  tournamentId: string;
  draftId: string;
  skipTime?: string | Date;
  counter?: number;
  retryCount?: number;
};

function jobStillCounts(job: JobParameters): boolean {
  if (job.lockedAt || job.nextRunAt) return true;
  if (!job.lastFinishedAt) return false;
  return !job.failedAt || job.failedAt < job.lastFinishedAt;
}

@Injectable()
export class AgendaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgendaService.name);
  private sweepTimer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private starting = false;
  private retiming = Promise.resolve();
  private maintenanceSubscription?: Subscription;

  constructor(
    @Inject(AGENDA_CLIENT) private readonly agenda: Agenda,
    private readonly draftRepo: DraftRepository,
    private readonly hostedTournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
    private readonly discordService: DiscordService,
    private readonly uploadsService: UploadsService,
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => DraftEngineService))
    private readonly draftEngine: DraftEngineService,
    private readonly accountDeletion: AccountDeletionService,
    private readonly discordTags: DiscordTagService,
    private readonly siteStatus: SiteStatusService,
    private readonly roundStart: RoundStartService,
    private readonly seasonPosts: SeasonPostsService,
    private readonly telemetryReports: TelemetryReportService,
  ) {}

  async onModuleInit() {
    this.agenda.on("fail", (error: Error, job: { attrs?: { name?: string } }) =>
      this.logger.error(
        `Job ${job?.attrs?.name ?? "unknown"} failed: ${error?.message}`,
        error?.stack,
      ),
    );
    this.agenda.define(SKIP_PICK_JOB, (job: Job) =>
      this.handleSkipDraftPick(job),
    );
    this.agenda.define(SKIP_REMINDER_JOB, (job: Job) =>
      this.handleSkipDraftReminder(job),
    );
    this.agenda.define(ORDER_REVEAL_JOB, (job: Job) =>
      this.handleOrderReveal(job),
    );

    if (!this.isDev()) {
      this.agenda.define("cleanup-file-uploads", () =>
        this.handleCleanupFileUploads(),
      );
      this.agenda.define("purge-deleted-accounts", () =>
        this.handlePurgeDeletedAccounts(),
      );
      this.agenda.define(WEEKLY_SUMMARY_JOB, () =>
        this.telemetryReports.postWeekly(),
      );
    }

    if (!this.draftJobsEnabled()) {
      this.logger.log(
        "Job runner not started in development mode; recurring jobs skipped",
      );
      return;
    }

    await this.reconcileDraftJobs();
    await this.retimeRunningClocks();
    this.maintenanceSubscription = this.siteStatus.changes.subscribe(
      () => void this.retimeRunningClocks(),
    );

    await this.agenda.start();
    await this.revealDueOrders();
    await this.startWhatIsDue();

    this.sweepTimer = setInterval(() => {
      void this.ensureDraftJobs();
      void this.revealDueOrders().then(() => this.startWhatIsDue());
    }, SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();

    if (this.isDev()) {
      this.logger.warn(
        "Draft jobs running in development (DRAFT_JOBS_IN_DEV); recurring jobs skipped",
      );
      return;
    }

    await this.agenda.every("0 3 * * *", "cleanup-file-uploads");
    this.logger.log("Scheduled recurring file upload cleanup job");

    await this.agenda.every("0 4 * * *", "purge-deleted-accounts");
    this.logger.log("Scheduled recurring account deletion job");

    await this.agenda.every("0 14 * * 1", WEEKLY_SUMMARY_JOB);
    this.logger.log("Scheduled recurring weekly summary job");
  }

  async onModuleDestroy() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    this.maintenanceSubscription?.unsubscribe();
    this.maintenanceSubscription = undefined;
    await this.agenda.stop();
  }

  async ensureDraftJobs(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const running = (await this.draftRepo.findRunningTimed()).filter(
        (draft) => !!draft.skipTime && !isTurnHeld(draft),
      );
      if (!running.length) return 0;

      const { jobs } = await this.agenda.queryJobs({ name: SKIP_PICK_JOB });
      let recreated = 0;
      for (const draft of running) {
        const draftId = this.draftIdOf(draft);
        const covered = jobs.some((job) => {
          const data = job.data as SkipJobData | undefined;
          return (
            String(data?.draftId) === draftId &&
            !!data?.skipTime &&
            Math.abs(
              new Date(data.skipTime).getTime() - draft.skipTime!.getTime(),
            ) <= SKIP_TIME_TOLERANCE_MS &&
            jobStillCounts(job)
          );
        });
        if (covered) continue;

        await this.resumeSkipPick({ id: String(draft.tournamentId) }, draft);
        recreated += 1;
      }

      if (recreated)
        this.logger.warn(
          `Recreated ${recreated} missing skip-draft-pick job(s)`,
        );
      return recreated;
    } catch (error) {
      this.logger.error("Failed to check draft jobs", error);
      return 0;
    } finally {
      this.sweeping = false;
    }
  }

  private isDev(): boolean {
    return this.configService.get<string>("NODE_ENV") === "development";
  }

  private draftJobsEnabled(): boolean {
    return (
      !this.isDev() ||
      this.configService.get<string>("DRAFT_JOBS_IN_DEV") === "true"
    );
  }

  private async findPopulatedTournament(
    tournamentId: string,
  ): Promise<PopulatedTournament | null> {
    const tournament = await nullIfNotFound(
      this.hostedTournamentRepo.findById(tournamentId),
    );
    if (!tournament) return null;

    const tierList = await this.tierListRepo.findForTournament(tournament);
    return Object.assign(tournament, { tierList }) as PopulatedTournament;
  }

  private async handleSkipDraftPick(job: Job) {
    const data = job.attrs.data as SkipJobData;
    const {
      tournamentId,
      draftId,
      skipTime: expectedSkipTime,
      counter: expectedCounter,
      retryCount = 0,
    } = data;
    this.logger.log(
      `skip-draft-pick fired for draft ${draftId} (expectedSkipTime=${expectedSkipTime ? new Date(expectedSkipTime).toISOString() : "none"}, counter=${expectedCounter ?? "none"}, retryCount=${retryCount}, isDev=${this.isDev()})`,
    );
    if (!this.draftJobsEnabled()) return;
    const tournament = await this.findPopulatedTournament(tournamentId);
    if (!tournament) {
      this.logger.error(
        `Tournament not found for skip-draft-pick job: ${tournamentId}`,
      );
      return;
    }
    const draft = await nullIfNotFound(this.draftRepo.findPopulatedById(draftId));
    if (!draft) {
      this.logger.error(`Draft not found for skip-draft-pick job: ${draftId}`);
      return;
    }

    const driftMs =
      expectedSkipTime && draft.skipTime
        ? Math.abs(
            draft.skipTime.getTime() - new Date(expectedSkipTime).getTime(),
          )
        : undefined;
    if (
      draft.status !== "IN_PROGRESS" ||
      draft.noTimer ||
      !draft.skipTime ||
      (driftMs !== undefined && driftMs > SKIP_TIME_TOLERANCE_MS) ||
      (expectedCounter !== undefined && draft.counter !== expectedCounter)
    ) {
      this.logger.warn(
        `Discarding stale skip-draft-pick job for draft ${draft.name} ` +
          `(status=${draft.status}, noTimer=${draft.noTimer}, draft.skipTime=${draft.skipTime?.toISOString() ?? "none"}, driftMs=${driftMs ?? "n/a"}, counter=${draft.counter}, expectedCounter=${expectedCounter ?? "n/a"})`,
      );
      await job.remove();
      return;
    }

    this.logger.log(
      `Executing skip-draft-pick for tournament ${tournament.name}, draft ${draft.name}`,
    );
    const outcome = await this.draftEngine.skipCurrentPick(tournament, draft, "clock", {
      counter: expectedCounter ?? draft.counter,
      skipTime: expectedSkipTime ? new Date(expectedSkipTime) : undefined,
    });
    if (outcome !== "busy") return;

    if (retryCount >= SKIP_MAX_RETRIES) {
      this.logger.warn(
        `skip-draft-pick reached max retries for tournament ${tournament.name}, draft ${draft.name}`,
      );
      return;
    }

    this.logger.warn(
      `skip-draft-pick for tournament ${tournament.name}, draft ${draft.name} met a concurrent change; retrying (${retryCount + 1}/${SKIP_MAX_RETRIES})`,
    );
    await this.agenda
      .create(SKIP_PICK_JOB, { ...data, retryCount: retryCount + 1 })
      .unique(this.uniqueKey({ ...data, retryCount: retryCount + 1 }))
      .schedule(new Date(Date.now() + SKIP_RETRY_DELAY_MS))
      .save();
  }

  private uniqueKey(data: SkipJobData) {
    return {
      "data.draftId": data.draftId,
      "data.skipTime": data.skipTime,
      "data.retryCount": data.retryCount ?? 0,
    };
  }

  private async handleSkipDraftReminder(job: Job) {
    if (!this.draftJobsEnabled()) return;
    const { tournamentId, draftId, skipTime } = job.attrs.data as SkipJobData;
    const tournament = await nullIfNotFound(
      this.hostedTournamentRepo.findById(tournamentId),
    );
    if (!tournament) {
      this.logger.error(`Tournament not found: ${tournamentId}`);
      return;
    }
    const draft = await nullIfNotFound(this.draftRepo.findPopulatedById(draftId));
    if (!draft) {
      this.logger.error(
        `Draft not found: ${draftId} in league ${tournamentId}`,
      );
      return;
    }

    if (draft.status !== "IN_PROGRESS" || draft.noTimer || !draft.skipTime)
      return;

    if (skipTime) {
      const expectedTime = new Date(skipTime).getTime();
      if (
        Math.abs(draft.skipTime.getTime() - expectedTime) >
        SKIP_TIME_TOLERANCE_MS
      )
        return;
    }

    const currentTeam = draft.sequentialTurns
      ? getCurrentPickingTeam(draft, tournament.draftCount.max)
      : null;
    if (!currentTeam || !draft.channelId) return;

    const teamName = currentTeam.teamName ?? "Unknown Team";
    const coachLabel =
      (await this.discordTags.tagOf(currentTeam.primaryCoach?.auth0Id)) ?? "coach";
    await this.discordService.sendMessage(draft.channelId, {
      content: `${teamName} (${coachLabel}) has 1 hour remaining!`,
    });
  }

  async syncOrderReveal(
    tournament: Pick<PopulatedTournament, "id">,
    draft: DraftDocument,
  ) {
    const draftId = this.draftIdOf(draft);
    if (!draft.orderRevealAt || !orderHidden(draft)) {
      await this.cancelOrderReveal(draft);
      return;
    }
    const data: RevealJobData = { tournamentId: tournament.id, draftId };
    await this.agenda
      .create(ORDER_REVEAL_JOB, data)
      .unique({ "data.draftId": draftId })
      .schedule(draft.orderRevealAt)
      .save();
  }

  async cancelOrderReveal(draft: DraftDocument) {
    return this.removeDraftJobs(ORDER_REVEAL_JOB, this.draftIdOf(draft));
  }

  private async handleOrderReveal(job: Job) {
    if (!this.draftJobsEnabled()) return;
    const { draftId } = job.attrs.data as RevealJobData;
    await this.revealIfDue(draftId);
  }

  async revealDueOrders(): Promise<number> {
    if (!this.draftJobsEnabled()) return 0;
    try {
      const due = await this.draftRepo.findDueReveals(new Date());
      let revealed = 0;
      for (const draft of due)
        if (await this.revealIfDue(this.draftIdOf(draft))) revealed += 1;
      return revealed;
    } catch (error) {
      this.logger.error("Failed to reveal scheduled draft orders", error);
      return 0;
    }
  }

  async startWhatIsDue(): Promise<void> {
    if (this.starting || !this.draftJobsEnabled() || this.inMaintenance()) return;
    this.starting = true;
    try {
      await this.startDueDrafts();
      await this.roundStart.startDue();
      await this.seasonPosts.remindDue();
    } catch (error) {
      this.logger.error("Failed to check automatic starts", error);
    } finally {
      this.starting = false;
    }
  }

  private inMaintenance(now = Date.now()): boolean {
    return this.siteStatus
      .pauses()
      .some(({ start, end }) => start.getTime() <= now && now < end.getTime());
  }

  private async startDueDrafts(): Promise<void> {
    const tournaments = await this.hostedTournamentRepo.findAutoDraftIds(
      PHASE_RULES["start-pool"].phases,
    );
    const due = await this.draftRepo.findDueStarts(tournaments, new Date());
    for (const { _id, tournamentId } of due) {
      try {
        const tournament = await this.findPopulatedTournament(String(tournamentId));
        const draft = await nullIfNotFound(
          this.draftRepo.findPopulatedById(String(_id)),
        );
        if (tournament && draft)
          await this.draftEngine.startScheduled(tournament, draft);
      } catch (error) {
        this.logger.warn(
          `Could not start draft ${String(_id)} at its opening time: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  private async revealIfDue(draftId: string): Promise<boolean> {
    const draft = await nullIfNotFound(this.draftRepo.findPopulatedById(draftId));
    if (!draft?.orderRevealAt || !orderHidden(draft)) return false;
    if (draft.orderRevealAt.getTime() > Date.now() + SKIP_TIME_TOLERANCE_MS)
      return false;
    const tournament = await this.findPopulatedTournament(
      String(draft.tournamentId),
    );
    if (!tournament || !phaseAllows(tournament, "draw-order")) return false;
    try {
      await this.draftEngine.drawOrder(tournament, draft, "scheduled", SYSTEM_ACTOR);
      return true;
    } catch (error) {
      this.logger.warn(
        `Could not reveal the scheduled order for draft ${draft.name}: ${error instanceof Error ? error.message : error}`,
      );
      return false;
    }
  }

  private async handleCleanupFileUploads() {
    try {
      const { deletedOrphans, deletedOldRecords } =
        await this.uploadsService.cleanupOrphanedUploads();

      this.logger.log(
        `File upload cleanup: ${deletedOrphans} orphaned uploads, ${deletedOldRecords} old deleted records`,
      );
    } catch (error) {
      this.logger.error("File upload cleanup error:", error);
    }
  }

  private async handlePurgeDeletedAccounts() {
    try {
      const { purged, blocked, failed } = await this.accountDeletion.runDue();
      this.logger.log(
        `Account deletion: ${purged} deleted, ${blocked} blocked, ${failed} failed`,
      );
    } catch (error) {
      this.logger.error("Account deletion error:", error);
    }
  }

  private draftIdOf(draft: DraftDocument): string {
    return String(draft._id);
  }

  private async findDraftJobs(name: string, draftId: string) {
    const { jobs } = await this.agenda.queryJobs({ name });
    return jobs.filter(
      (job) => String((job.data as SkipJobData | undefined)?.draftId) === draftId,
    );
  }

  private async removeDraftJobs(
    name: string,
    draftId: string,
    keepJobId?: string,
  ): Promise<number> {
    const ids = (await this.findDraftJobs(name, draftId))
      .map((job) => String(job._id))
      .filter((id) => id !== keepJobId);
    if (!ids.length) return 0;
    return this.agenda.cancel({ ids });
  }

  private async upsertDraftJob(
    name: string,
    draftId: string,
    runAt: Date,
    data: SkipJobData,
  ) {
    const job = await this.agenda
      .create(name, data)
      .unique(this.uniqueKey(data))
      .schedule(runAt)
      .save();

    const removed = await this.removeDraftJobs(
      name,
      draftId,
      String(job.attrs._id),
    );
    if (removed) {
      this.logger.warn(
        `Removed ${removed} duplicate ${name} job(s) for draft ${draftId}`,
      );
    }
    return job;
  }

  async cancelSkipPick(draft: DraftDocument) {
    const draftId = this.draftIdOf(draft);
    let removed = 0;
    for (const name of DRAFT_JOB_NAMES) {
      removed += await this.removeDraftJobs(name, draftId);
    }
    return removed;
  }

  async resumeSkipPick(
    tournament: Pick<PopulatedTournament, "id">,
    draft: DraftDocument,
  ) {
    const draftId = this.draftIdOf(draft);
    const skipTime = draft.skipTime;

    const timerRunning =
      draft.status === "IN_PROGRESS" &&
      !draft.noTimer &&
      !!skipTime &&
      !isTurnHeld(draft);
    if (!timerRunning || !skipTime) {
      this.logger.log(
        `resumeSkipPick clearing jobs for draft ${draftId} (status=${draft.status}, noTimer=${draft.noTimer}, skipTime=${skipTime?.toISOString() ?? "none"})`,
      );
      await this.cancelSkipPick(draft);
      return;
    }

    this.logger.log(
      `resumeSkipPick scheduling skip-draft-pick for draft ${draftId} at ${skipTime.toISOString()}`,
    );
    await this.upsertDraftJob(SKIP_PICK_JOB, draftId, skipTime, {
      tournamentId: tournament.id,
      draftId,
      skipTime,
      counter: draft.counter,
      retryCount: 0,
    });

    await this.syncSkipReminder(
      tournament,
      draftId,
      skipTime,
      draft.turnPauses ?? [],
    );
  }

  private async syncSkipReminder(
    tournament: Pick<PopulatedTournament, "id">,
    draftId: string,
    skipTime: Date,
    pauses: readonly ClockInterval[],
  ) {
    const reminderTime = wallTimeBefore(skipTime, ONE_HOUR_MS / 1000, pauses);
    if (reminderTime.getTime() <= Date.now()) {
      await this.removeDraftJobs(SKIP_REMINDER_JOB, draftId);
      return;
    }

    await this.upsertDraftJob(SKIP_REMINDER_JOB, draftId, reminderTime, {
      tournamentId: tournament.id,
      draftId,
      skipTime,
    });
  }

  private async reconcileDraftJobs() {
    try {
      const now = Date.now();
      const running = (await this.draftRepo.findRunningTimed()).filter(
        (draft) => !isTurnHeld(draft),
      );
      const onTime = running.filter(
        (draft) => !!draft.skipTime && draft.skipTime.getTime() > now,
      );
      const overdue = running.filter((draft) => !onTime.includes(draft));
      const keepJobsFor = new Set(onTime.map((draft) => this.draftIdOf(draft)));

      let removed = 0;
      for (const name of DRAFT_JOB_NAMES) {
        const { jobs } = await this.agenda.queryJobs({ name });
        const doomed = jobs
          .filter(
            (job) =>
              !keepJobsFor.has(
                String((job.data as SkipJobData | undefined)?.draftId),
              ),
          )
          .map((job) => String(job._id));
        if (doomed.length) removed += await this.agenda.cancel({ ids: doomed });
      }

      for (const draft of onTime)
        await this.resumeSkipPick(
          { id: String(draft.tournamentId) },
          draft,
        );

      let restarted = 0;
      for (const draft of overdue)
        if (await this.restartOverdueClock(draft)) restarted += 1;

      if (removed || restarted) {
        this.logger.warn(
          `Reconciled draft jobs on startup: removed ${removed}, restarted ${restarted} overdue clock(s)`,
        );
      }
    } catch (error) {
      this.logger.error("Failed to reconcile draft jobs on startup", error);
    }
  }

  retimeRunningClocks(): Promise<void> {
    this.retiming = this.retiming.then(() => this.retimeAll());
    return this.retiming;
  }

  private async retimeAll(): Promise<void> {
    try {
      const running = (await this.draftRepo.findRunningTimed()).filter(
        (draft) => !!draft.skipTime,
      );
      let moved = 0;
      for (const draft of running) {
        const tournament = await this.findPopulatedTournament(
          String(draft.tournamentId),
        );
        const populated = await nullIfNotFound(
          this.draftRepo.findPopulatedById(this.draftIdOf(draft)),
        );
        if (!tournament || !populated) continue;
        try {
          if (await this.draftEngine.retimeTurn(tournament, populated))
            moved += 1;
        } catch (error) {
          this.logger.error(
            `Failed to retime the clock of draft ${this.draftIdOf(draft)} for maintenance`,
            error,
          );
        }
      }
      if (moved)
        this.logger.warn(`Retimed ${moved} draft clock(s) for maintenance`);
    } catch (error) {
      this.logger.error("Failed to retime draft clocks for maintenance", error);
    }
  }

  private async restartOverdueClock(draft: DraftDocument): Promise<boolean> {
    const tournament = await this.findPopulatedTournament(
      String(draft.tournamentId),
    );
    const populated = await nullIfNotFound(
      this.draftRepo.findPopulatedById(this.draftIdOf(draft)),
    );
    if (!tournament || !populated) return false;
    await this.draftEngine.restartClock(tournament, populated);
    return true;
  }
}
