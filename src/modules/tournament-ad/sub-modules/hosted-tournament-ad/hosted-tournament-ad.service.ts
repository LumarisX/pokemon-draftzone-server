import { LeagueDocument } from "@modules/league/league.schema";
import {
  TierListDocument,
  TierListEntity,
} from "@modules/tier-list/tier-list.schema";
import {
  HostedTournamentDocument,
  HostedTournamentEntity,
} from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import { tierListMetas } from "@modules/tournament/sub-modules/hosted-tournament/tier-list-pin";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { HostedTournamentAdMapper } from "./hosted-tournament-ad.mapper";

@Injectable()
export class HostedTournamentAdService {
  constructor(
    @InjectModel(HostedTournamentEntity.name)
    private readonly hostedTournamentModel: Model<HostedTournamentDocument>,
    @InjectModel(TierListEntity.name)
    private readonly tierListModel: Model<TierListDocument>,
  ) {}

  async getHostedTournamentAds() {
    const docs = await this.hostedTournamentModel
      .find({
        advertised: true,
        visibility: "public",
        phase: { $nin: ["setup", null] },
        archived: { $ne: true },
        completedAt: null,
        signUpDeadline: { $gt: new Date() },
        signUpAccess: { $nin: ["closed", "invite"] },
        tierList: { $ne: null },
      })
      .sort({ createdAt: -1 })
      .populate<{ league: LeagueDocument }>("league")
      .exec();

    const metas = await tierListMetas(this.tierListModel, docs);

    return docs.flatMap((doc) => {
      if (!doc.league || !doc.tierList) return [];
      const meta = metas.get(doc._id.toString());
      if (!meta) return [];
      return [HostedTournamentAdMapper.toClientPayload(doc, doc.league, meta)];
    });
  }
}
