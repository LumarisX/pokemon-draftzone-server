jest.mock("agenda", () => ({}));

import { ErrorCodes } from "@core/pdz-error-codes";
import { AgendaService } from "@modules/agenda/agenda.service";
import { tierId } from "../tier-list/tier-list.test-ids";
import { DiscordService } from "@modules/discord/discord.service";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  DraftCount,
  Tier,
  TierList,
  TierListPokemon,
} from "@modules/tier-list/tier-list.domain";
import mongoose, { ClientSession, Connection, Types } from "mongoose";
import { DraftEngineService } from "./draft-engine.service";
import { draftClockRules } from "./domain/draft-clock";
import { DraftEventsService } from "./draft-events.service";
import { TeamRepository } from "../team/team.repository";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { DiscordTagService } from "@modules/user/discord-tag.service";
import { SiteStatusService } from "@modules/site-status/site-status.service";

const draftsById = new Map<
  string,
  { counter: number; status: string; orderDrawnAt?: Date | null }
>();

function buildFakeDraftModel() {
  return {
    findOneAndUpdate: jest.fn((filter: { _id: Types.ObjectId }) => {
      const draft = draftsById.get(filter._id.toString());
      const state: {
        counter: number;
        status: string;
        orderDrawnAt?: Date | null;
      } | null = draft
        ? {
            counter: draft.counter,
            status: draft.status,
            orderDrawnAt: draft.orderDrawnAt,
          }
        : null;
      return { lean: () => ({ exec: async () => state }) };
    }),
    updateOne: jest.fn(() => ({ exec: async () => undefined })),
    find: jest.fn(() => ({
      session: () => ({
        lean: () => ({
          exec: async () =>
            [...draftsById.values()].map(({ status }) => ({ status })),
        }),
      }),
    })),
  };
}

function buildFakeSession(): jest.Mocked<ClientSession> {
  return {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
    endSession: jest.fn(),
  } as unknown as jest.Mocked<ClientSession>;
}

function buildTierList(
  overrides: Partial<ConstructorParameters<typeof TierList>[0]> = {},
) {
  return new TierList({
    id: "tierlist-1",
    slug: "tierlist1",
    name: "Spring Tier List",
    createdBy: "auth0|owner",
    owner: overrides.createdBy ?? "auth0|owner",
    pokemon: new Map([
      ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
      ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
    ]),
    tiers: [
      new Tier({ id: tierId("S"), name: "S", cost: 10 }),
      new Tier({ id: tierId("A"), name: "A", cost: 5 }),
    ],
    banned: { moves: [], abilities: [] },
    format: "Singles",
    ruleset: "Gen9 NatDex",
    visibility: "public",
    ...overrides,
  });
}

function buildTournament(overrides: Record<string, unknown> = {}) {
  const tierList =
    (overrides.tierList as TierList | undefined) ?? buildTierList();
  return {
    id: "tournament-1",
    slug: "spring-cup",
    leagueSlug: "spring-league",
    phase: "drafting",
    tierList,
    draftCount: new DraftCount({ min: 1, max: 1 }),
    pointTotal: undefined,
    tierRequirements: [],
    draftClock: draftClockRules(undefined),
    ...overrides,
  } as any;
}

function buildTeam(overrides: Record<string, unknown> = {}) {
  const team: any = {
    _id: new Types.ObjectId(),
    teamName: "Team Rocket",
    coach: {
      _id: new Types.ObjectId(),
      auth0Id: "auth0|ash",
      discordName: "ash#1234",
    },
    pickLog: [],
    picks: [],
    skipCount: 0,
    save: jest.fn().mockResolvedValue(undefined),
    toObject: jest.fn(),
    ...overrides,
  };
  team.primaryCoach = overrides.primaryCoach ?? team.coach;
  team.coaches = overrides.coaches ?? (team.primaryCoach ? [team.primaryCoach] : []);
  team.toObject.mockImplementation(() => ({ ...team }));
  team.populate = jest.fn().mockResolvedValue(team);
  return team;
}

function buildDraft(overrides: Record<string, unknown> = {}) {
  const draft: any = {
    _id: new Types.ObjectId(),
    slug: "spring-draft",
    name: "Spring Draft",
    status: "IN_PROGRESS",
    sequentialTurns: true,
    orderProgression: "snake",
    useRandomSeeding: false,
    counter: 0,
    teams: [],
    timerLength: 120,
    save: jest.fn().mockResolvedValue(undefined),
    toObject: jest.fn(),
    ...overrides,
  };
  draft.toObject.mockImplementation(() => ({ ...draft }));
  draftsById.set(draft._id.toString(), draft);
  return draft;
}

