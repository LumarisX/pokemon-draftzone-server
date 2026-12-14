import { Injectable } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { ClientSession, Connection, Types } from "mongoose";
import { tournamentReadCache } from "./tournament-read-cache";

const BY_TOURNAMENT: ReadonlyArray<{ collection: string; field: string }> = [
  { collection: "leaguedrafts", field: "tournamentId" },
  { collection: "leaguematchups", field: "tournamentId" },
  { collection: "tournamentapplications", field: "tournamentId" },
  { collection: "tournamentmessages", field: "tournament" },
  { collection: "chatreports", field: "tournament" },
  { collection: "tournamentlogs", field: "tournament" },
  { collection: "rankingballots", field: "tournament" },
  { collection: "rankinggradeevents", field: "tournament" },
  { collection: "teamdrops", field: "tournamentId" },
];

@Injectable()
export class TournamentDeletionRepository {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async deleteTournaments(ids: readonly string[]): Promise<void> {
    if (!ids.length) return;
    await this.connection.transaction((session) =>
      this.deleteTournamentsIn(ids, session),
    );
    tournamentReadCache.clear();
  }

  async deleteLeague(
    leagueId: Types.ObjectId,
    owner: string,
    tournamentIds: readonly string[],
  ): Promise<void> {
    await this.connection.transaction(async (session) => {
      await this.deleteTournamentsIn(tournamentIds, session);
      await this.collection("leaguetierlists").updateMany(
        { "owner.kind": "league", "owner.league": leagueId, tournament: null },
        { $set: { owner: { kind: "user", sub: owner } } },
        { session },
      );
      await this.collection("leagueorganizerinvites").deleteMany(
        { leagueId },
        { session },
      );
      await this.collection("leagues").deleteOne({ _id: leagueId }, { session });
    });
    tournamentReadCache.clear();
  }

  private async deleteTournamentsIn(
    ids: readonly string[],
    session: ClientSession,
  ): Promise<void> {
    if (!ids.length) return;
    const tournamentIds = ids.map((id) => new Types.ObjectId(id));
    const inTournaments = { $in: tournamentIds };

    const stages = await this.collection("leaguestages")
      .find({ tournamentId: inTournaments }, { projection: { _id: 1 }, session })
      .toArray();
    const stageIds = stages.map((stage) => stage._id);
    if (stageIds.length)
      await this.collection("leaguematchups").deleteMany(
        { stage: { $in: stageIds } },
        { session },
      );

    const teams = await this.collection("leagueteams")
      .find({ tournamentId: inTournaments }, { projection: { _id: 1 }, session })
      .toArray();
    const teamIds = teams.map((team) => team._id);
    if (teamIds.length)
      await this.collection("leaguecoaches").deleteMany(
        { teamId: { $in: teamIds } },
        { session },
      );

    const tierLists = await this.collection("leaguetierlists")
      .find({ tournament: inTournaments }, { projection: { _id: 1 }, session })
      .toArray();
    const tierListIds = tierLists.map((list) => list._id);
    if (tierListIds.length)
      await this.collection("tierlistrevisions").deleteMany(
        { tierList: { $in: tierListIds } },
        { session },
      );

    for (const { collection, field } of BY_TOURNAMENT)
      await this.collection(collection).deleteMany(
        { [field]: inTournaments },
        { session },
      );
    await this.collection("leaguestages").deleteMany(
      { tournamentId: inTournaments },
      { session },
    );
    await this.collection("leagueteams").deleteMany(
      { tournamentId: inTournaments },
      { session },
    );
    await this.collection("leaguetierlists").deleteMany(
      { tournament: inTournaments },
      { session },
    );
    await this.collection("leaguetournaments").deleteMany(
      { _id: inTournaments },
      { session },
    );
  }

  private collection(name: string) {
    return this.connection.collection(name);
  }
}
