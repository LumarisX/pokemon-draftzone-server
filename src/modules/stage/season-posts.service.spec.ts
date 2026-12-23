import { Types } from "mongoose";
import { SeasonPostsService } from "./season-posts.service";

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-01-10T00:00:00Z");
const inHours = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

function team(name: string, overrides: object = {}) {
  return {
    _id: new Types.ObjectId(),
    teamName: name,
    status: "approved",
    primaryCoach: { auth0Id: name },
    ...overrides,
  };
}

function build(options: { deadline?: Date; discordSettings?: object } = {}) {
  const [reds, unown] = [team("Reds"), team("Unown")];
  const shown = { _id: new Types.ObjectId(), name: "Season", public: true };
  const hidden = { _id: new Types.ObjectId(), name: "Secret", public: false };
  const round = {
    _id: new Types.ObjectId(),
    name: "Round 1",
    matchDeadline: options.deadline ?? inHours(12),
  };
  const tournament = {
    id: "t1",
    name: "Cup",
    slug: "cup",
    leagueSlug: "league",
    owner: "owner",
    staff: [],
    completed: false,
    stages: [shown, hidden],
    rounds: [round],
    currentRoundIndex: 0,
    discordSettings: options.discordSettings ?? {
      guildId: "g",
      resultsChannelId: "results",
      tradesChannelId: "trades",
      roundsChannelId: "rounds",
    },
  };
  const matchup = {
    _id: new Types.ObjectId(),
    slug: "m1",
    stage: shown._id,
    round: round._id,
    results: [] as object[],
    side1: { team: reds._id as unknown, score: undefined as number | undefined },
    side2: { team: unown._id as unknown, score: undefined as number | undefined },
    winner: undefined as string | undefined,
  };
  const claimed = new Set<string>();
  const matchupRepo = {
    findBySlugPopulated: jest.fn(async () => ({
      ...matchup,
      side1: { ...matchup.side1, team: reds },
      side2: { ...matchup.side2, team: unown },
    })),
    findForRoundPost: jest.fn(async () => [matchup]),
    findOpenDueBetween: jest.fn(async () => [matchup]),
    claimReminder: jest.fn(async (id: unknown, deadline: Date) => {
      const key = `${id}${deadline.getTime()}`;
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    }),
  };
  const draftRepo = { findAllByTournament: jest.fn(async () => [] as object[]) };
  const discord = {
    isEnabled: jest.fn(() => true),
    sendMessage: jest.fn(async (_id: string, _message: any) => true),
  };
  const service = new SeasonPostsService(
    {
      findById: jest.fn(async () => tournament),
      findBySlug: jest.fn(async () => tournament),
      findRoundPostIds: jest.fn(async () => ["t1"]),
    } as never,
    matchupRepo as never,
    { findManyByIds: jest.fn(async () => [reds, unown]) } as never,
    draftRepo as never,
    discord as never,
    {
      tagsFor: jest.fn(
        async (ids: string[]) => new Map(ids.map((id) => [id, `tag ${id}`])),
      ),
    } as never,
    { get: () => "https://x.test/" } as never,
  );
  return { service, tournament, matchup, matchupRepo, discord, draftRepo, hidden, reds, unown, round };
}

