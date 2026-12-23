import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TournamentAudienceService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-audience.service";
import { HostingAccessService } from "@modules/tournament/sub-modules/hosted-tournament/hosting-access.service";
import { TournamentDeletionService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-deletion.service";
import { UploadFolder } from "@modules/upload/upload-folder.enum";
import { UploadsService } from "@modules/upload/upload.service";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { Injectable } from "@nestjs/common";
import { CreateLeagueDto, UpdateLeagueDto } from "./league.dto";
import { DraftRepository } from "@modules/draft/draft.repository";
import { leagueRole } from "./league-access";
import { CoachRepository } from "@modules/coach/coach.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { platformNames } from "@modules/tournament/sub-modules/hosted-tournament/platforms";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import {
  DirectoryViewer,
  directoryStatus,
  directoryViewer,
  isAnnounced,
  isListed,
  leagueStatus,
  orderDirectory,
} from "./league-directory";
import { seasonPhase } from "./my-league-entry";
import { teamCard } from "./hall-of-fame.service";
import { LeagueRepository } from "./league.repository";
import { LeagueDocument } from "./league.schema";
import { MySeasonsService } from "./my-seasons.service";

@Injectable()
export class LeagueService {
  constructor(
    private readonly leagueRepo: LeagueRepository,
    private readonly hostedTournamentRepo: HostedTournamentRepository,
    private readonly hosting: HostingAccessService,
    private readonly uploads: UploadsService,
    private readonly seasons: MySeasonsService,
    private readonly draftRepo: DraftRepository,
    private readonly coachRepo: CoachRepository,
    private readonly teamRepo: TeamRepository,
    private readonly applicationRepo: TournamentApplicationRepository,
    private readonly deletion: TournamentDeletionService,
    private readonly audience: TournamentAudienceService,
  ) {}

  async getLeagues(sub: string) {
    const { tournaments, organizing } = await this.seasons.hosted(sub);
    return { tournaments, organizing };
  }

  async getDirectory(sub?: string) {
    const listed = await this.listedTournaments(sub);
    const leagues = await this.leagueRepo.findManyByIds([
      ...new Set(listed.map((tournament) => tournament.leagueId)),
    ]);
    return this.directoryFor(leagues, listed, sub);
  }

  async listedTournaments(sub?: string): Promise<HostedTournament[]> {
    const advertised = await this.hostedTournamentRepo.findAdvertisedActive();
    const approved = await this.teamRepo.countApprovedByTournaments(
      advertised.map((tournament) => tournament.id),
    );
    return this.audience.visible(
      advertised.filter((tournament) =>
        isListed(
          tournament.phase,
          tournament.signUpAccess,
          approved.get(tournament.id) ?? 0,
        ),
      ),
      sub,
    );
  }

  async getMemberDirectory(sub: string, exclude: ReadonlySet<string>) {
    const [managed, participating] = await Promise.all([
      this.leagueRepo.findManagedBy(sub),
      this.hostedTournamentRepo.findByParticipant(sub),
    ]);
    const managedIds = new Set(managed.map((league) => league._id.toString()));
    const coached = [
      ...new Set(participating.map((tournament) => tournament.leagueId)),
    ].filter((id) => !managedIds.has(id));
    const leagues = [
      ...managed,
      ...(await this.leagueRepo.findManyByIds(coached)),
    ].filter((league) => !exclude.has(league.slug));
    const active = await this.hostedTournamentRepo.findActiveInLeagues(
      leagues.map((league) => league._id),
    );
    const { leagues: directory } = await this.directoryFor(
      leagues,
      await this.visibleToLeagueViewer(active, sub, managedIds),
      sub,
    );
    return directory;
  }

  private async visibleToLeagueViewer(
    tournaments: HostedTournament[],
    sub: string | undefined,
    managedLeagueIds: ReadonlySet<string>,
  ): Promise<HostedTournament[]> {
    const ids = await this.audience.visibleIds(tournaments, sub);
    return tournaments.filter(
      (tournament) =>
        managedLeagueIds.has(tournament.leagueId) || ids.has(tournament.id),
    );
  }

  private async directoryFor(
    leagues: LeagueDocument[],
    tournaments: HostedTournament[],
    sub?: string,
  ) {
    const viewer = await this.viewer(sub);

    return {
      leagues: orderDirectory(
        leagues.map((league) => {
          const current = tournaments
            .filter((tournament) => tournament.leagueSlug === league.slug)
            .map((tournament) => {
              const teamSlug = viewer.teams.get(tournament.id) ?? null;
              return {
                name: tournament.name,
                tournamentSlug: tournament.slug,
                format: tournament.format?.name ?? null,
                ruleset: tournament.ruleset?.name ?? null,
                platforms: platformNames(tournament.platforms),
                status: directoryStatus(
                  tournament.phase,
                  tournament.publicSignUpsOpen(),
                ),
                signUpDeadline: tournament.signUpDeadline ?? null,
                draftStart: tournament.draftStart ?? null,
                teamSlug,
                applied: !teamSlug && viewer.applied.has(tournament.id),
              };
            });
          return {
            name: league.name,
            leagueSlug: league.slug,
            description: league.description ?? null,
            logo: league.logo ?? null,
            status: leagueStatus(current),
            role: leagueRole(league, sub),
            tournaments: current,
          };
        }),
      ),
    };
  }

