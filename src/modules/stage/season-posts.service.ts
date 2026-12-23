import { clientUrl } from "@core/client-url";
import { nullIfNotFound, PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { getName } from "@modules/data/domain/pokedex";
import { DiscordService } from "@modules/discord/discord.service";
import { DraftRepository } from "@modules/draft/draft.repository";
import {
  LeagueMatchupRepository,
  PostMatchup,
} from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PopulatedTeam, TeamRepository } from "@modules/team/team.repository";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { assertCan } from "@modules/tournament/tournament-policy";
import { DiscordTagService } from "@modules/user/discord-tag.service";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import { EmbedBuilder } from "discord.js";
import { matchDeadline } from "./domain/match-deadline";
import { rosterVisibilityFor } from "./domain/roster-visibility";
import {
  plain,
  PostGroup,
  PostMatch,
  reminderDue,
  reminderLead,
  reminderPost,
  roundPost,
} from "./domain/season-posts";
import { TradeLike } from "./domain/stage-axis";
import { sideTeamId } from "./domain/trades";
import {
  ResultApprovedEvent,
  RoundStartedEvent,
  SEASON_EVENTS,
  TradeApprovedEvent,
} from "./season-events";

const POST_COLOR = "#2F80ED";
const TITLE_LIMIT = 256;
const FIELD_LIMIT = 1024;

type ChannelKey = "resultsChannelId" | "tradesChannelId" | "roundsChannelId";

