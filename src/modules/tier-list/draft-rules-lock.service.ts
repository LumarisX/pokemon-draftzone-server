import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftDocument, DraftEntity } from "@modules/draft/draft.schema";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import { draftRulesLocked } from "@modules/tournament/sub-modules/hosted-tournament/draft-rules-lock";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { SECTION_LABELS } from "@modules/tournament/sub-modules/hosted-tournament/settings-log";
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";

export type UnlockInput = { unlocked?: boolean; reason?: string };

@Injectable()
export class DraftRulesLockService {
  constructor(
    @InjectModel(DraftEntity.name)
    private readonly draftModel: Model<DraftDocument>,
    private readonly logWriter: TournamentLogWriter,
  ) {}

  async isLocked(tournament: HostedTournament): Promise<boolean> {
    if (draftRulesLocked(tournament, [])) return true;
    const pools = await this.draftModel
      .find({ tournamentId: tournament.id })
      .select("status")
      .lean()
      .exec()
      .catch(() => null);
    if (!pools) return true;
    return draftRulesLocked(
      tournament,
      pools.map((pool) => pool.status),
    );
  }

  async check(tournament: HostedTournament, input: UnlockInput): Promise<boolean> {
    if (tournament.completed) throw new PDZError(ErrorCodes.TOURNAMENT.COMPLETED);
    const locked = await this.isLocked(tournament);
    if (locked && !input.unlocked) throw new PDZError(ErrorCodes.TIER_LIST.LOCKED);
    return locked;
  }

  async recordUnlock(
    tournament: HostedTournament,
    sub: string,
    reason: string | undefined,
  ): Promise<void> {
    await this.logWriter.record(tournament, sub, {
      type: "settings.unlocked",
      summary: `Unlocked ${SECTION_LABELS.draft} to change the tier list`,
      target: { kind: "settings", id: "draft", name: SECTION_LABELS.draft },
      reason,
    });
  }
}
