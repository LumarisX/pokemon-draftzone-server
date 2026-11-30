import { CoachRepository } from "@modules/coach/coach.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { DiscordNameSyncService } from "./discord-name-sync.service";
import { DisplayNameChangedEvent, USER_EVENTS } from "./user.events";

@Injectable()
export class DisplayNameSyncService {
  private readonly logger = new Logger(DisplayNameSyncService.name);

  constructor(
    private readonly running: DiscordNameSyncService,
    private readonly coachRepo: CoachRepository,
    private readonly applicationRepo: TournamentApplicationRepository,
  ) {}

  @OnEvent(USER_EVENTS.displayNameChanged, { async: true })
  async onDisplayNameChanged(event: DisplayNameChangedEvent): Promise<void> {
    try {
      await this.followDisplayName(event);
    } catch (error) {
      this.logger.warn(
        `Failed to carry a display name change to ${event.accountId}'s tournaments`,
        error,
      );
    }
  }

  async followDisplayName({
    accountId,
    previous,
    next,
  }: DisplayNameChangedEvent): Promise<void> {
    const { coaches, applications } =
      await this.running.findRunningSignUps(accountId);
    await Promise.all([
      this.coachRepo.setName(
        coaches
          .filter((coach) => coach.name === previous)
          .map((coach) => coach._id),
        next,
      ),
      this.applicationRepo.setName(
        applications
          .filter((application) => application.name === previous)
          .map((application) => application._id),
        next,
      ),
    ]);
  }
}
