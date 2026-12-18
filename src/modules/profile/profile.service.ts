import { isPDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { AccountMergeService } from "@modules/user/account-merge.service";
import { ArchiveMapper } from "@modules/archive/archive.mapper";
import { ArchiveRepository } from "@modules/archive/archive.repository";
import { MySeasonsService } from "@modules/league/my-seasons.service";
import { PokemonMapper } from "@modules/pokemon/pokemon.mapper";
import { PersonAchievementsService } from "@modules/power-ranking/person-achievements.service";
import { PowerRankingRepository } from "@modules/power-ranking/power-ranking.repository";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TournamentAudienceService } from "@modules/tournament/sub-modules/hosted-tournament/tournament-audience.service";
import { ExternalTournament } from "@modules/tournament/sub-modules/external-tournament/external-tournament.domain";
import { ExternalTournamentRepository } from "@modules/tournament/sub-modules/external-tournament/external-tournament.repository";
import { displayNameOrFallback } from "@modules/user/user.identity";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import {
  achievementsFrom,
  careerFrom,
  CurrentPhase,
  orderCurrent,
  orderSeasons,
  ProfileCurrentSeason,
  ProfileRecord,
  ProfileSeason,
} from "./profile.domain";

export type ProfileViewer = "owner" | "public";

function externalRecord(tournament: ExternalTournament): ProfileRecord {
  const score = tournament.getScore();
  return { wins: score.wins, draws: 0, losses: score.losses };
}

@Injectable()
export class ProfileService {
  constructor(
    private readonly seasons: MySeasonsService,
    private readonly externalRepo: ExternalTournamentRepository,
    private readonly archiveRepo: ArchiveRepository,
    private readonly users: UserService,
    private readonly merges: AccountMergeService,
    private readonly ballots: PowerRankingRepository,
    private readonly tournaments: HostedTournamentRepository,
    private readonly personAchievements: PersonAchievementsService,
    private readonly audience: TournamentAudienceService,
  ) {}

  private async findCard(profileId: unknown) {
    try {
      return await this.users.findPublicCard(profileId);
    } catch (error) {
      if (!isPDZError(error) || error.code !== ErrorCodes.USER.ACCOUNT_NOT_FOUND.code) {
        throw error;
      }
      const kept = await this.merges.keptProfileFor(profileId);
      if (!kept) throw error;
      return this.users.findPublicCard(kept);
    }
  }

  async getPublicProfile(profileId: unknown, viewer: string | undefined) {
    const card = await this.findCard(profileId);
    const isYou = viewer !== undefined && viewer === card.accountId;
    const visible = isYou || !card.privateProfile;
    return {
      profileId: card.profileId,
      displayName: displayNameOrFallback(card.displayName, card.username),
      joined: card.joined.toISOString(),
      private: card.privateProfile,
      isYou,
      profile: visible
        ? await this.getProfile(
            card.accountId,
            isYou ? "owner" : "public",
            viewer,
          )
        : null,
    };
  }