function clamp(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

@Injectable()
export class SeasonPostsService {
  private readonly logger = new Logger(SeasonPostsService.name);

  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly teamRepo: TeamRepository,
    private readonly draftRepo: DraftRepository,
    private readonly discord: DiscordService,
    private readonly tags: DiscordTagService,
    private readonly config: ConfigService,
  ) {}

  @OnEvent(SEASON_EVENTS.resultApproved, { async: true })
  async postResult(event: ResultApprovedEvent): Promise<void> {
    await this.quietly("a result", event.tournamentId, async () => {
      const tournament = await this.tournamentRepo.findById(event.tournamentId);
      const channelId = this.channelOf(tournament, "resultsChannelId");
      if (!channelId) return;
      const matchup = await this.matchupRepo.findBySlugPopulated(
        tournament.id,
        event.matchupSlug,
      );
      if (!matchup.winner || !this.isShown(tournament, matchup.stage)) return;

      const [one, two] = [matchup.side1, matchup.side2];
      const nameOf = (side: typeof one) =>
        plain((side.team as unknown as PopulatedTeam).teamName);
      const round = tournament.rounds.find((candidate) =>
        candidate._id.equals(matchup.round!),
      );
      const replays = matchup.results
        .map(({ replay }, index) => ({ replay, label: `Game ${index + 1}` }))
        .filter(({ replay }) => replay && /^https:\/\/[^\s()]+$/.test(replay))
        .map(({ replay, label }) => `[${label}](${replay})`);
      const details = [
        round && plain(round.name),
        matchup.forfeit && "Won by forfeit",
        replays.length && `Replays: ${replays.join(" ")}`,
      ].filter(Boolean);

      const embed = new EmbedBuilder()
        .setColor(POST_COLOR)
        .setTitle(
          clamp(
            `${nameOf(one)} ${one.score ?? 0} – ${two.score ?? 0} ${nameOf(two)}`,
            TITLE_LIMIT,
          ),
        )
        .setURL(this.url(tournament, `matchups/${matchup.slug}`));
      if (details.length) embed.setDescription(details.join("\n"));

      await this.discord.sendMessage(channelId, {
        content: `${event.corrected ? "Corrected" : "New"} result in **${plain(tournament.name)}**`,
        embeds: [embed],
      });
    });
  }

  @OnEvent(SEASON_EVENTS.tradeApproved, { async: true })
  async postTrade(event: TradeApprovedEvent): Promise<void> {
    await this.quietly("a trade", event.tournamentId, async () => {
      const tournament = await this.tournamentRepo.findById(event.tournamentId);
      const channelId = this.channelOf(tournament, "tradesChannelId");
      if (!channelId) return;

      const { side1, side2 } = event.trade as TradeLike;
      const teams = await this.teamRepo.findManyByIds(
        [sideTeamId(side1), sideTeamId(side2)].filter(
          (id): id is string => !!id,
        ),
      );
      const canSeeRoster = rosterVisibilityFor(
        tournament,
        await this.draftRepo.findAllByTournament(tournament.id),
        undefined,
      );
      if (!teams.length || !teams.every(canSeeRoster)) return;

      const teamOf = (side: TradeLike["side1"]) =>
        teams.find((team) => team._id.toString() === sideTeamId(side));
      const list = (side: TradeLike["side1"]) =>
        clamp(
          side.pokemon
            .map(({ id, addons }) =>
              [plain(getName(id)), ...(addons ?? []).map((addon) => `(${addon})`)].join(
                " ",
              ),
            )
            .join("\n") || "Nothing",
          FIELD_LIMIT,
        );
      const field = (name: string, side: TradeLike["side1"]) => ({
        name: clamp(name, TITLE_LIMIT),
        value: list(side),
        inline: true,
      });
      const [one, two] = [teamOf(side1), teamOf(side2)];
      const solo = one && two ? null : (one ?? two)!;
      const [sent, gained] = one ? [side1, side2] : [side2, side1];
      const round = tournament.rounds[event.roundIndex];

      const embed = new EmbedBuilder()
        .setColor(POST_COLOR)
        .setTitle(solo ? "Free Agent Move" : "Trade")
        .setURL(this.url(tournament, "trades"))
        .addFields(
          solo
            ? [
                ...(gained.pokemon.length
                  ? [field(`${plain(solo.teamName)} adds`, gained)]
                  : []),
                ...(sent.pokemon.length
                  ? [field(`${plain(solo.teamName)} drops`, sent)]
                  : []),
              ]
            : [
                field(`${plain(one!.teamName)} gets`, side2),
                field(`${plain(two!.teamName)} gets`, side1),
              ],
        );
      if (round) embed.setDescription(`Takes effect in ${plain(round.name)}`);

      await this.discord.sendMessage(channelId, {
        content: `New trade in **${plain(tournament.name)}**`,
        embeds: [embed],
      });
    });
  }

  @OnEvent(SEASON_EVENTS.roundStarted, { async: true })
  async postRoundStart(event: RoundStartedEvent): Promise<void> {
    await this.quietly("a round", event.tournamentId, async () => {
      const tournament = await this.tournamentRepo.findById(event.tournamentId);
      const index = tournament.rounds.findIndex(
        (round) => round._id.toString() === event.roundId,
      );
      if (index < 0 || index !== tournament.currentRoundIndex) return;
      await this.postRound(tournament, false);
    });
  }

  async postRoundAgain(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
  ): Promise<{ delivered: boolean }> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertCan(tournament, sub, "manageSettings");
    const refuse = (reason: string): never => {
      throw new PDZError(ErrorCodes.VALIDATION.INVALID_PARAMS, { reason });
    };
    if (tournament.completed) refuse("This tournament is completed.");
    if (!this.channelOf(tournament, "roundsChannelId"))
      refuse("No round matches channel is set for this tournament.");
    if (!tournament.rounds[tournament.currentRoundIndex])
      refuse("No round has started yet.");
    const delivered = await this.postRound(tournament, true);
    if (delivered === null)
      refuse("The live round has no matches coaches can see.");
    return { delivered: !!delivered };
  }

  async remindDue(now = new Date()): Promise<void> {
    if (!this.discord.isEnabled()) return;
    for (const id of await this.tournamentRepo.findRoundPostIds())
      await this.quietly("a reminder", id, async () => {
        const tournament = await nullIfNotFound(this.tournamentRepo.findById(id));
        if (tournament) await this.remind(tournament, now);
      });
  }

  private async remind(tournament: HostedTournament, now: Date): Promise<void> {
    const channelId = this.channelOf(tournament, "roundsChannelId");
    if (!channelId || tournament.completed) return;

    const started = tournament.rounds
      .slice(0, tournament.currentRoundIndex + 1)
      .map((round, index) => ({
        round,
        lead: reminderLead(tournament.rounds, index, tournament.seasonStart),
      }));
    const longest = Math.max(0, ...started.map(({ lead }) => lead));
    const matchups = await this.matchupRepo.findOpenDueBetween({
      stageIds: this.shownStages(tournament),
      roundIds: started.map(({ round }) => round._id),
      dueRoundIds: started
        .filter(({ round, lead }) =>
          reminderDue(round.matchDeadline ?? null, lead, now),
        )
        .map(({ round }) => round._id),
      from: now,
      to: new Date(now.getTime() + longest),
    });
    if (!matchups.length) return;
    const teams = await this.teamsOf(matchups);

    for (const { round, lead } of started) {
      const byDeadline = new Map<number, PostMatchup[]>();
      for (const matchup of matchups) {
        if (String(matchup.round) !== round._id.toString()) continue;
        const deadline = matchDeadline(matchup, round);
        if (!reminderDue(deadline, lead, now)) continue;
        if (this.sidesOf(matchup, teams).some((team) => team?.status === "dropped"))
          continue;
        if (!(await this.matchupRepo.claimReminder(matchup._id, deadline!)))
          continue;
        const key = deadline!.getTime();
        byDeadline.set(key, [...(byDeadline.get(key) ?? []), matchup]);
      }
      for (const [deadline, due] of byDeadline)
        await this.send(
          channelId,
          reminderPost({
            tournament: tournament.name,
            round: round.name,
            deadline: new Date(deadline),
            matches: await this.postMatches(due, teams),
            url: this.url(tournament, "schedule"),
          }),
        );
    }
  }

  private async postRound(
    tournament: HostedTournament,
    again: boolean,
    now = new Date(),
  ): Promise<boolean | null> {
    const channelId = this.channelOf(tournament, "roundsChannelId");
    const index = tournament.currentRoundIndex;
    const round = tournament.rounds[index];
    if (!channelId || !round || tournament.completed) return null;

    const matchups = (
      await this.matchupRepo.findForRoundPost(
        this.shownStages(tournament),
        round._id,
      )
    ).filter(({ side1, side2 }) => side1.team && side2.team);
    if (!matchups.length) return null;

    const lead = reminderLead(tournament.rounds, index, tournament.seasonStart);
    for (const matchup of matchups) {
      const deadline = matchDeadline(matchup, round);
      if (this.stateOf(matchup) === "open" && reminderDue(deadline, lead, now))
        await this.matchupRepo.claimReminder(matchup._id, deadline!);
    }

    const teams = await this.teamsOf(matchups);
    const groups: PostGroup[] = [];
    for (const stage of tournament.stages) {
      const inStage = matchups.filter(
        (matchup) => String(matchup.stage) === stage._id.toString(),
      );
      if (inStage.length)
        groups.push({
          name: stage.name,
          matches: await this.postMatches(inStage, teams),
        });
    }
    return this.send(
      channelId,
      roundPost({
        tournament: tournament.name,
        round: round.name,
        deadline: round.matchDeadline ?? null,
        groups,
        url: this.url(tournament, "schedule"),
        again,
        now,
      }),
    );
  }

  private async postMatches(
    matchups: readonly PostMatchup[],
    teams: ReadonlyMap<string, PopulatedTeam>,
  ): Promise<PostMatch[]> {
    const tags = await this.tags.tagsFor(
      matchups
        .filter((matchup) => this.stateOf(matchup) === "open")
        .flatMap((matchup) =>
          this.sidesOf(matchup, teams).map((team) => team?.primaryCoach?.auth0Id),
        ),
    );
    return matchups.map((matchup) => {
      const [side1, side2] = this.sidesOf(matchup, teams).map((team) => ({
        name: team?.teamName ?? "Unknown Team",
        tag: tags.get(team?.primaryCoach?.auth0Id ?? ""),
        dropped: team?.status === "dropped",
      }));
      return {
        side1,
        side2,
        state: this.stateOf(matchup),
        ...(matchup.winner
          ? {
              score: {
                side1: matchup.side1.score ?? 0,
                side2: matchup.side2.score ?? 0,
              },
            }
          : {}),
        deadline: matchup.deadline ?? null,
      };
    });
  }

  private stateOf(matchup: PostMatchup): PostMatch["state"] {
    if (matchup.winner || matchup.advances) return "done";
    return matchup.report?.submittedAt ? "reported" : "open";
  }

  private sidesOf(
    matchup: PostMatchup,
    teams: ReadonlyMap<string, PopulatedTeam>,
  ) {
    return [matchup.side1, matchup.side2].map(({ team }) =>
      teams.get(String(team)),
    );
  }

  private async teamsOf(matchups: readonly PostMatchup[]) {
    const ids = matchups.flatMap(({ side1, side2 }) => [
      String(side1.team),
      String(side2.team),
    ]);
    const teams = await this.teamRepo.findManyByIds([...new Set(ids)]);
    return new Map(teams.map((team) => [team._id.toString(), team]));
  }

  private shownStages(tournament: HostedTournament) {
    return tournament.stages
      .filter((stage) => stage.public !== false)
      .map((stage) => stage._id);
  }

  private isShown(tournament: HostedTournament, stageId: unknown): boolean {
    return this.shownStages(tournament).some(
      (shown) => shown.toString() === String(stageId),
    );
  }

  private channelOf(
    tournament: HostedTournament,
    key: ChannelKey,
  ): string | null {
    const settings = tournament.discordSettings;
    return (settings?.guildId && settings[key]) || null;
  }

  private url(tournament: HostedTournament, page: string): string {
    return clientUrl(
      this.config,
      `/leagues/${tournament.leagueSlug}/tournaments/${tournament.slug}/${page}`,
    );
  }

  private async send(channelId: string, messages: string[]): Promise<boolean> {
    for (const content of messages)
      if (!(await this.discord.sendMessage(channelId, { content }))) return false;
    return true;
  }

  private async quietly(
    what: string,
    tournamentId: string,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.warn(
        `Failed to post ${what} for tournament ${tournamentId}`,
        error,
      );
    }
  }
}