  private async viewer(sub?: string): Promise<DirectoryViewer> {
    if (!sub) return directoryViewer([], []);
    const [coaches, applications] = await Promise.all([
      this.coachRepo.findRunningByAuth0Id(sub),
      this.applicationRepo.findAllByApplicant(sub),
    ]);
    const teams = await this.teamRepo.findManyByIds(
      coaches.map((coach) => coach.teamId),
    );
    return directoryViewer(teams, applications);
  }

  async getLeagueSummary(leagueSlug: string, sub?: string) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const tournaments = await this.hostedTournamentRepo.findAllByLeague(league);

    const now = Date.now();
    const role = leagueRole(league, sub);
    const visible = role
      ? tournaments
      : await this.audience.visible(tournaments, sub);
    const [viewer, champions] = await Promise.all([
      this.viewer(sub),
      this.teamRepo.findChampionsByTournaments(
        visible
          .filter((tournament) => tournament.phase === "completed")
          .map((tournament) => tournament.id),
      ),
    ]);

    const tournamentSummaries = visible.map((tournament) => {
      const teamSlug = viewer.teams.get(tournament.id) ?? null;
      const champion = champions.get(tournament.id);
      return {
        phase: seasonPhase(tournament.phase),
        status: directoryStatus(
          tournament.phase,
          tournament.publicSignUpsOpen(now),
        ),
        announced: isAnnounced(tournament.phase),
        teamSlug,
        applied: !teamSlug && viewer.applied.has(tournament.id),
        champion: champion ? teamCard(champion) : null,
        name: tournament.name,
        tournamentSlug: tournament.slug,
        description: tournament.description,
        format: tournament.format?.name ?? null,
        ruleset: tournament.ruleset?.name ?? null,
        signUpDeadline: tournament.signUpDeadline,
        draftStart: tournament.draftStart,
        draftEnd: tournament.draftEnd,
        seasonStart: tournament.seasonStart,
        seasonEnd: tournament.seasonEnd,
        logo: tournament.logo,
        discord: tournament.discord,
        completedAt: tournament.completedAt ?? null,
      };
    });

    const isOwner = role === "owner";
    const latest = tournaments.at(-1);
    const hosting = isOwner && sub ? await this.hosting.access(sub) : null;
    const deletion = role
      ? await this.deletion.leagueDeletion(league, tournaments, sub)
      : null;

    return {
      name: league.name,
      leagueSlug: league.slug,
      description: league.description,
      logo: league.logo,
      tournaments: tournamentSummaries,
      isOwner,
      deletion,
      role,
      newTournamentDefaults: role
        ? {
            copyFrom: latest
              ? { tournamentSlug: latest.slug, name: latest.name }
              : null,
            tierLists: tournaments
              .filter((tournament) => tournament.hasTierList)
              .reverse()
              .map((tournament) => ({
                tournamentSlug: tournament.slug,
                name: tournament.name,
                format: tournament.format?.name ?? null,
                ruleset: tournament.ruleset?.name ?? null,
              })),
          }
        : null,
      hosting: hosting
        ? {
            canHost: hosting.canHost,
            canCreateTournament: hosting.tournament.allowed,
            reason: hosting.tournament.allowed
              ? null
              : hosting.tournament.reason,
          }
        : role === "organizer"
          ? { canHost: true, canCreateTournament: true, reason: null }
          : null,
    };
  }

  async getCapabilities(sub: string) {
    const canHost = await this.hosting.canHost(sub);
    return {
      canCreateLeague: canHost,
      reason: canHost ? null : ("restricted" as const),
    };
  }

  async createLeague(sub: string, dto: CreateLeagueDto) {
    await this.hosting.assertCanCreateLeague(sub);

    const league = await this.leagueRepo.create({
      name: dto.name,
      description: dto.description || undefined,
      owner: sub,
    });
    return { leagueSlug: league.slug };
  }

  async getOwnedLeagues(sub: string) {
    const leagues = await this.leagueRepo.findManagedBy(sub);
    const ownsAny = leagues.some((league) => league.owner === sub);
    const access = ownsAny ? await this.hosting.access(sub) : null;
    return {
      leagues: leagues.map((league) => {
        const role = leagueRole(league, sub);
        return {
          name: league.name,
          leagueSlug: league.slug,
          logo: league.logo,
          role,
          canCreateTournament:
            role === "organizer" || (access?.tournament.allowed ?? false),
        };
      }),
    };
  }

  async updateLeague(leagueSlug: string, sub: string, dto: UpdateLeagueDto) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    if (!leagueRole(league, sub))
      throw new PDZError(ErrorCodes.LEAGUE.NOT_ORGANIZER, { leagueSlug });

    if (dto.logo && dto.logo !== league.logo)
      await this.uploads.claimUpload(dto.logo, {
        uploadedBy: sub,
        folder: UploadFolder.LEAGUE_LOGOS,
        relatedEntityId: league._id.toString(),
      });

    const changes = {
      name: dto.name,
      description:
        dto.description === undefined ? undefined : dto.description || null,
      logo: dto.logo,
    };
    if (Object.values(changes).some((value) => value !== undefined))
      await this.leagueRepo.update(league._id, changes);

    return { message: "League updated" };
  }
}