describe("DraftEngineService", () => {
  let teamRepo: jest.Mocked<TeamRepository>;
  let discordService: jest.Mocked<DiscordService>;
  let draftEvents: jest.Mocked<DraftEventsService>;
  let agendaService: jest.Mocked<AgendaService>;
  let configService: jest.Mocked<ConfigService>;
  let engine: DraftEngineService;
  let fakeSession: jest.Mocked<ClientSession>;
  let fakeConnection: jest.Mocked<Connection>;
  let fakeDraftModel: ReturnType<typeof buildFakeDraftModel>;
  let tournamentRepo: jest.Mocked<HostedTournamentRepository>;
  let logWriter: jest.Mocked<TournamentLogWriter>;
  let tagTable: Map<string, string>;
  let discordTags: jest.Mocked<DiscordTagService>;
  let siteStatus: { pauses: jest.Mock };

  beforeEach(() => {
    draftsById.clear();
    siteStatus = { pauses: jest.fn().mockReturnValue([]) };
    tagTable = new Map([["auth0|ash", "Ash"]]);
    discordTags = {
      tagOf: jest.fn(async (id?: string | null) => (id ? (tagTable.get(id) ?? null) : null)),
      tagsFor: jest.fn(
        async (ids: ReadonlyArray<string | null | undefined>) =>
          new Map(
            ids.flatMap((id) => {
              const tag = id ? tagTable.get(id) : undefined;
              return id && tag ? [[id, tag] as [string, string]] : [];
            }),
          ),
      ),
    } as unknown as jest.Mocked<DiscordTagService>;
    tournamentRepo = {
      advancePhase: jest.fn().mockResolvedValue(true),
    } as unknown as jest.Mocked<HostedTournamentRepository>;
    teamRepo = {
      findByIdOrNull: jest.fn(),
      isPokemonTakenInDraft: jest.fn().mockResolvedValue(false),
      setClockTimezone: jest.fn().mockResolvedValue(undefined),
      setBankSeconds: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TeamRepository>;
    discordService = {
      mention: jest.fn().mockReturnValue(null),
      sendMessage: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<DiscordService>;
    draftEvents = {
      emitDraftAdded: jest.fn(),
      emitDraftCounter: jest.fn(),
      emitDraftPickUpdated: jest.fn(),
      emitDraftCompleted: jest.fn(),
      emitDraftSkip: jest.fn(),
      emitDraftStatus: jest.fn(),
      emitDraftOrder: jest.fn(),
    } as unknown as jest.Mocked<DraftEventsService>;
    agendaService = {
      cancelSkipPick: jest.fn().mockResolvedValue(undefined),
      resumeSkipPick: jest.fn().mockResolvedValue(undefined),
      syncOrderReveal: jest.fn().mockResolvedValue(undefined),
      cancelOrderReveal: jest.fn().mockResolvedValue(0),
    } as unknown as jest.Mocked<AgendaService>;
    logWriter = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<TournamentLogWriter>;
    fakeDraftModel = buildFakeDraftModel();
    fakeConnection = {
      startSession: jest.fn(),
      model: jest.fn(() => fakeDraftModel),
    } as unknown as jest.Mocked<Connection>;
    configService = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as jest.Mocked<ConfigService>;
    engine = new DraftEngineService(
      fakeConnection,
      teamRepo,
      discordService,
      draftEvents,
      agendaService,
      configService,
      tournamentRepo,
      logWriter,
      discordTags,
      siteStatus as unknown as SiteStatusService,
    );

    fakeSession = buildFakeSession();
    fakeConnection.startSession.mockResolvedValue(fakeSession);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("draftPokemon validation", () => {
    it("throws when the team isn't part of the draft", async () => {
      const tournament = buildTournament();
      const team = buildTeam();
      const draft = buildDraft({ teams: [] });

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" }),
      ).rejects.toThrow("Team not found in draft.");
      expect(fakeSession.abortTransaction).toHaveBeenCalled();
    });

    it("throws when it isn't this team's turn", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [teamA, teamB], counter: 0 });

      await expect(
        engine.draftPokemon(tournament, draft, teamB, { pokemonId: "pikachu" }),
      ).rejects.toThrow("It is not this team's turn to draft.");
    });

    it("throws with the specific reason when the pick is invalid", async () => {
      const team = buildTeam();
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [team] });

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "" }),
      ).rejects.toThrow("Invalid Pokemon ID");
    });

    it("rolls back the transaction it created on failure", async () => {
      const team = buildTeam();
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [] });

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" }),
      ).rejects.toThrow();

      expect(fakeSession.abortTransaction).toHaveBeenCalledTimes(1);
      expect(fakeSession.commitTransaction).not.toHaveBeenCalled();
      expect(fakeSession.endSession).toHaveBeenCalledTimes(1);
    });

    it("doesn't manage the transaction itself when a session is passed in", async () => {
      const team = buildTeam();
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [] });
      const externalSession = buildFakeSession();

      await expect(
        engine.draftPokemon(
          tournament,
          draft,
          team,
          { pokemonId: "pikachu" },
          externalSession,
        ),
      ).rejects.toThrow();

      expect(externalSession.abortTransaction).not.toHaveBeenCalled();
      expect(externalSession.endSession).not.toHaveBeenCalled();
      expect(fakeConnection.startSession).not.toHaveBeenCalled();
    });
  });

  describe("draftPokemon under concurrency", () => {
    function readyToPick() {
      const team = buildTeam();
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });
      return { team, tournament, draft };
    }

    it("records the co-coach who picked, not the primary coach", async () => {
      const { team, tournament, draft } = readyToPick();
      const coCoach = { _id: new Types.ObjectId(), auth0Id: "auth0|co-coach" };
      team.coaches = [team.primaryCoach, coCoach];

      await engine.draftPokemon(
        tournament,
        draft,
        team,
        { pokemonId: "pikachu" },
        undefined,
        false,
        "auth0|co-coach",
      );

      expect(team.pickLog[0].picker).toBe(coCoach._id);
    });

    it("falls back to the primary coach when the picker has no seat", async () => {
      const { team, tournament, draft } = readyToPick();

      await engine.draftPokemon(
        tournament,
        draft,
        team,
        { pokemonId: "pikachu" },
        undefined,
        true,
        "auth0|organizer",
      );

      expect(team.pickLog[0].picker).toBe(team.primaryCoach._id);
    });

    it("claims the draft inside the transaction before writing the pick", async () => {
      const { team, tournament, draft } = readyToPick();

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(fakeDraftModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: draft._id },
        { $inc: { pickVersion: 1 } },
        expect.objectContaining({ session: fakeSession }),
      );
      expect(teamRepo.isPokemonTakenInDraft).toHaveBeenCalledWith(
        draft._id,
        "pikachu",
        fakeSession,
      );
    });

    it("refuses a Pokemon another team drafted after this request loaded the draft", async () => {
      const { team, tournament, draft } = readyToPick();
      teamRepo.isPokemonTakenInDraft.mockResolvedValue(true);

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" }),
      ).rejects.toMatchObject({ code: "DR-003" });
      expect(team.save).not.toHaveBeenCalled();
      expect(fakeSession.abortTransaction).toHaveBeenCalled();
    });

    it("refuses a pick made against a turn counter that has since moved", async () => {
      const { team, tournament, draft } = readyToPick();
      fakeDraftModel.findOneAndUpdate.mockReturnValueOnce({
        lean: () => ({
          exec: async () => ({ counter: 1, status: "IN_PROGRESS" }),
        }),
      });

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" }),
      ).rejects.toMatchObject({ code: "DR-013" });
      expect(team.save).not.toHaveBeenCalled();
    });

    it("lets an organizer override ignore a moved turn counter", async () => {
      const { team, tournament, draft } = readyToPick();
      fakeDraftModel.findOneAndUpdate.mockReturnValueOnce({
        lean: () => ({
          exec: async () => ({ counter: 1, status: "IN_PROGRESS" }),
        }),
      });

      await engine.draftPokemon(
        tournament,
        draft,
        team,
        { pokemonId: "pikachu" },
        undefined,
        true,
      );

      expect(team.save).toHaveBeenCalled();
    });

    it("still succeeds when scheduling the next timer fails after the pick committed", async () => {
      const { team, tournament, draft } = readyToPick();
      agendaService.resumeSkipPick.mockRejectedValue(new Error("agenda down"));
      jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" }),
      ).resolves.toBeUndefined();

      expect(fakeSession.commitTransaction).toHaveBeenCalled();
      expect(fakeSession.abortTransaction).not.toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).toHaveBeenCalled();
      expect(draftEvents.emitDraftAdded).toHaveBeenCalled();
    });

    it("answers a write conflict with a retryable draft-changed error", async () => {
      const { team, tournament, draft } = readyToPick();
      team.save.mockRejectedValueOnce(
        Object.assign(new Error("WriteConflict"), { code: 112 }),
      );

      await expect(
        engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" }),
      ).rejects.toMatchObject({ code: "DR-013" });
      expect(fakeSession.abortTransaction).toHaveBeenCalled();
    });
  });

  describe("draftPokemon success", () => {
    it("appends the pick to pickLog and persists the team", async () => {
      const tierList = buildTierList();
      const team = buildTeam();
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(team.pickLog).toHaveLength(1);
      expect(team.pickLog[0].pokemon.id).toBe("pikachu");
      expect(team.save).toHaveBeenCalled();
      expect(fakeSession.commitTransaction).toHaveBeenCalled();
    });

    it("keeps a sniped Pokemon in other teams' queues and counts the snipe", async () => {
      const tierList = buildTierList();
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const teamC = buildTeam({
        teamName: "C",
        picks: [[{ pokemonId: "pikachu" }, { pokemonId: "charizard" }]],
      });
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [teamA, teamB, teamC] });

      await engine.draftPokemon(tournament, draft, teamA, {
        pokemonId: "pikachu",
      });

      expect(teamC.picks[0]).toEqual([
        { pokemonId: "pikachu" },
        { pokemonId: "charizard" },
      ]);
      expect(teamC.save).not.toHaveBeenCalled();
      expect(teamA.pickLog[0].snipes).toBe(1);
      expect(fakeDraftModel.updateOne).toHaveBeenCalledWith(
        { _id: draft._id },
        { $inc: { snipeCount: 1 } },
        expect.anything(),
      );
    });

    it("leaves other teams' queued picks alone when duplicates are allowed", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const teamC = buildTeam({
        teamName: "C",
        picks: [[{ pokemonId: "pikachu" }]],
      });
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [teamA, teamB, teamC],
        allowDuplicates: true,
      });

      await engine.draftPokemon(tournament, draft, teamA, {
        pokemonId: "pikachu",
      });

      expect(teamC.picks[0]).toEqual([{ pokemonId: "pikachu" }]);
      expect(teamRepo.isPokemonTakenInDraft).not.toHaveBeenCalled();
    });

    it("keeps a blind draft's picks out of Discord and tags the event with the picking team", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [team],
        channelId: "channel-1",
        picksVisibleTo: "ownTeam",
      });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      const announcements = discordService.sendMessage.mock.calls.filter(
        ([, payload]) => "embeds" in (payload as object),
      );
      expect(announcements).toEqual([]);
      expect(draftEvents.emitDraftAdded).toHaveBeenCalledWith(
        expect.objectContaining({
          audience: expect.objectContaining({
            blindTeamId: team._id.toString(),
          }),
        }),
      );
    });

    it("emits a draft.added event with the pick/team summary", async () => {
      const tierList = buildTierList();
      const team = buildTeam();
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(draftEvents.emitDraftAdded).toHaveBeenCalledWith(
        expect.objectContaining({
          tournamentSlug: "spring-cup",
          poolSlug: "spring-draft",
          pick: expect.objectContaining({
            pokemon: expect.objectContaining({
              id: "pikachu",
              name: "Pikachu",
              tier: "S",
              cost: 10,
            }),
          }),
        }),
      );
    });

    it("doesn't send a Discord message when the draft has no channelId", async () => {
      const tierList = buildTierList();
      const team = buildTeam();
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], channelId: undefined });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(discordService.sendMessage).not.toHaveBeenCalled();
    });

    it("sends a Discord announcement when the draft has a channelId", async () => {
      const tierList = buildTierList();
      const team = buildTeam();
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], channelId: "channel-1" });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({
          content: expect.stringContaining("Pikachu was drafted"),
        }),
      );
    });

    it("names the team, not the coach's Discord account", async () => {
      tagTable.set("auth0|ash", "<@123456789012345678>");
      const tierList = buildTierList();
      const team = buildTeam();
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], channelId: "channel-1" });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({
          content: `Pikachu was drafted by ${team.teamName}.`,
        }),
      );
    });

    it("links the pick embed to this draft's own league, tournament, and draft", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        leagueSlug: "spring-league",
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], channelId: "channel-1" });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      const [, payload] = discordService.sendMessage.mock.calls[0];
      expect(payload.embeds?.[0].data.url).toBe(
        "https://pokemondraftzone.com/leagues/spring-league/tournaments/spring-cup/pools/spring-draft/draft",
      );
    });

    it("points embed links at CLIENT_URL when one is configured", async () => {
      configService.get.mockReturnValue("http://localhost:4200/");
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], channelId: "channel-1" });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      const [, payload] = discordService.sendMessage.mock.calls[0];
      expect(payload.embeds?.[0].data.url).toBe(
        "http://localhost:4200/leagues/spring-league/tournaments/spring-cup/pools/spring-draft/draft",
      );
    });

    it("completes the draft once the last required pick is made", async () => {
      const tierList = buildTierList();
      const team = buildTeam();
      const tournament = buildTournament({ tierList });
      const draft = buildDraft({ teams: [team], counter: 0 });

      await engine.draftPokemon(tournament, draft, team, {
        pokemonId: "pikachu",
      });

      expect(draft.status).toBe("COMPLETED");
      expect(draftEvents.emitDraftCompleted).toHaveBeenCalledWith(
        expect.objectContaining({
          tournamentSlug: "spring-cup",
          poolSlug: "spring-draft",
        }),
      );
      expect(agendaService.cancelSkipPick).toHaveBeenCalled();
    });
  });

  describe("autoDraftFromQueueIfOnClock", () => {
    it("drafts the team's queued pick when it's already their turn", async () => {
      const tierList = buildTierList();
      const team = buildTeam({ picks: [[{ pokemonId: "pikachu" }]] });
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], counter: 0 });

      await engine.autoDraftFromQueueIfOnClock(tournament, draft, team);

      expect(team.pickLog).toHaveLength(1);
      expect(team.pickLog[0].pokemon.id).toBe("pikachu");
      expect(team.picks).toEqual([]);
    });

    it("does nothing when it isn't this team's turn", async () => {
      const tierList = buildTierList();
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({
        teamName: "B",
        picks: [[{ pokemonId: "charizard" }]],
      });
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [teamA, teamB], counter: 0 });

      await engine.autoDraftFromQueueIfOnClock(tournament, draft, teamB);

      expect(teamB.pickLog).toHaveLength(0);
      expect(teamB.picks).toEqual([[{ pokemonId: "charizard" }]]);
    });

    it("does nothing when the team has no queued picks", async () => {
      const tierList = buildTierList();
      const team = buildTeam({ picks: [] });
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], counter: 0 });

      await engine.autoDraftFromQueueIfOnClock(tournament, draft, team);

      expect(team.pickLog).toHaveLength(0);
      expect(team.save).not.toHaveBeenCalled();
    });

    it("does nothing when turns aren't sequential", async () => {
      const tierList = buildTierList();
      const team = buildTeam({ picks: [[{ pokemonId: "pikachu" }]] });
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [team],
        counter: 0,
        sequentialTurns: false,
      });

      await engine.autoDraftFromQueueIfOnClock(tournament, draft, team);

      expect(team.pickLog).toHaveLength(0);
    });
  });

  describe("undraftPokemon", () => {
    it("refuses a coach removal when the draft doesn't allow removals", async () => {
      const tournament = buildTournament();
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const draft = buildDraft({
        teams: [team],
        sequentialTurns: true,
        allowRemovals: false,
      });

      await expect(
        engine.undraftPokemon(tournament, draft, team, "pikachu"),
      ).rejects.toThrow("Draft does not allow removals.");
    });

    it("lets an organizer remove a pick even when removals are off", async () => {
      const tournament = buildTournament();
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const draft = buildDraft({
        teams: [team],
        sequentialTurns: true,
        allowRemovals: false,
      });

      await engine.undraftPokemon(tournament, draft, team, "pikachu", true);

      expect(team.pickLog).toHaveLength(0);
      expect(team.save).toHaveBeenCalled();
    });

    it("broadcasts the cleared slot so open boards re-sync", async () => {
      const tournament = buildTournament();
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const draft = buildDraft({ teams: [team], allowRemovals: true });

      await engine.undraftPokemon(tournament, draft, team, "pikachu", true);

      const [event] = draftEvents.emitDraftPickUpdated.mock.calls[0];
      expect(event).toMatchObject({
        round: 0,
        previous: expect.objectContaining({ id: "pikachu" }),
        team: expect.objectContaining({ draft: [] }),
      });
      expect(event.pokemon).toBeUndefined();
    });

    it("announces an organizer removal in the draft channel", async () => {
      const tournament = buildTournament();
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const draft = buildDraft({
        teams: [team],
        allowRemovals: true,
        channelId: "channel-1",
      });

      await engine.undraftPokemon(tournament, draft, team, "pikachu", true);

      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({
          content: expect.stringContaining("An organizer updated"),
        }),
      );
    });

    it("stays out of the draft channel when a coach removes their own pick", async () => {
      const tournament = buildTournament();
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const draft = buildDraft({
        teams: [team],
        allowRemovals: true,
        channelId: "channel-1",
        skipTime: new Date(Date.now() + 60_000),
      });

      await engine.undraftPokemon(tournament, draft, team, "pikachu");

      expect(discordService.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe("setPickAtRound", () => {
    const threeMonTierList = () =>
      buildTierList({
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
          ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
          ["blastoise", new TierListPokemon({ name: "Blastoise", tierId: tierId("A") })],
        ]),
      });

    it("appends when the round is the team's next open slot", async () => {
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [team] });

      await engine.setPickAtRound(tournament, draft, team, 1, {
        pokemonId: "charizard",
      });

      expect(team.pickLog.map((p: any) => p.pokemon.id)).toEqual([
        "pikachu",
        "charizard",
      ]);
      expect(team.save).toHaveBeenCalled();
    });

    it("replaces an earlier round in place without shifting later rounds", async () => {
      const team = buildTeam({
        pickLog: [
          { pokemon: { id: "pikachu" } },
          { pokemon: { id: "charizard" } },
        ],
      });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [team] });

      await engine.setPickAtRound(tournament, draft, team, 0, {
        pokemonId: "blastoise",
      });

      expect(team.pickLog.map((p: any) => p.pokemon.id)).toEqual([
        "blastoise",
        "charizard",
      ]);
    });

    it("keeps the original picker and timestamp when replacing a round", async () => {
      const picker = new Types.ObjectId();
      const timestamp = new Date("2026-01-01T00:00:00Z");
      const team = buildTeam({
        pickLog: [{ pokemon: { id: "pikachu" }, picker, timestamp }],
      });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [team] });

      await engine.setPickAtRound(tournament, draft, team, 0, {
        pokemonId: "charizard",
      });

      expect(team.pickLog[0].picker).toBe(picker);
      expect(team.pickLog[0].timestamp).toBe(timestamp);
    });

    it("validates a replacement without counting the pick it replaces", async () => {
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });

      await engine.setPickAtRound(tournament, draft, team, 0, {
        pokemonId: "pikachu",
      });

      expect(team.pickLog.map((p: any) => p.pokemon.id)).toEqual(["pikachu"]);
    });

    it("lets an organizer put a team over the point total", async () => {
      const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
        pointTotal: 5,
      });
      const draft = buildDraft({ teams: [team] });

      await engine.setPickAtRound(tournament, draft, team, 1, {
        pokemonId: "pikachu",
      });

      expect(team.pickLog.map((p: any) => p.pokemon.id)).toEqual([
        "charizard",
        "pikachu",
      ]);
    });

    it("lets an organizer strand a tier requirement", async () => {
      const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
        tierRequirements: [{ tierName: "S", required: 1 }],
      });
      const draft = buildDraft({ teams: [team] });

      await engine.setPickAtRound(tournament, draft, team, 1, {
        pokemonId: "blastoise",
      });

      expect(team.pickLog.map((p: any) => p.pokemon.id)).toEqual([
        "charizard",
        "blastoise",
      ]);
    });

    it("restores the replaced pick when the new one is rejected", async () => {
      const rival = buildTeam({
        teamName: "Rival",
        pickLog: [{ pokemon: { id: "pikachu" } }],
      });
      const team = buildTeam({ pickLog: [{ pokemon: { id: "charizard" } }] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team, rival] });

      await expect(
        engine.setPickAtRound(tournament, draft, team, 0, {
          pokemonId: "pikachu",
        }),
      ).rejects.toThrow("already been drafted");

      expect(team.pickLog.map((p: any) => p.pokemon.id)).toEqual(["charizard"]);
      expect(team.save).not.toHaveBeenCalled();
    });

    it("refuses a Pokemon that is not on the tier list", async () => {
      const team = buildTeam({ pickLog: [] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });

      await expect(
        engine.setPickAtRound(tournament, draft, team, 0, {
          pokemonId: "mewtwo",
        }),
      ).rejects.toThrow("not on this tier list");
    });

    it("refuses a round that would leave a gap in the roster", async () => {
      const team = buildTeam({ pickLog: [] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [team] });

      await expect(
        engine.setPickAtRound(tournament, draft, team, 2, {
          pokemonId: "pikachu",
        }),
      ).rejects.toThrow("Cannot set round 3 before round 1 is filled.");
    });

    it("refuses a round past the end of the draft", async () => {
      const team = buildTeam({ pickLog: [] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });

      await expect(
        engine.setPickAtRound(tournament, draft, team, 2, {
          pokemonId: "pikachu",
        }),
      ).rejects.toThrow("Draft only has 2 rounds.");
    });

    it("refuses a Pokemon another team already drafted", async () => {
      const rival = buildTeam({
        teamName: "Rival",
        pickLog: [{ pokemon: { id: "blastoise" } }],
      });
      const team = buildTeam({ pickLog: [] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [team, rival] });

      await expect(
        engine.setPickAtRound(tournament, draft, team, 0, {
          pokemonId: "blastoise",
        }),
      ).rejects.toThrow("already been drafted");
    });

    it("advances the draft when the edit fills the turn on the clock", async () => {
      const onClock = buildTeam({ teamName: "On Clock", pickLog: [] });
      const next = buildTeam({ teamName: "Next Up", pickLog: [] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [onClock, next], counter: 0 });

      await engine.setPickAtRound(tournament, draft, onClock, 0, {
        pokemonId: "pikachu",
      });

      expect(draft.counter).toBe(1);
      expect(draftEvents.emitDraftCounter).toHaveBeenCalled();
    });

    it("leaves the counter alone when correcting an earlier round", async () => {
      const team = buildTeam({
        teamName: "On Clock",
        pickLog: [{ pokemon: { id: "pikachu" } }],
      });
      const next = buildTeam({ teamName: "Next Up", pickLog: [] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({
        teams: [team, next],
        counter: 0,
        skipTime: new Date(Date.now() + 60_000),
      });

      await engine.setPickAtRound(tournament, draft, team, 0, {
        pokemonId: "charizard",
      });

      expect(draft.counter).toBe(0);
      expect(draftEvents.emitDraftCounter).not.toHaveBeenCalled();
    });

    it("announces the edit in the draft channel", async () => {
      const team = buildTeam({ pickLog: [{ pokemon: { id: "pikachu" } }] });
      const tournament = buildTournament({
        tierList: threeMonTierList(),
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [team], channelId: "channel-1" });

      await engine.setPickAtRound(tournament, draft, team, 0, {
        pokemonId: "charizard",
      });

      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({
          content: expect.stringContaining("An organizer updated"),
        }),
      );
      expect(draftEvents.emitDraftPickUpdated).toHaveBeenCalledWith(
        expect.objectContaining({
          round: 0,
          pokemon: expect.objectContaining({ id: "charizard" }),
          previous: expect.objectContaining({ id: "pikachu" }),
        }),
      );
    });
  });

  describe("setCurrentPick", () => {
    it("moves the counter to the requested round and position", async () => {
      const first = buildTeam({ teamName: "First" });
      const second = buildTeam({ teamName: "Second" });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({ teams: [first, second], counter: 5 });

      await engine.setCurrentPick(tournament, draft, 1, 1);

      expect(draft.counter).toBe(3);
      expect(draft.save).toHaveBeenCalled();
      expect(draftEvents.emitDraftCounter).toHaveBeenCalledWith(
        expect.objectContaining({
          currentPick: expect.objectContaining({ round: 1, position: 1 }),
        }),
      );
    });

    it("restarts the clock while the draft is running", async () => {
      const team = buildTeam({ skipCount: 0 });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({
        teams: [team],
        counter: 3,
        timerLength: 120,
        status: "IN_PROGRESS",
      });

      await engine.setCurrentPick(tournament, draft, 1, 0);

      expect(draft.skipTime!.getTime()).toBeGreaterThan(Date.now());
      expect(draft.remainingTime).toBeUndefined();
      expect(agendaService.resumeSkipPick).toHaveBeenCalled();
    });

    it("banks a full turn instead of a deadline while paused", async () => {
      const team = buildTeam({ skipCount: 0 });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({
        teams: [team],
        counter: 3,
        timerLength: 120,
        status: "PAUSED",
      });

      await engine.setCurrentPick(tournament, draft, 1, 0);

      expect(draft.skipTime).toBeUndefined();
      expect(draft.remainingTime).toBe(120);
    });

    it("refuses when the draft moved since the organizer loaded it", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({ teams: [team], counter: 2 });
      fakeDraftModel.findOneAndUpdate.mockReturnValueOnce({
        lean: () => ({
          exec: async () => ({ counter: 3, status: "IN_PROGRESS" }),
        }),
      });

      await expect(
        engine.setCurrentPick(tournament, draft, 0, 0),
      ).rejects.toMatchObject({ code: "DR-013" });
      expect(draft.save).not.toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).not.toHaveBeenCalled();
    });

    it("schedules the new timer only after the change is committed", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({ teams: [team], counter: 2 });
      let committed = false;
      fakeSession.commitTransaction.mockImplementation(async () => {
        committed = true;
      });
      agendaService.resumeSkipPick.mockImplementation(async () => {
        expect(committed).toBe(true);
      });

      await engine.setCurrentPick(tournament, draft, 0, 0);

      expect(agendaService.resumeSkipPick).toHaveBeenCalled();
    });

    it("refuses a position past the last team", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({ teams: [team] });

      await expect(
        engine.setCurrentPick(tournament, draft, 0, 1),
      ).rejects.toThrow("Position must be between 1 and 1.");
    });

    it("refuses a round past the end of the draft", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team] });

      await expect(
        engine.setCurrentPick(tournament, draft, 2, 0),
      ).rejects.toThrow("Round must be between 1 and 2.");
    });
  });

  describe("pause hours", () => {
    const HOUR_MS = 3_600_000;
    const utcTime = (ms: number) => new Date(ms).toISOString().slice(11, 16);

    function pausedNow() {
      const now = Date.now();
      const start = Math.floor((now - HOUR_MS) / 60_000) * 60_000;
      const end = Math.floor((now + 2 * HOUR_MS) / 60_000) * 60_000;
      return {
        start,
        end,
        tournament: buildTournament({
          draftCount: new DraftCount({ min: 1, max: 4 }),
          draftClock: draftClockRules({
            pauseHours: {
              mode: "fixed",
              start: utcTime(start),
              end: utcTime(end),
              timezone: "UTC",
            },
          }),
        }),
      };
    }

    it("starts a turn opened during pause hours when they end", async () => {
      const { end, tournament } = pausedNow();
      const draft = buildDraft({ teams: [buildTeam()], timerLength: 120 });

      await engine.restartClock(tournament, draft);

      expect(draft.skipTime.getTime()).toBe(end + 120_000);
      expect(draft.turnPauses).toHaveLength(1);
      expect(draft.turnPauses[0].end.getTime()).toBe(end);
    });

    it("tells the coach when their clock starts", async () => {
      const { end, tournament } = pausedNow();
      const draft = buildDraft({
        teams: [buildTeam()],
        status: "PAUSED",
        channelId: "channel-1",
      });

      await engine.setDraftState(tournament, draft, "play");

      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({
          content: expect.stringContaining(
            `Your clock starts <t:${Math.floor(end / 1000)}:t>.`,
          ),
        }),
      );
    });

    it("keeps only active time when an organizer pauses", async () => {
      const now = Date.now();
      const draft = buildDraft({
        teams: [buildTeam()],
        skipTime: new Date(now + 3 * HOUR_MS),
        turnPauses: [
          { start: new Date(now - HOUR_MS), end: new Date(now + 2 * HOUR_MS) },
        ],
      });

      await engine.setDraftState(buildTournament(), draft, "pause");

      expect(draft.remainingTime).toBeGreaterThanOrEqual(3599);
      expect(draft.remainingTime).toBeLessThanOrEqual(3600);
      expect(draft.turnPauses).toEqual([]);
    });

    it("locks each coach's timezone when the draft starts", async () => {
      const team = buildTeam({
        primaryCoach: { _id: new Types.ObjectId(), timezone: "Asia/Tokyo" },
      });
      const locked = buildTeam({
        clockTimezone: "Europe/Paris",
        primaryCoach: { _id: new Types.ObjectId(), timezone: "Asia/Tokyo" },
      });
      const draft = buildDraft({
        teams: [team, locked],
        status: "PRE_DRAFT",
      });

      await engine.setDraftState(buildTournament(), draft, "play");

      expect(teamRepo.setClockTimezone).toHaveBeenCalledTimes(1);
      expect(teamRepo.setClockTimezone).toHaveBeenCalledWith(
        team._id,
        "Asia/Tokyo",
        fakeSession,
      );
      expect(locked.clockTimezone).toBe("Europe/Paris");
    });

    it("keeps the remaining time when an organizer moves the team's timezone", async () => {
      const team = buildTeam({ clockTimezone: "UTC" });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
        draftClock: draftClockRules({
          pauseHours: { mode: "per-coach", start: "00:00", end: "00:01" },
        }),
      });
      const draft = buildDraft({
        teams: [team],
        skipTime: new Date(Date.now() + 600_000),
        turnPauses: [],
      });

      await engine.setClockTimezone(tournament, draft, team, "Asia/Tokyo");

      expect(teamRepo.setClockTimezone).toHaveBeenCalledWith(
        team._id,
        "Asia/Tokyo",
        fakeSession,
      );
      expect(draft.skipTime.getTime() - Date.now()).toBeGreaterThan(590_000);
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(tournament, draft);
    });
  });

  describe("restartClock", () => {
    it("gives the team on the clock its full turn from now", async () => {
      const team = buildTeam({ skipCount: 1 });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({
        teams: [team],
        timerLength: 120,
        skipTime: new Date(Date.now() - 60_000),
        remainingTime: 30,
      });
      const before = Date.now();

      await engine.restartClock(tournament, draft);

      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(draft.skipTime.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
      expect(draft.remainingTime).toBeUndefined();
      expect(draft.save).toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(tournament, draft);
      expect(draftEvents.emitDraftCounter).toHaveBeenCalledWith(
        expect.objectContaining({ nextTeam: team._id.toString() }),
      );
    });

    it("shortens the turn by DRAFT_CLOCK_SCALE in development", async () => {
      configService.get.mockImplementation(((key: string) =>
        ({ NODE_ENV: "development", DRAFT_CLOCK_SCALE: "0.1" })[key]) as any);
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({ teams: [team], timerLength: 600 });
      const before = Date.now();

      await engine.restartClock(tournament, draft);

      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(draft.skipTime.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    });

    it("ignores DRAFT_CLOCK_SCALE outside development", async () => {
      configService.get.mockImplementation(((key: string) =>
        ({ NODE_ENV: "production", DRAFT_CLOCK_SCALE: "0.1" })[key]) as any);
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({ teams: [team], timerLength: 600 });
      const before = Date.now();

      await engine.restartClock(tournament, draft);

      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(before + 600_000);
    });

    it.each([
      ["paused", { status: "PAUSED" }],
      ["untimed", { noTimer: true }],
    ])("leaves a %s draft alone", async (_label, overrides) => {
      const tournament = buildTournament();
      const skipTime = new Date(Date.now() - 60_000);
      const draft = buildDraft({ teams: [buildTeam()], skipTime, ...overrides });

      await engine.restartClock(tournament, draft);

      expect(draft.skipTime).toBe(skipTime);
      expect(draft.save).not.toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).not.toHaveBeenCalled();
    });
  });

  describe("skipCurrentPick", () => {
    function onTheClock() {
      const team = buildTeam({ skipCount: 0 });
      teamRepo.findByIdOrNull.mockResolvedValue(team);
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const skipTime = new Date(Date.now() - 1000);
      const draft = buildDraft({ teams: [team], counter: 0, skipTime });
      return { team, tournament, draft, skipTime };
    }

    function lockedDraftIs(state: {
      counter: number;
      status: string;
      skipTime?: Date;
    }) {
      fakeDraftModel.findOneAndUpdate.mockReturnValueOnce({
        lean: () => ({ exec: async () => state }),
      });
    }

    it("is stale when the draft isn't in progress", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ status: "PAUSED" });

      await expect(engine.skipCurrentPick(tournament, draft, "clock")).resolves.toBe(
        "stale",
      );
    });

    it("is stale when there is no current picking team", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [] });

      await expect(engine.skipCurrentPick(tournament, draft, "clock")).resolves.toBe(
        "stale",
      );
    });

    it("is stale when the job was scheduled for an earlier turn", async () => {
      const { tournament, draft, team } = onTheClock();
      draft.counter = 1;

      await expect(
        engine.skipCurrentPick(tournament, draft, "clock", { counter: 0 }),
      ).resolves.toBe("stale");
      expect(team.skipCount).toBe(0);
      expect(fakeConnection.startSession).not.toHaveBeenCalled();
    });

    it("does not penalise a team whose pick committed after the skip loaded the draft", async () => {
      const { tournament, draft, team, skipTime } = onTheClock();
      lockedDraftIs({ counter: 1, status: "IN_PROGRESS", skipTime });

      await expect(
        engine.skipCurrentPick(tournament, draft, "clock", { counter: 0, skipTime }),
      ).resolves.toBe("stale");
      expect(team.skipCount).toBe(0);
      expect(team.save).not.toHaveBeenCalled();
      expect(draftEvents.emitDraftSkip).not.toHaveBeenCalled();
      expect(fakeSession.abortTransaction).toHaveBeenCalled();
    });

    it("does not skip a turn whose clock an organizer restarted", async () => {
      const { tournament, draft, team, skipTime } = onTheClock();
      lockedDraftIs({
        counter: 0,
        status: "IN_PROGRESS",
        skipTime: new Date(Date.now() + 60_000),
      });

      await expect(
        engine.skipCurrentPick(tournament, draft, "clock", { counter: 0, skipTime }),
      ).resolves.toBe("stale");
      expect(team.skipCount).toBe(0);
    });

    it("is busy when a concurrent change holds the draft", async () => {
      const { tournament, draft } = onTheClock();
      fakeDraftModel.findOneAndUpdate.mockReturnValueOnce({
        lean: () => ({
          exec: async () => {
            throw Object.assign(new Error("WriteConflict"), { code: 112 });
          },
        }),
      });

      await expect(engine.skipCurrentPick(tournament, draft, "clock")).resolves.toBe(
        "busy",
      );
      expect(draftEvents.emitDraftSkip).not.toHaveBeenCalled();
      expect(fakeSession.abortTransaction).toHaveBeenCalled();
    });

    it("writes the skip inside the locked transaction and announces it after commit", async () => {
      const { tournament, draft, team } = onTheClock();
      let committed = false;
      fakeSession.commitTransaction.mockImplementation(async () => {
        committed = true;
      });
      draftEvents.emitDraftSkip.mockImplementation(() => {
        expect(committed).toBe(true);
      });

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(fakeDraftModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: draft._id },
        { $inc: { pickVersion: 1 } },
        expect.objectContaining({ session: fakeSession }),
      );
      expect(team.save).toHaveBeenCalledWith({ session: fakeSession });
      expect(draft.save).toHaveBeenCalledWith({ session: fakeSession });
      expect(draftEvents.emitDraftSkip).toHaveBeenCalled();
    });

    it("increments the picking team's skipCount and announces the skip", async () => {
      const { tournament, draft, team } = onTheClock();

      const result = await engine.skipCurrentPick(tournament, draft, "clock");

      expect(result).toBe("skipped");
      expect(team.skipCount).toBe(1);
      expect(team.save).toHaveBeenCalled();
      expect(draftEvents.emitDraftSkip).toHaveBeenCalledWith(
        expect.objectContaining({ teamName: "Team Rocket", skipCount: 1 }),
      );
    });

    it("sends a Discord message naming the skipped team when channelId is set", async () => {
      const team = buildTeam();
      teamRepo.findByIdOrNull.mockResolvedValue(team);
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [team],
        counter: 0,
        channelId: "channel-1",
      });

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({
          content: expect.stringContaining("Team Rocket"),
        }),
      );
    });

    it("says the new turn length when the penalty shortens it", async () => {
      const { tournament, draft } = onTheClock();
      draft.channelId = "channel-1";
      draft.timerLength = 3600;

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "Team Rocket (Ash) was skipped! Their turns are now 30 minutes.",
      });
    });

    it("doesn't mention the turn length when there is no penalty", async () => {
      const { draft } = onTheClock();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
        draftClock: draftClockRules({ skipPenalty: "none" }),
      });
      draft.channelId = "channel-1";

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "Team Rocket (Ash) was skipped!",
      });
    });

    it("doesn't penalise a skip an organizer makes", async () => {
      const { tournament, draft, team } = onTheClock();
      draft.channelId = "channel-1";

      await expect(
        engine.skipCurrentPick(tournament, draft, "organizer"),
      ).resolves.toBe("skipped");

      expect(team.skipCount).toBe(0);
      expect(team.save).not.toHaveBeenCalled();
      expect(draftEvents.emitDraftSkip).toHaveBeenCalledWith(
        expect.objectContaining({ skipCount: 0 }),
      );
      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "An organizer skipped Ash's turn.",
      });
    });
  });

  describe("a clock that waits", () => {
    function waiting() {
      const team = buildTeam({ skipCount: 0 });
      teamRepo.findByIdOrNull.mockResolvedValue(team);
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
        draftClock: draftClockRules({ onTimeout: "wait", penaltyWearsOff: true }),
      });
      const skipTime = new Date(Date.now() - 1000);
      const draft = buildDraft({
        teams: [team],
        counter: 0,
        skipTime,
        channelId: "channel-1",
      });
      fakeDraftModel.findOneAndUpdate.mockImplementation(() => ({
        lean: () => ({
          exec: async () => ({
            counter: draft.counter,
            status: draft.status,
            skipTime: draft.skipTime,
            timeUpFor: draft.timeUpFor,
          }),
        }),
      }));
      return { team, tournament, draft, skipTime };
    }

    it("holds the turn and says so once when time runs out", async () => {
      const { team, tournament, draft, skipTime } = waiting();

      await expect(
        engine.skipCurrentPick(tournament, draft, "clock", { counter: 0, skipTime }),
      ).resolves.toBe("waiting");
      await expect(
        engine.skipCurrentPick(tournament, draft, "clock", { counter: 0, skipTime }),
      ).resolves.toBe("stale");

      expect(draft.counter).toBe(0);
      expect(team.skipCount).toBe(0);
      expect(draftEvents.emitDraftSkip).not.toHaveBeenCalled();
      expect(discordService.sendMessage).toHaveBeenCalledTimes(1);
      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "Team Rocket (Ash) is out of time. The draft is waiting for their pick.",
      });
    });

    it("takes a late pick without wearing off a skip", async () => {
      const { team, tournament, draft } = waiting();
      team.skipCount = 1;
      await engine.skipCurrentPick(tournament, draft, "clock");

      await engine.draftPokemon(tournament, draft, team, { pokemonId: "pikachu" });

      expect(team.pickLog).toHaveLength(1);
      expect(team.skipCount).toBe(1);
    });

    it("still lets an organizer skip the held turn", async () => {
      const { tournament, draft } = waiting();
      await engine.skipCurrentPick(tournament, draft, "clock");

      await expect(
        engine.skipCurrentPick(tournament, draft, "organizer"),
      ).resolves.toBe("skipped");
      expect(draft.counter).toBe(1);
    });

    it("stays held through a pause and is not restarted with the server", async () => {
      const { tournament, draft } = waiting();
      await engine.skipCurrentPick(tournament, draft, "clock");

      await engine.setDraftState(tournament, draft, "pause");
      await engine.setDraftState(tournament, draft, "play");
      const held = draft.skipTime;
      expect(held.getTime()).toBe(draft.timeUpFor.getTime());

      await engine.restartClock(tournament, draft);
      expect(draft.skipTime).toBe(held);
    });

    it("gives a held turn time again when an organizer sets the clock", async () => {
      const { tournament, draft } = waiting();
      await engine.skipCurrentPick(tournament, draft, "clock");

      await engine.setTimeLeft(tournament, draft, 600);

      expect(draft.skipTime.getTime()).toBeGreaterThan(Date.now());
      expect(draft.skipTime.getTime()).not.toBe(draft.timeUpFor.getTime());
    });
  });

  describe("penalty wear-off", () => {
    function setUp(options: {
      wearsOff: boolean;
      skipCount: number;
      counter?: number;
    }) {
      const a = buildTeam({ teamName: "A", skipCount: options.skipCount });
      const b = buildTeam({
        teamName: "B",
        coach: { _id: new Types.ObjectId(), auth0Id: "auth0|brock" },
      });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
        draftClock: draftClockRules({ penaltyWearsOff: options.wearsOff }),
      });
      const draft = buildDraft({
        teams: [a, b],
        counter: options.counter ?? 0,
        noTimer: false,
      });
      return { a, b, tournament, draft };
    }

    it("takes a skip off for a pick made on the team's own turn", async () => {
      const { a, tournament, draft } = setUp({ wearsOff: true, skipCount: 2 });

      await engine.draftPokemon(tournament, draft, a, { pokemonId: "pikachu" });

      expect(a.skipCount).toBe(1);
    });

    it("counts a pick the queue makes", async () => {
      const { a, tournament, draft } = setUp({ wearsOff: true, skipCount: 1 });

      await engine.draftPokemon(
        tournament,
        draft,
        a,
        { pokemonId: "pikachu" },
        undefined,
        false,
        undefined,
      );

      expect(a.skipCount).toBe(0);
    });

    it("keeps skips when wear-off is off", async () => {
      const { a, tournament, draft } = setUp({ wearsOff: false, skipCount: 2 });

      await engine.draftPokemon(tournament, draft, a, { pokemonId: "pikachu" });

      expect(a.skipCount).toBe(2);
    });

    it("keeps skips for a catch-up pick made off the team's turn", async () => {
      const { a, tournament, draft } = setUp({
        wearsOff: true,
        skipCount: 1,
        counter: 1,
      });

      await engine.draftPokemon(tournament, draft, a, { pokemonId: "pikachu" });

      expect(a.skipCount).toBe(1);
    });

    it("keeps skips when an organizer picks for the team", async () => {
      const { a, tournament, draft } = setUp({ wearsOff: true, skipCount: 1 });

      await engine.draftPokemon(
        tournament,
        draft,
        a,
        { pokemonId: "pikachu" },
        undefined,
        true,
        "auth0|organizer",
      );

      expect(a.skipCount).toBe(1);
    });
  });

  describe("setSkipCount", () => {
    it("restarts the clock at the new length for the team on the clock", async () => {
      const team = buildTeam({ skipCount: 2 });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], timerLength: 3600 });
      const before = Date.now();

      await engine.setSkipCount(tournament, draft, team, 0);

      expect(team.skipCount).toBe(0);
      expect(team.save).toHaveBeenCalled();
      expect(draft.turnLength).toBe(3600);
      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(
        before + 3_600_000,
      );
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(tournament, draft);
    });

    it("leaves the clock alone for a team that isn't on it", async () => {
      const a = buildTeam({ teamName: "A" });
      const b = buildTeam({ teamName: "B", skipCount: 1 });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const skipTime = new Date(Date.now() + 60_000);
      const draft = buildDraft({ teams: [a, b], skipTime });

      await engine.setSkipCount(tournament, draft, b, 0);

      expect(b.skipCount).toBe(0);
      expect(draft.skipTime).toBe(skipTime);
      expect(agendaService.resumeSkipPick).not.toHaveBeenCalled();
    });
  });

  describe("time bank", () => {
    function bankTournament(bank: Record<string, number> = {}) {
      return buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
        draftClock: draftClockRules({
          mode: "bank",
          bank: { start: 3600, perPick: 1200, ...bank },
        }),
      });
    }

    function onTheClock(options: {
      bankSeconds: number;
      turnLength: number;
      usedSeconds: number;
      channelId?: string;
    }) {
      const a = buildTeam({ teamName: "A", bankSeconds: options.bankSeconds });
      const b = buildTeam({
        teamName: "B",
        coach: { _id: new Types.ObjectId(), auth0Id: "auth0|brock" },
      });
      const draft = buildDraft({
        teams: [a, b],
        counter: 0,
        turnLength: options.turnLength,
        skipTime: new Date(
          Date.now() + (options.turnLength - options.usedSeconds) * 1000,
        ),
        turnPauses: [],
        channelId: options.channelId,
      });
      return { a, b, draft };
    }

    it("charges the time used and tops up after a pick on the team's turn", async () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 600,
      });

      await engine.draftPokemon(tournament, draft, a, { pokemonId: "pikachu" });

      expect(a.bankSeconds).toBe(4200);
      expect(teamRepo.setBankSeconds).toHaveBeenCalledWith(
        a._id,
        4200,
        fakeSession,
      );
    });

    it("hands the next team the starting bank when its turn opens", async () => {
      const tournament = bankTournament();
      const { b, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 0,
        channelId: "channel-1",
      });

      await engine.draftPokemon(tournament, draft, draft.teams[0], {
        pokemonId: "pikachu",
      });

      expect(b.bankSeconds).toBe(3600);
      expect(draft.turnLength).toBe(3600);
      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: expect.stringContaining("it is now your turn! You have 1 hour."),
      });
    });

    it("charges an organizer's pick without a top-up", async () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 600,
      });

      await engine.draftPokemon(
        tournament,
        draft,
        a,
        { pokemonId: "pikachu" },
        undefined,
        true,
        "auth0|organizer",
      );

      expect(a.bankSeconds).toBe(3000);
    });

    it("never takes a skip off in bank mode", async () => {
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
        draftClock: draftClockRules({ mode: "bank", penaltyWearsOff: true }),
      });
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 0,
      });
      a.skipCount = 1;

      await engine.draftPokemon(tournament, draft, a, { pokemonId: "pikachu" });

      expect(a.skipCount).toBe(1);
    });

    it("keeps the rest of the bank when the turn limit runs out", async () => {
      const tournament = bankTournament({ turnLimit: 21600, perPick: 0 });
      const { a, draft } = onTheClock({
        bankSeconds: 43200,
        turnLength: 21600,
        usedSeconds: 21600,
        channelId: "channel-1",
      });
      teamRepo.findByIdOrNull.mockResolvedValue(a);

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(a.bankSeconds).toBe(21600);
      expect(a.skipCount).toBe(0);
      expect(draftEvents.emitDraftSkip).toHaveBeenCalledWith(
        expect.objectContaining({ bankSeconds: 21600, teamId: a._id.toString() }),
      );
      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "A (Ash) was skipped! They have 6 hours left in their bank.",
      });
    });

    it("empties the bank when the whole bank runs out", async () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 1800,
        turnLength: 1800,
        usedSeconds: 1800,
        channelId: "channel-1",
      });
      teamRepo.findByIdOrNull.mockResolvedValue(a);

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(a.bankSeconds).toBe(0);
      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content:
          "A (Ash) was skipped! Their bank is empty, so their turns are now 1 minute.",
      });
    });

    it("charges an organizer skip for the time used, without a top-up", async () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 900,
      });
      teamRepo.findByIdOrNull.mockResolvedValue(a);

      await engine.skipCurrentPick(tournament, draft, "organizer");

      expect(a.bankSeconds).toBe(2700);
    });

    it("doesn't charge time the draft spent paused", () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 0,
      });
      draft.status = "PAUSED";
      draft.skipTime = undefined;
      draft.remainingTime = 3000;

      expect(engine.liveBankSeconds(tournament, draft, a)).toBe(3000);
    });

    it("charges the team on the clock when an organizer moves the turn", async () => {
      const tournament = bankTournament();
      const { a, b, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 600,
      });

      await engine.setCurrentPick(tournament, draft, 0, 1);

      expect(a.bankSeconds).toBe(3000);
      expect(b.bankSeconds).toBeUndefined();
      expect(draft.turnLength).toBe(3600);
    });

    it("restarts a turn from the bank it opened with", async () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 3000,
      });
      const before = Date.now();

      await engine.restartClock(tournament, draft);

      expect(a.bankSeconds).toBe(3600);
      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(
        before + 3_600_000,
      );
    });

    it("restarts the clock from a bank an organizer sets", async () => {
      const tournament = bankTournament();
      const { a, draft } = onTheClock({
        bankSeconds: 3600,
        turnLength: 3600,
        usedSeconds: 600,
      });
      const before = Date.now();

      await engine.setBankSeconds(tournament, draft, a, 7200);

      expect(a.bankSeconds).toBe(7200);
      expect(teamRepo.setBankSeconds).toHaveBeenCalledWith(
        a._id,
        7200,
        fakeSession,
      );
      expect(draft.turnLength).toBe(7200);
      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(
        before + 7_200_000,
      );
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(tournament, draft);
    });

    it("charges the time used before an organizer sets the time left", async () => {
      const tournament = bankTournament({ turnLimit: 1800 });
      const { a, draft } = onTheClock({
        bankSeconds: 7200,
        turnLength: 1800,
        usedSeconds: 1200,
      });
      const before = Date.now();

      await engine.setTimeLeft(tournament, draft, 3600);

      expect(a.bankSeconds).toBe(6000);
      expect(draft.turnLength).toBe(3600);
      expect(draft.skipTime.getTime()).toBeGreaterThanOrEqual(
        before + 3_600_000,
      );
    });
  });

  describe("retimeTurn", () => {
    it("pushes the deadline past a maintenance window and keeps the time left", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const now = Date.now();
      const draft = buildDraft({
        teams: [team],
        timerLength: 3600,
        turnLength: 3600,
        skipTime: new Date(now + 30 * 60_000),
      });
      siteStatus.pauses.mockReturnValue([
        { start: new Date(now + 10 * 60_000), end: new Date(now + 70 * 60_000) },
      ]);

      expect(await engine.retimeTurn(tournament, draft)).toBe(true);

      const shift = draft.skipTime.getTime() - (now + 90 * 60_000);
      expect(Math.abs(shift)).toBeLessThan(5_000);
      expect(draft.turnLength).toBe(3600);
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(tournament, draft);
    });

    it("leaves a clock alone when no window touches it", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 4 }),
      });
      const draft = buildDraft({
        teams: [team],
        timerLength: 3600,
        turnLength: 3600,
        skipTime: new Date(Date.now() + 30 * 60_000),
      });

      expect(await engine.retimeTurn(tournament, draft)).toBe(false);
      expect(draft.save).not.toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).not.toHaveBeenCalled();
    });
  });

  describe("setTimeLeft", () => {
    it("sets only this turn's time in turn timer mode", async () => {
      const team = buildTeam({ skipCount: 1 });
      const tournament = buildTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], timerLength: 3600 });

      await engine.setTimeLeft(tournament, draft, 600);

      expect(draft.turnLength).toBe(600);
      expect(team.skipCount).toBe(1);
      expect(teamRepo.setBankSeconds).not.toHaveBeenCalled();
    });

    it("refuses a pool with no timer", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [buildTeam()], noTimer: true });

      await expect(engine.setTimeLeft(tournament, draft, 600)).rejects.toThrow();
    });
  });

  describe("turn advancement", () => {
    const pick = (id: string) => ({ pokemon: { id } });
    const ROSTER = [
      "pikachu",
      "charizard",
      "bulbasaur",
      "squirtle",
      "eevee",
      "mew",
      "onix",
      "zubat",
      "abra",
      "gastly",
    ];

    function wideTournament(overrides: Record<string, unknown> = {}) {
      return buildTournament({
        tierList: buildTierList({
          pokemon: new Map(
            ROSTER.map((id) => [
              id,
              new TierListPokemon({ name: id, tierId: tierId("A") }),
            ]),
          ),
        }),
        ...overrides,
      });
    }

    it("passes a long run of finished teams in a snake draft without ending it", async () => {
      const a = buildTeam({ teamName: "A" });
      const b = buildTeam({
        teamName: "B",
        pickLog: [pick("bulbasaur"), pick("squirtle"), pick("eevee")],
      });
      const c = buildTeam({
        teamName: "C",
        pickLog: [pick("mew"), pick("onix"), pick("zubat")],
      });
      const tournament = wideTournament({
        draftCount: new DraftCount({ min: 1, max: 3 }),
      });
      const draft = buildDraft({ teams: [a, b, c], counter: 0 });

      await engine.draftPokemon(tournament, draft, a, {
        pokemonId: "pikachu",
      } as any);

      expect(draft.status).toBe("IN_PROGRESS");
      expect(draft.counter).toBe(5);
      expect(draft.skipTime).toBeInstanceOf(Date);
      expect(b.skipCount).toBe(0);
      expect(c.skipCount).toBe(0);
    });

    it("passes a team that can no longer afford anything before starting a clock on play", async () => {
      const broke = buildTeam({
        teamName: "A",
        pickLog: [pick("bulbasaur"), pick("squirtle")],
      });
      const next = buildTeam({ teamName: "B" });
      const tournament = wideTournament({
        pointTotal: 10,
        draftCount: new DraftCount({ min: 1, max: 6 }),
      });
      const draft = buildDraft({
        teams: [broke, next],
        status: "PAUSED",
        counter: 0,
        remainingTime: 5,
      });

      await engine.setDraftState(tournament, draft, "play");

      expect(draft.counter).toBe(1);
      const seconds = (draft.skipTime.getTime() - Date.now()) / 1000;
      expect(seconds).toBeGreaterThan(100);
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(
        tournament,
        draft,
      );
    });

    it("moves the turn on when an organizer fills the on-clock slot while paused", async () => {
      const a = buildTeam({ teamName: "A" });
      const b = buildTeam({ teamName: "B" });
      const tournament = wideTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [a, b],
        status: "PAUSED",
        counter: 0,
        remainingTime: 50,
      });

      await engine.setPickAtRound(tournament, draft, a, 0, {
        pokemonId: "pikachu",
      } as any);

      expect(draft.counter).toBe(1);
      expect(draft.status).toBe("PAUSED");
      expect(draft.skipTime).toBeUndefined();
      expect(draft.remainingTime).toBe(120);
      expect(draftEvents.emitDraftCounter).toHaveBeenCalledWith(
        expect.objectContaining({ nextTeam: b._id.toString() }),
      );
    });

    it("gives each owed pick its own clock while the team stays on the clock", async () => {
      const a = buildTeam({ teamName: "A" });
      const b = buildTeam({
        teamName: "B",
        pickLog: [pick("bulbasaur"), pick("squirtle")],
      });
      const tournament = wideTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [a, b],
        counter: 3,
        skipTime: new Date(Date.now() + 5_000),
      });

      await engine.draftPokemon(tournament, draft, a, {
        pokemonId: "pikachu",
      } as any);

      expect(draft.counter).toBe(3);
      expect(draft.status).toBe("IN_PROGRESS");
      expect(draft.skipTime.getTime() - Date.now()).toBeGreaterThan(100_000);
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(
        tournament,
        draft,
      );
      expect(draftEvents.emitDraftCounter).toHaveBeenCalledWith(
        expect.objectContaining({ nextTeam: a._id.toString() }),
      );
    });

    function lastTurnSkipped() {
      const a = buildTeam({ teamName: "A" });
      const b = buildTeam({ teamName: "B" });
      teamRepo.findByIdOrNull.mockResolvedValue(b);
      const tournament = wideTournament({
        draftCount: new DraftCount({ min: 1, max: 1 }),
      });
      const draft = buildDraft({
        teams: [a, b],
        orderProgression: "linear",
        counter: 1,
        channelId: "channel-1",
        skipTime: new Date(Date.now() - 1000),
      });
      return { a, b, tournament, draft };
    }

    it("ends the pool once every turn has run, leaving owed picks to make up", async () => {
      const { tournament, draft } = lastTurnSkipped();

      await engine.skipCurrentPick(tournament, draft, "clock");

      expect(draft.status).toBe("COMPLETED");
      expect(draft.counter).toBe(2);
      expect(draft.skipTime).toBeUndefined();
      expect(agendaService.cancelSkipPick).toHaveBeenCalledWith(draft);
      expect(draftEvents.emitDraftCompleted).toHaveBeenCalled();
      const [, payload] = discordService.sendMessage.mock.calls.find(
        ([, sent]) => "embeds" in (sent as object),
      ) as [string, { embeds: { data: { description: string } }[] }];
      expect(payload.embeds[0].data.description).toBe(
        "A (Ash) can make up 1 pick any time.\nB (Ash) can make up 1 pick any time.",
      );
    });

    it("make-up picks: a coach owing picks drafts in the finished pool", async () => {
      const { a, b, tournament, draft } = lastTurnSkipped();
      await engine.skipCurrentPick(tournament, draft, "clock");

      await engine.draftPokemon(tournament, draft, a, {
        pokemonId: "pikachu",
      } as any);

      expect(draft.status).toBe("COMPLETED");
      expect(draft.counter).toBe(2);
      expect(
        a.pickLog.map((entry: { pokemon: { id: string } }) => entry.pokemon.id),
      ).toEqual(["pikachu"]);
      expect(draftEvents.emitDraftAdded).toHaveBeenLastCalledWith(
        expect.objectContaining({
          canDraftTeams: [b._id.toString()],
          canDraftCounts: { [b._id.toString()]: 1 },
        }),
      );
    });

    it("make-up picks: refused once nothing is owed", async () => {
      const { a, tournament, draft } = lastTurnSkipped();
      await engine.skipCurrentPick(tournament, draft, "clock");
      await engine.draftPokemon(tournament, draft, a, {
        pokemonId: "pikachu",
      } as any);

      await expect(
        engine.draftPokemon(tournament, draft, a, { pokemonId: "charizard" } as any),
      ).rejects.toMatchObject({
        code: ErrorCodes.DRAFT.INVALID_STATE.code,
        details: expect.objectContaining({
          reason: "This draft is complete and A has no picks to make up.",
        }),
      });
    });

    it("make-up picks: refused once the tournament is completed", async () => {
      const a = buildTeam({ teamName: "A" });
      const draft = buildDraft({ teams: [a], status: "COMPLETED" });

      await expect(
        engine.draftPokemon(buildTournament({ phase: "completed" }), draft, a, {
          pokemonId: "pikachu",
        } as any),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
    });

    it("make-up picks: none in a pool without turn order", async () => {
      const a = buildTeam({ teamName: "A" });
      const tournament = wideTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [a],
        status: "COMPLETED",
        sequentialTurns: false,
      });

      await expect(
        engine.draftPokemon(tournament, draft, a, { pokemonId: "pikachu" } as any),
      ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
    });

    it("make-up picks: a coach can't remove picks from a finished pool", async () => {
      const a = buildTeam({ teamName: "A", pickLog: [pick("pikachu")] });
      const draft = buildDraft({
        teams: [a],
        status: "COMPLETED",
        allowRemovals: true,
      });

      await expect(
        engine.batchDraftPokemon(buildTournament(), draft, a, {
          remove: ["pikachu"],
        } as any),
      ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
      expect(a.pickLog).toHaveLength(1);
    });

    it("finish: completes the draft with picks still owed", async () => {
      const { tournament, draft } = lastTurnSkipped();
      await engine.skipCurrentPick(tournament, draft, "clock");

      await engine.setDraftState(tournament, draft, "finish");

      expect(draft.status).toBe("COMPLETED");
    });

    it("finish: refuses a draft that has not started", async () => {
      const draft = buildDraft({ status: "PRE_DRAFT" });

      await expect(
        engine.setDraftState(buildTournament(), draft, "finish"),
      ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
    });

    it("runs no clock for a pool without turn order", async () => {
      const tournament = wideTournament({
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [buildTeam(), buildTeam()],
        status: "PRE_DRAFT",
        sequentialTurns: false,
      });

      await engine.setDraftState(tournament, draft, "play");

      expect(draft.status).toBe("IN_PROGRESS");
      expect(draft.skipTime).toBeUndefined();
      expect(agendaService.resumeSkipPick).not.toHaveBeenCalled();
      expect(agendaService.cancelSkipPick).toHaveBeenCalledWith(draft);
      await expect(engine.skipCurrentPick(tournament, draft, "clock")).resolves.toBe(
        "stale",
      );
    });
  });

  describe("setDraftState", () => {
    it("play: starts with a tier that has no cost, even with a budget", async () => {
      const tierList = buildTierList({
        tiers: [
          new Tier({ id: tierId("S"), name: "S", cost: 10 }),
          new Tier({ id: tierId("A"), name: "A" }),
        ],
      });
      const draft = buildDraft({ teams: [buildTeam()], status: "PAUSED", counter: 0 });

      await engine.setDraftState(
        buildTournament({ tierList, pointTotal: 5 }),
        draft,
        "play",
      );

      expect(draft.status).toBe("IN_PROGRESS");
    });

    it("play: runs with no deadline when the tournament has no timer", async () => {
      const draft = buildDraft({
        teams: [buildTeam()],
        status: "PAUSED",
        counter: 0,
        noTimer: false,
      });

      await engine.setDraftState(
        buildTournament({ draftClock: draftClockRules({ mode: "none" }) }),
        draft,
        "play",
      );

      expect(draft.status).toBe("IN_PROGRESS");
      expect(draft.skipTime).toBeUndefined();
      expect(draftEvents.emitDraftStatus).toHaveBeenCalledWith(
        expect.objectContaining({ noTimer: true }),
      );
    });

    it("play: starts when tiers are free or give points back", async () => {
      const tierList = buildTierList({
        pokemon: new Map([
          ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("A") })],
          ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("E") })],
        ]),
        tiers: [
          new Tier({ id: tierId("A"), name: "A", cost: 0 }),
          new Tier({ id: tierId("E"), name: "E", cost: -10 }),
        ],
      });
      const tournament = buildTournament({
        tierList,
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [buildTeam()], status: "PAUSED", counter: 0 });

      await engine.setDraftState(tournament, draft, "play");

      expect(draft.status).toBe("IN_PROGRESS");
    });

    it("play: moves the tournament into drafting", async () => {
      const draft = buildDraft({ teams: [buildTeam()], status: "PRE_DRAFT", counter: 0 });
      buildDraft({ status: "PRE_DRAFT" });

      await engine.setDraftState(buildTournament(), draft, "play");

      expect(tournamentRepo.advancePhase).toHaveBeenCalledWith(
        "tournament-1",
        "drafting",
        fakeSession,
      );
    });

    it("finish: moves the tournament into matches once every pool is done", async () => {
      const draft = buildDraft({ teams: [buildTeam()], status: "IN_PROGRESS" });
      buildDraft({ status: "COMPLETED" });

      await engine.setDraftState(buildTournament(), draft, "finish");

      expect(tournamentRepo.advancePhase).toHaveBeenCalledWith(
        "tournament-1",
        "matches",
        fakeSession,
      );
    });

    it("finish: stays in drafting while another pool is still picking", async () => {
      const draft = buildDraft({ teams: [buildTeam()], status: "IN_PROGRESS" });
      buildDraft({ status: "IN_PROGRESS" });

      await engine.setDraftState(buildTournament(), draft, "finish");

      expect(tournamentRepo.advancePhase).toHaveBeenCalledWith(
        "tournament-1",
        "drafting",
        fakeSession,
      );
    });

    it("play: refuses when no legal roster fits the budget", async () => {
      const tournament = buildTournament({
        pointTotal: 12,
        draftCount: new DraftCount({ min: 2, max: 2 }),
      });
      const draft = buildDraft({ teams: [buildTeam()], status: "PAUSED", counter: 0 });

      await expect(engine.setDraftState(tournament, draft, "play")).rejects.toThrow(
        "A new team has 12 points, but the cheapest legal roster costs 15. Change the budget or the tier list before starting.",
      );
      expect(draft.status).toBe("PAUSED");
    });

    describe("a team that can't finish its roster", () => {
      function stuckSetup() {
        const tierList = buildTierList({
          pokemon: new Map([
            ["pikachu", new TierListPokemon({ name: "Pikachu", tierId: tierId("S") })],
            ["charizard", new TierListPokemon({ name: "Charizard", tierId: tierId("A") })],
            ["mew", new TierListPokemon({ name: "Mew", tierId: tierId("A") })],
          ]),
        });
        const tournament = buildTournament({
          tierList,
          pointTotal: 10,
          draftCount: new DraftCount({ min: 2, max: 2 }),
        });
        const stuck = buildTeam({ teamName: "Team Stuck" });
        const rival = buildTeam({
          teamName: "Team Rival",
          pickLog: [{ pokemon: { id: "charizard" } }],
        });
        const draft = buildDraft({
          teams: [stuck, rival],
          status: "PAUSED",
          counter: 0,
          channelId: "channel-1",
        });
        return { tournament, stuck, rival, draft };
      }

      it("keeps its turn with no clock and says why", async () => {
        const { tournament, stuck, draft } = stuckSetup();

        await engine.setDraftState(tournament, draft, "play");

        expect(draft.status).toBe("IN_PROGRESS");
        expect(draft.counter).toBe(0);
        expect(draft.skipTime).toBeUndefined();
        expect(draftEvents.emitDraftCounter).toHaveBeenCalledWith(
          expect.objectContaining({
            stuckTeams: [
              {
                teamId: stuck._id.toString(),
                reason: "The team has 10 points for 2 more picks, but the cheapest 2 left cost 15",
              },
            ],
          }),
        );
        expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
          content:
            "Team Stuck can't finish a legal roster with what's left (The team has 10 points for 2 more picks, but the cheapest 2 left cost 15). The draft is waiting for an organizer.",
        });
      });

      it("starts the clock once an organizer frees what the team needs", async () => {
        const { tournament, rival, draft } = stuckSetup();
        await engine.setDraftState(tournament, draft, "play");
        expect(draft.skipTime).toBeUndefined();

        await engine.undraftPokemon(tournament, draft, rival, "charizard", true);

        expect(draft.skipTime).toBeInstanceOf(Date);
        expect(agendaService.resumeSkipPick).toHaveBeenLastCalledWith(tournament, draft);
      });

      it("is never skipped by the timer, only by an organizer", async () => {
        const { tournament, stuck, draft } = stuckSetup();
        await engine.setDraftState(tournament, draft, "play");
        teamRepo.findByIdOrNull.mockResolvedValue(stuck);

        await expect(
          engine.skipCurrentPick(tournament, draft, "clock", { counter: 0, skipTime: new Date() }),
        ).resolves.toBe("stale");
        await expect(engine.skipCurrentPick(tournament, draft, "clock")).resolves.toBe("skipped");
      });

      it("is flagged as soon as another team's pick leaves it stuck", async () => {
        const { tournament, stuck } = stuckSetup();
        const rival = buildTeam({ teamName: "Team Rival" });
        const draft = buildDraft({
          teams: [rival, stuck],
          orderProgression: "linear",
          counter: 0,
          channelId: "channel-1",
          skipTime: new Date(Date.now() + 60_000),
        });

        await engine.draftPokemon(tournament, draft, rival, {
          pokemonId: "charizard",
        } as any);

        expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
          content:
            "Heads up: Team Stuck can no longer finish a legal roster (The team has 10 points for 2 more picks, but the cheapest 2 left cost 15). An organizer should fix it before their turn.",
        });
      });
    });

    it("play: marks the draft IN_PROGRESS, sets a skip timer, and resumes the agenda timer", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({ teams: [team], status: "PAUSED", counter: 0 });

      await engine.setDraftState(tournament, draft, "play");

      expect(draft.status).toBe("IN_PROGRESS");
      expect(draft.save).toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).toHaveBeenCalledWith(
        tournament,
        draft,
      );
      expect(draftEvents.emitDraftStatus).toHaveBeenCalledWith(
        expect.objectContaining({ status: "IN_PROGRESS" }),
      );
    });

    it("play: pings the coach who is on the clock so the draft opens with a turn call", async () => {
      tagTable.set("auth0|ash", "<@ash>");
      const team = buildTeam();
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [team],
        status: "PRE_DRAFT",
        counter: 0,
        channelId: "channel-1",
      });

      await engine.setDraftState(tournament, draft, "play");

      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "The draft is now started. **Team Rocket** (<@ash>), it is now your turn!",
      });
    });

    it("play: names the team when the coach has no account to tag", async () => {
      tagTable.clear();
      const team = buildTeam();
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [team],
        status: "PRE_DRAFT",
        counter: 0,
        channelId: "channel-1",
      });

      await engine.setDraftState(tournament, draft, "play");

      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "The draft is now started. **Team Rocket**, it is now your turn!",
      });
    });

    it("play: skips the turn call when turns aren't sequential", async () => {
      const team = buildTeam();
      const tournament = buildTournament({
        tierList: buildTierList(),
        draftCount: new DraftCount({ min: 1, max: 2 }),
      });
      const draft = buildDraft({
        teams: [team],
        status: "PRE_DRAFT",
        sequentialTurns: false,
        counter: 0,
        channelId: "channel-1",
      });

      await engine.setDraftState(tournament, draft, "play");

      expect(discordService.sendMessage).toHaveBeenCalledWith("channel-1", {
        content: "The draft is now started.",
      });
    });

    it("pause: marks the draft PAUSED, clears the skip timer, and cancels the agenda timer", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "IN_PROGRESS",
        skipTime: new Date(Date.now() + 30_000),
      });

      await engine.setDraftState(tournament, draft, "pause");

      expect(draft.status).toBe("PAUSED");
      expect(draft.skipTime).toBeUndefined();
      expect(agendaService.cancelSkipPick).toHaveBeenCalledWith(draft);
      expect(draftEvents.emitDraftStatus).toHaveBeenCalledWith(
        expect.objectContaining({ status: "PAUSED" }),
      );
    });

    it("play while running changes nothing, so a double click keeps the clock", async () => {
      const skipTime = new Date(Date.now() + 30_000);
      const draft = buildDraft({ teams: [buildTeam()], skipTime });

      await engine.setDraftState(buildTournament(), draft, "play");

      expect(draft.skipTime).toBe(skipTime);
      expect(draft.save).not.toHaveBeenCalled();
      expect(agendaService.resumeSkipPick).not.toHaveBeenCalled();
      expect(draftEvents.emitDraftStatus).not.toHaveBeenCalled();
    });

    it("pause while paused keeps the banked time", async () => {
      const draft = buildDraft({ status: "PAUSED", remainingTime: 42 });

      await engine.setDraftState(buildTournament(), draft, "pause");

      expect(draft.remainingTime).toBe(42);
      expect(draft.save).not.toHaveBeenCalled();
    });

    it("refuses to play a completed draft", async () => {
      const draft = buildDraft({ status: "COMPLETED" });

      await expect(
        engine.setDraftState(buildTournament(), draft, "play"),
      ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
      expect(draft.status).toBe("COMPLETED");
    });

    it("refuses to pause a draft that has not started", async () => {
      const draft = buildDraft({ status: "PRE_DRAFT" });

      await expect(
        engine.setDraftState(buildTournament(), draft, "pause"),
      ).rejects.toMatchObject({ code: ErrorCodes.DRAFT.INVALID_STATE.code });
      expect(draft.status).toBe("PRE_DRAFT");
    });

    it("picks: refused before the tournament reaches drafting", async () => {
      const team = buildTeam();
      const draft = buildDraft({ teams: [team], status: "IN_PROGRESS" });

      await expect(
        engine.draftPokemon(buildTournament({ phase: "roster-locked" }), draft, team, {
          pokemonId: "pikachu",
        } as any),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
    });

    it("does nothing for an unrecognized state", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [] });

      await engine.setDraftState(tournament, draft, "not-a-real-state");

      expect(draft.save).not.toHaveBeenCalled();
      expect(draftEvents.emitDraftStatus).not.toHaveBeenCalled();
    });
  });

  describe("updateSettings", () => {
    it("updates name, channelId, visibility, and allowRemovals regardless of status", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "IN_PROGRESS",
        name: "Old Name",
        channelId: "old-channel",
        picksVisibleTo: "everyone",
        allowRemovals: false,
      });

      await engine.updateSettings(tournament, draft, {
        name: "New Name",
        channelId: "new-channel",
        picksVisibleTo: "ownTeam",
        allowRemovals: true,
      });

      expect(draft.name).toBe("New Name");
      expect(draft.channelId).toBe("new-channel");
      expect(draft.picksVisibleTo).toBe("ownTeam");
      expect(draft.allowRemovals).toBe(true);
      expect(draft.save).toHaveBeenCalled();
    });

    it("clears channelId when explicitly set to null", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "PRE_DRAFT",
        channelId: "old-channel",
      });

      await engine.updateSettings(tournament, draft, { channelId: null });

      expect(draft.channelId).toBeUndefined();
      expect(draft.save).toHaveBeenCalled();
    });

    it("leaves channelId untouched when omitted", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "PRE_DRAFT",
        channelId: "old-channel",
      });

      await engine.updateSettings(tournament, draft, { name: "New Name" });

      expect(draft.channelId).toBe("old-channel");
    });

    it("rejects turn-order changes (orderProgression/sequentialTurns) once the draft is no longer pre-draft", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [], status: "IN_PROGRESS" });

      await expect(
        engine.updateSettings(tournament, draft, { orderProgression: "linear" }),
      ).rejects.toThrow();
      await expect(
        engine.updateSettings(tournament, draft, { sequentialTurns: false }),
      ).rejects.toThrow();
      await expect(
        engine.updateSettings(tournament, draft, { allowDuplicates: true }),
      ).rejects.toThrow();
      expect(draft.save).not.toHaveBeenCalled();
    });

    it("lets pick visibility change mid-draft so an organizer can reveal early", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "IN_PROGRESS",
        picksVisibleTo: "ownTeam",
      });

      await engine.updateSettings(tournament, draft, {
        picksVisibleTo: "everyone",
      });

      expect(draft.picksVisibleTo).toBe("everyone");
      expect(draft.save).toHaveBeenCalled();
    });

    it("allows turn-order changes while pre-draft", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "PRE_DRAFT",
        orderProgression: "snake",
        sequentialTurns: true,
      });

      await engine.updateSettings(tournament, draft, {
        orderProgression: "linear",
        sequentialTurns: false,
      });

      expect(draft.orderProgression).toBe("linear");
      expect(draft.sequentialTurns).toBe(false);
      expect(draft.save).toHaveBeenCalled();
    });
  });

  describe("sendTestMessage", () => {
    it("returns false without calling Discord when there's no channelId", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [], channelId: undefined });

      const result = await engine.sendTestMessage(tournament, draft);

      expect(result).toBe(false);
      expect(discordService.sendMessage).not.toHaveBeenCalled();
    });

    it("sends a test message and returns the Discord service's result", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        name: "Spring Draft",
        channelId: "channel-1",
      });
      (discordService.sendMessage as jest.Mock).mockResolvedValueOnce(true);

      const result = await engine.sendTestMessage(tournament, draft);

      expect(result).toBe(true);
      expect(discordService.sendMessage).toHaveBeenCalledWith(
        "channel-1",
        expect.objectContaining({ content: expect.stringContaining("Spring Draft") }),
      );
    });

    it("propagates a false result when Discord can't deliver the message", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [], channelId: "channel-1" });
      (discordService.sendMessage as jest.Mock).mockResolvedValueOnce(false);

      const result = await engine.sendTestMessage(tournament, draft);

      expect(result).toBe(false);
    });
  });

  describe("setDraftOrder", () => {
    it("rejects changes once the draft is no longer PRE_DRAFT", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({ teams: [], status: "IN_PROGRESS" });

      await expect(
        engine.setDraftOrder(tournament, draft, { useRandomSeeding: true }),
      ).rejects.toThrow();
      expect(draft.save).not.toHaveBeenCalled();
    });

    it("switches to random seeding without requiring an order", async () => {
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [],
        status: "PRE_DRAFT",
        useRandomSeeding: false,
      });

      await engine.setDraftOrder(tournament, draft, { useRandomSeeding: true });

      expect(draft.useRandomSeeding).toBe(true);
      expect(draft.save).toHaveBeenCalled();
    });

    it("rejects a manual order that isn't a permutation of the draft's teams", async () => {
      const teamA = buildTeam();
      const teamB = buildTeam();
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [teamA, teamB],
        status: "PRE_DRAFT",
        useRandomSeeding: true,
      });

      await expect(
        engine.setDraftOrder(tournament, draft, {
          useRandomSeeding: false,
          order: [teamA._id.toString()],
        }),
      ).rejects.toThrow();
      expect(draft.save).not.toHaveBeenCalled();
    });

    it("saves a valid manual order and turns off random seeding", async () => {
      const teamA = buildTeam();
      const teamB = buildTeam();
      const tournament = buildTournament();
      const draft = buildDraft({
        teams: [teamA, teamB],
        status: "PRE_DRAFT",
        useRandomSeeding: true,
      });
      const order = [teamB._id.toString(), teamA._id.toString()];

      await engine.setDraftOrder(tournament, draft, {
        useRandomSeeding: false,
        order,
      });

      expect(draft.useRandomSeeding).toBe(false);
      expect(draft.teamOrder.map((id: Types.ObjectId) => id.toString())).toEqual(
        order,
      );
      expect(draft.save).toHaveBeenCalled();
    });

    it("marks a drawn order as edited when an organizer reorders it", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const drawnAt = new Date("2026-12-01T00:00:00Z");
      const draft = buildDraft({
        teams: [teamA, teamB],
        status: "PRE_DRAFT",
        useRandomSeeding: true,
        orderDrawnAt: drawnAt,
        teamOrder: [teamA._id, teamB._id],
      });

      const changed = await engine.setDraftOrder(buildTournament(), draft, {
        useRandomSeeding: false,
        order: [teamB._id.toString(), teamA._id.toString()],
      });

      expect(changed).toBe(true);
      expect(draft.useRandomSeeding).toBe(false);
      expect(draft.orderDrawnAt).toBe(drawnAt);
    });

    it("leaves a drawn order alone when it is saved unchanged", async () => {
      const teamA = buildTeam({ teamName: "A" });
      const teamB = buildTeam({ teamName: "B" });
      const draft = buildDraft({
        teams: [teamA, teamB],
        status: "PRE_DRAFT",
        useRandomSeeding: true,
        orderDrawnAt: new Date(),
        teamOrder: [teamB._id, teamA._id],
      });

      const changed = await engine.setDraftOrder(buildTournament(), draft, {
        useRandomSeeding: false,
        order: [teamB._id.toString(), teamA._id.toString()],
      });

      expect(changed).toBe(false);
      expect(draft.useRandomSeeding).toBe(true);
      expect(draft.save).not.toHaveBeenCalled();
    });

    it("won't draw an edited order again", async () => {
      const draft = buildDraft({
        teams: [buildTeam(), buildTeam()],
        status: "PRE_DRAFT",
        useRandomSeeding: false,
        orderDrawnAt: new Date(),
      });

      await expect(
        engine.setDraftOrder(buildTournament(), draft, { useRandomSeeding: true }),
      ).rejects.toThrow("This order was already drawn, so it can't be drawn again.");
    });
  });

  describe("drawing the order", () => {
    function undrawnPool(teamCount = 3) {
      return buildDraft({
        teams: Array.from({ length: teamCount }, (_, index) =>
          buildTeam({ teamName: `Team ${String.fromCharCode(65 + index)}` }),
        ),
        status: "PRE_DRAFT",
        useRandomSeeding: true,
        orderDrawnAt: null,
        channelId: "123456789012345678",
      });
    }

    it("draws, posts and logs the order when an organizer reveals it", async () => {
      const draft = undrawnPool();
      const tournament = buildTournament({ phase: "roster-locked" });

      await engine.drawOrder(tournament, draft, "organizer", "auth0|organizer");

      const ids = draft.teams.map((team: { _id: Types.ObjectId }) => team._id.toString());
      const drawn = draft.teamOrder.map((id: Types.ObjectId) => id.toString());
      expect([...drawn].sort()).toEqual([...ids].sort());
      expect(draft.orderDrawnAt).toBeInstanceOf(Date);
      expect(draft.orderDrawTrigger).toBe("organizer");
      expect(draftEvents.emitDraftOrder).toHaveBeenCalledWith(
        expect.objectContaining({ poolSlug: "spring-draft", teamOrder: drawn }),
      );
      const posted = discordService.sendMessage.mock.calls.find(
        ([channel]) => channel === "123456789012345678",
      )?.[1].content;
      expect(posted).toContain("**Draft order for Spring Draft**");
      expect(posted).toMatch(/^1\. Team [ABC] \(Ash\)$/m);
      expect(logWriter.record).toHaveBeenCalledWith(
        tournament,
        "auth0|organizer",
        expect.objectContaining({
          summary: "Revealed the draft order for Spring Draft",
        }),
      );
      expect(agendaService.cancelOrderReveal).toHaveBeenCalledWith(draft);
    });

    it("refuses before the roster is locked", async () => {
      const draft = undrawnPool();

      await expect(
        engine.drawOrder(buildTournament({ phase: "signups" }), draft, "organizer", "auth0|organizer"),
      ).rejects.toMatchObject({ code: ErrorCodes.TOURNAMENT.WRONG_PHASE.code });
      expect(draft.orderDrawnAt).toBeNull();
    });

    it("never draws twice", async () => {
      const draft = undrawnPool();
      draft.orderDrawnAt = new Date();

      await expect(
        engine.drawOrder(buildTournament({ phase: "roster-locked" }), draft, "scheduled", "system"),
      ).rejects.toThrow("This pool's order was already drawn.");
    });

    it("refuses a pool an organizer orders by hand", async () => {
      const draft = undrawnPool();
      draft.useRandomSeeding = false;

      await expect(
        engine.drawOrder(buildTournament({ phase: "roster-locked" }), draft, "organizer", "auth0|organizer"),
      ).rejects.toThrow("An organizer sets this pool's order.");
    });

    it("draws first when the draft starts on a hidden order", async () => {
      const draft = undrawnPool(2);

      await engine.setDraftState(
        buildTournament({ phase: "roster-locked" }),
        draft,
        "play",
        "auth0|organizer",
      );

      expect(draft.orderDrawTrigger).toBe("start");
      expect(draft.teamOrder).toHaveLength(2);
      expect(draft.status).toBe("IN_PROGRESS");
      expect(logWriter.record).toHaveBeenCalledWith(
        expect.anything(),
        "auth0|organizer",
        expect.objectContaining({
          summary: "Drew the draft order when the draft started in Spring Draft",
        }),
      );
    });

    it("keeps a drawn order when the draft starts", async () => {
      const draft = undrawnPool(2);
      const drawnAt = new Date("2026-12-01T00:00:00Z");
      draft.orderDrawnAt = drawnAt;
      draft.teamOrder = [draft.teams[1]._id, draft.teams[0]._id];

      await engine.setDraftState(buildTournament({ phase: "roster-locked" }), draft, "play");

      expect(draft.orderDrawnAt).toBe(drawnAt);
      expect(logWriter.record).not.toHaveBeenCalled();
    });
  });

  describe("scheduling the reveal", () => {
    function hiddenPool(overrides: Record<string, unknown> = {}) {
      return buildDraft({
        teams: [buildTeam(), buildTeam()],
        status: "PRE_DRAFT",
        useRandomSeeding: true,
        orderDrawnAt: null,
        ...overrides,
      });
    }

    it("saves a future reveal time and schedules it", async () => {
      const draft = hiddenPool();
      const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      await engine.updateSettings(buildTournament(), draft, { orderRevealAt: at });

      expect(draft.orderRevealAt).toEqual(new Date(at));
      expect(agendaService.syncOrderReveal).toHaveBeenCalledWith(
        expect.anything(),
        draft,
      );
    });

    it("refuses a time in the past", async () => {
      const draft = hiddenPool();

      await expect(
        engine.updateSettings(buildTournament(), draft, {
          orderRevealAt: new Date(Date.now() - 1000).toISOString(),
        }),
      ).rejects.toThrow("Pick a reveal time in the future.");
    });

    it("refuses once the order is drawn", async () => {
      const draft = hiddenPool({ orderDrawnAt: new Date() });

      await expect(
        engine.updateSettings(buildTournament(), draft, {
          orderRevealAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).rejects.toThrow("Only a random order that hasn't been drawn can be revealed later.");
    });

    it("refuses a reveal after drafting opens", async () => {
      const draft = hiddenPool({
        draftStart: new Date(Date.now() + 30 * 60 * 1000),
      });

      await expect(
        engine.updateSettings(buildTournament(), draft, {
          orderRevealAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        }),
      ).rejects.toThrow("The order would be revealed after drafting opens. Move one of them.");
    });

    it("clears the reveal time when an organizer takes over the order", async () => {
      const teamA = buildTeam();
      const teamB = buildTeam();
      const draft = hiddenPool({
        teams: [teamA, teamB],
        orderRevealAt: new Date(Date.now() + 60_000),
      });

      await engine.setDraftOrder(buildTournament(), draft, {
        useRandomSeeding: false,
        order: [teamB._id.toString(), teamA._id.toString()],
      });

      expect(draft.orderRevealAt).toBeNull();
      expect(agendaService.syncOrderReveal).toHaveBeenCalledWith(
        expect.anything(),
        draft,
      );
    });
  });
});
