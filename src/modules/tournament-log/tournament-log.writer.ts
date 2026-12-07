import { Injectable } from "@nestjs/common";
import { NewLogEntry, TournamentLogRepository } from "./tournament-log.repository";

export type LogTournament = {
  id: string;
};

@Injectable()
export class TournamentLogWriter {
  constructor(private readonly logRepo: TournamentLogRepository) {}

  async record(
    tournament: LogTournament,
    sub: string,
    entry: Omit<NewLogEntry, "tournamentId" | "actor">,
  ): Promise<void> {
    await this.logRepo.append({
      ...entry,
      tournamentId: tournament.id,
      actor: sub,
    });
  }
}