describe("SeasonPostsService", () => {
  it("reminds each match once, and again when its deadline moves", async () => {
    const { service, discord, round } = build();
    await service.remindDue(NOW);
    await service.remindDue(NOW);
    expect(discord.sendMessage).toHaveBeenCalledTimes(1);
    expect(discord.sendMessage.mock.calls[0][1].content).toContain("tag Reds");

    round.matchDeadline = inHours(20);
    await service.remindDue(NOW);
    expect(discord.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("claims nothing while the bot is offline", async () => {
    const { service, discord, matchupRepo } = build();
    discord.isEnabled.mockReturnValue(false);
    await service.remindDue(NOW);
    expect(matchupRepo.claimReminder).not.toHaveBeenCalled();
  });

  it("doesn't remind anyone in a match with a dropped team", async () => {
    const { service, discord, unown } = build();
    unown.status = "dropped";
    await service.remindDue(NOW);
    expect(discord.sendMessage).not.toHaveBeenCalled();
  });

  it("skips the reminder when the round post already went out inside its lead", async () => {
    const { service, discord, round } = build({
      deadline: new Date(Date.now() + 12 * HOUR),
    });
    await service.postRoundStart({ tournamentId: "t1", roundId: String(round._id) });
    await service.remindDue(new Date());
    expect(discord.sendMessage).toHaveBeenCalledTimes(1);
    expect(discord.sendMessage.mock.calls[0][0]).toBe("rounds");
  });

  it("doesn't announce a round that is no longer live", async () => {
    const { service, discord, tournament, round } = build();
    tournament.currentRoundIndex = -1;
    await service.postRoundStart({ tournamentId: "t1", roundId: String(round._id) });
    expect(discord.sendMessage).not.toHaveBeenCalled();
  });

  it("posts a result, but not one from a hidden stage", async () => {
    const { service, discord, matchup, hidden } = build();
    Object.assign(matchup, { winner: "side1" });
    matchup.side1.score = 2;
    matchup.side2.score = 1;
    matchup.results = [{ replay: "https://replay.test/a" }];
    const event = { tournamentId: "t1", matchupSlug: "m1", corrected: false };
    await service.postResult(event);
    const [channel, message] = discord.sendMessage.mock.calls[0];
    expect(channel).toBe("results");
    expect(message.embeds[0].data).toMatchObject({
      title: "Reds 2 – 1 Unown",
      url: "https://x.test/leagues/league/tournaments/cup/matchups/m1",
      description: "Round 1\nReplays: [Game 1](https://replay.test/a)",
    });

    matchup.stage = hidden._id;
    await service.postResult(event);
    expect(discord.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("posts what each side gets in a trade", async () => {
    const { service, discord, reds, unown } = build();
    const side = (id: Types.ObjectId | undefined, pokemon: string) =>
      ({ team: id, pokemon: [{ id: pokemon }] }) as never;
    await service.postTrade({
      tournamentId: "t1",
      roundIndex: 0,
      trade: { side1: side(reds._id, "kyurem"), side2: side(unown._id, "pikachu") },
    });
    expect(discord.sendMessage.mock.calls[0][1].embeds[0].data.fields).toEqual([
      { name: "Reds gets", value: "Pikachu", inline: true },
      { name: "Unown gets", value: "Kyurem", inline: true },
    ]);
  });

  it("posts a free agent pickup from the team's side only", async () => {
    const { service, discord, reds } = build();
    await service.postTrade({
      tournamentId: "t1",
      roundIndex: 0,
      trade: {
        side1: { pokemon: [{ id: "pikachu" }] } as never,
        side2: { team: reds._id, pokemon: [] } as never,
      },
    });
    const embed = discord.sendMessage.mock.calls[0][1].embeds[0].data;
    expect(embed.title).toBe("Free Agent Move");
    expect(embed.fields).toEqual([
      { name: "Reds adds", value: "Pikachu", inline: true },
    ]);
  });

  it("posts nothing about rosters that aren't public yet", async () => {
    const { service, discord, draftRepo, reds, unown } = build();
    const poolId = new Types.ObjectId();
    Object.assign(reds, { draftId: poolId });
    draftRepo.findAllByTournament.mockResolvedValue([
      { _id: poolId, picksVisibleTo: "ownTeam", status: "IN_PROGRESS" },
    ]);
    await service.postTrade({
      tournamentId: "t1",
      roundIndex: 0,
      trade: {
        side1: { team: reds._id, pokemon: [] } as never,
        side2: { team: unown._id, pokemon: [] } as never,
      },
    });
    expect(discord.sendMessage).not.toHaveBeenCalled();
  });

  it("lets only organizers post again, and says why it can't", async () => {
    const { service, tournament, discord } = build();
    await expect(service.postRoundAgain("league", "cup", "stranger")).rejects.toThrow();
    await expect(service.postRoundAgain("league", "cup", "owner")).resolves.toEqual({
      delivered: true,
    });
    expect(discord.sendMessage.mock.calls[0][1].content).toContain("Matches for");
    tournament.currentRoundIndex = -1;
    await expect(
      service.postRoundAgain("league", "cup", "owner"),
    ).rejects.toMatchObject({ details: { reason: "No round has started yet." } });
  });

  it("stays quiet without a linked server or a channel", async () => {
    const { service, discord, round } = build({
      discordSettings: { roundsChannelId: "rounds" },
    });
    await service.remindDue(NOW);
    await service.postRoundStart({ tournamentId: "t1", roundId: String(round._id) });
    expect(discord.sendMessage).not.toHaveBeenCalled();
  });
});