  async getProfile(
    sub: string,
    viewer: ProfileViewer = "owner",
    viewerSub?: string,
  ) {
    const owner = viewer === "owner";
    const [hostedAll, externalActive, externalCompleted, archives] =
      await Promise.all([
        this.seasons.hosted(sub),
        owner ? this.externalRepo.findByOwner(sub) : [],
        owner ? this.externalRepo.findCompletedByOwner(sub) : [],
        owner ? this.archiveRepo.findAllByOwner(sub) : [],
      ]);

    const live = hostedAll.tournaments.filter(
      (season) => season.phase !== "completed" && !season.dropped,
    );
    const finished = owner
      ? hostedAll.tournaments
      : hostedAll.tournaments.filter(
          (season) =>
            season.completedByOrganizer && season.phase === "completed",
        );
    const shown = owner
      ? null
      : new Set(
          (await this.visibleSeasons([...finished, ...live], viewerSub)).map(
            (season) => season.teamId,
          ),
        );
    const hosted = shown
      ? finished.filter((season) => shown.has(season.teamId))
      : hostedAll.tournaments;
    const currentHosted = shown
      ? live.filter((season) => shown.has(season.teamId))
      : live;

    type HostedSeason = (typeof hostedAll.tournaments)[number];
    const hostedRecord = (season: HostedSeason): ProfileRecord | null =>
      season.score
        ? {
            wins: season.score.wins,
            draws: season.score.draws,
            losses: season.score.losses,
          }
        : null;

    const hostedSeason = (season: HostedSeason): ProfileSeason => ({
      id: `hosted:${season.teamId}`,
      kind: "hosted",
      teamName: season.teamName,
      logo: season.logo ?? null,
      leagueName: season.leagueName,
      tournamentName: season.tournamentName,
      pokemon: !owner && season.picksBlind ? [] : season.draft,
      record: hostedRecord(season),
      outcome: season.outcome
        ? {
            placement: season.outcome.placement,
            of: season.outcome.of,
            label: season.outcome.label,
            champion: season.outcome.champion,
          }
        : null,
      completedAt: season.completedAt ? season.completedAt.toISOString() : null,
      hosted: {
        leagueSlug: season.leagueSlug,
        tournamentSlug: season.tournamentSlug,
        teamSlug: season.teamSlug,
      },
      external: null,
      archive: null,
    });

    const current: ProfileCurrentSeason[] = currentHosted.map((season) => ({
      ...hostedSeason(season),
      phase: season.phase as CurrentPhase,
    }));

    const completed: ProfileSeason[] = [
      ...hosted
        .filter((season) => season.phase === "completed")
        .map(hostedSeason),
      ...externalCompleted.map(
        (tournament): ProfileSeason => ({
          id: `external:${tournament.slug}`,
          kind: "external",
          teamName: tournament.teamName,
          logo: null,
          leagueName: tournament.leagueName,
          tournamentName: null,
          pokemon: tournament.team.map(PokemonMapper.toClientPayload),
          record: externalRecord(tournament),
          outcome: null,
          completedAt: tournament.completedAt
            ? tournament.completedAt.toISOString()
            : null,
          hosted: null,
          external: { slug: tournament.slug },
          archive: null,
        }),
      ),
      ...archives.map((archive): ProfileSeason => {
        const item = ArchiveMapper.toListItem(archive);
        return {
          id: `archive:${item._id}`,
          kind: "archive",
          teamName: item.teamName || item.leagueName,
          logo: null,
          leagueName: item.leagueName,
          tournamentName: null,
          pokemon: item.team,
          record: item.score
            ? { wins: item.score.wins, draws: 0, losses: item.score.losses }
            : null,
          outcome: null,
          completedAt: item.completedAt ? item.completedAt.toISOString() : null,
          hosted: null,
          external: null,
          archive: { id: String(item._id) },
        };
      }),
    ];

    return {
      career: careerFrom(
        [
          ...hosted.map(hostedRecord),
          ...externalActive.map(externalRecord),
          ...completed
            .filter((season) => season.kind !== "hosted")
            .map((season) => season.record),
        ],
        hosted.map((season) => season.outcome),
      ),
      current: orderCurrent(current),
      completed: orderSeasons(completed),
      achievements: achievementsFrom(
        hosted.flatMap(
          (season) => season.outcome?.achievements ?? [],
        ),
        await this.personAchievements.forAccount(sub),
      ),
      rankings: await this.rankings(sub, owner ? undefined : { viewerSub }),
    };
  }

  private async visibleSeasons<T extends { tournamentId: string }>(
    seasons: T[],
    viewerSub: string | undefined,
  ): Promise<T[]> {
    if (seasons.length === 0) return seasons;
    const tournaments = await this.tournaments.findManyByIds([
      ...new Set(seasons.map((season) => season.tournamentId)),
    ]);
    const allowed = await this.audience.visibleIds(tournaments, viewerSub);
    return seasons.filter((season) => allowed.has(season.tournamentId));
  }

  private async rankings(sub: string, audience?: { viewerSub?: string }) {
    const ballots = (await this.ballots.findBallotsByAccount(sub))
      .map((ballot) => ({
        ...ballot,
        graded: ballot.grades.filter((grade) => grade.grade !== null).length,
      }))
      .filter((ballot) => ballot.graded > 0);
    const found = await this.tournaments.findManyByIds(
      ballots.map((ballot) => ballot.tournament),
    );
    const shown = audience
      ? await this.audience.visible(found, audience.viewerSub)
      : found;
    const tournaments = new Map(
      shown.map((tournament) => [tournament.id, tournament]),
    );
    return ballots.flatMap((ballot) => {
      const tournament = tournaments.get(ballot.tournament);
      if (!tournament) return [];
      return [
        {
          leagueSlug: tournament.leagueSlug,
          leagueName: tournament.leagueName,
          tournamentSlug: tournament.slug,
          tournamentName: tournament.name,
          graded: ballot.graded,
          updatedAt: ballot.updatedAt?.toISOString() ?? null,
        },
      ];
    });
  }
}
