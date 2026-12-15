import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { TournamentPhase } from "@modules/tournament/tournament-phase";
import {
  TeamDropDocument,
  TeamDropEntity,
  TeamDropSource,
} from "./team-drop.schema";

export type NewTeamDrop = {
  tournamentId: string;
  leagueId: string;
  teamId: Types.ObjectId | string;
  coach: string;
  teamName: string;
  source: TeamDropSource;
  droppedBy: string;
  phase: TournamentPhase;
  reason?: string;
};

@Injectable()
export class TeamDropRepository {
  constructor(
    @InjectModel(TeamDropEntity.name)
    private readonly dropModel: Model<TeamDropDocument>,
  ) {}

  async record(drop: NewTeamDrop): Promise<void> {
    await this.dropModel.create({
      ...drop,
      tournamentId: new Types.ObjectId(drop.tournamentId),
      leagueId: new Types.ObjectId(drop.leagueId),
      teamId: new Types.ObjectId(drop.teamId.toString()),
    });
  }

  async latestOpen(
    teamId: Types.ObjectId | string,
  ): Promise<TeamDropDocument | null> {
    return this.dropModel
      .findOne({
        teamId: new Types.ObjectId(teamId.toString()),
        restoredAt: { $exists: false },
      })
      .sort({ droppedAt: -1 })
      .exec();
  }

  async openDrops(
    teamIds: (Types.ObjectId | string)[],
  ): Promise<Map<string, { source: TeamDropSource; reason: string | null }>> {
    if (!teamIds.length) return new Map();
    const drops = await this.dropModel
      .find({
        teamId: { $in: teamIds.map((id) => new Types.ObjectId(id.toString())) },
        restoredAt: { $exists: false },
      })
      .sort({ droppedAt: 1 })
      .exec();
    const latest = new Map<string, TeamDropDocument>();
    for (const drop of drops) latest.set(drop.teamId.toString(), drop);
    return new Map(
      [...latest].map(([teamId, drop]) => [
        teamId,
        { source: drop.source, reason: drop.reason ?? null },
      ]),
    );
  }

  async findByTeams(
    teamIds: (Types.ObjectId | string)[],
  ): Promise<TeamDropDocument[]> {
    if (!teamIds.length) return [];
    return this.dropModel
      .find({
        teamId: { $in: teamIds.map((id) => new Types.ObjectId(id.toString())) },
      })
      .exec();
  }

  async markRestored(
    teamId: Types.ObjectId | string,
    restoredBy: string,
  ): Promise<void> {
    const open = await this.latestOpen(teamId);
    if (!open) return;
    await this.dropModel
      .updateOne(
        { _id: open._id },
        { $set: { restoredAt: new Date(), restoredBy } },
      )
      .exec();
  }
}
