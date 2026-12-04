import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { TeamRepository } from "@modules/team/team.repository";
import { canOnTeam } from "@modules/tournament/membership";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { can } from "@modules/tournament/tournament-policy";
import { Injectable } from "@nestjs/common";
import { TournamentLogRepository } from "./tournament-log.repository";
import {
  TOURNAMENT_LOG_TYPES,
  TournamentLogDocument,
  TournamentLogType,
} from "./tournament-log.schema";
import {
  audienceOf,
  isLogTag,
  LogAudience,
  tagViews,
  TournamentLogTag,
  typesForTags,
  typesVisibleTo,
  TYPE_TAGS,
} from "./tournament-log.tags";

export const LOG_PAGE_SIZE = 50;

export type LogEntryView = {
  seq: number;
  at?: Date;
  actorName: string | null;
  type: TournamentLogType;
  tags: TournamentLogTag[];
  audience: LogAudience;
  summary: string;
  target?: { kind: string; id?: string; name?: string };
  before?: unknown;
  after?: unknown;
  details?: Record<string, unknown>;
  reason?: string;
};

@Injectable()
export class TournamentLogService {
  constructor(
    private readonly logRepo: TournamentLogRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly teamRepo: TeamRepository,
  ) {}

  async list(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string | undefined,
    query: { tags?: string[]; search?: string; before?: number; limit?: number },
  ) {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    const reader = await this.readerAudience(tournament, sub);
    const visible = typesVisibleTo(reader);

    const tags = (query.tags ?? []).filter(isLogTag);
    const tagged = tags.length ? typesForTags(tags) : null;
    const types = tagged
      ? visible.filter((type) => tagged.includes(type))
      : visible;
    const limit = Math.min(query.limit ?? LOG_PAGE_SIZE, 100);
    const [docs, present] = await Promise.all([
      this.logRepo.list({
        tournamentId: tournament.id,
        types,
        search: query.search,
        before: query.before,
        limit: limit + 1,
      }),
      this.logRepo.typesIn(tournament.id),
    ]);
    const page = docs.slice(0, limit);

    return {
      entries: page.map(toView),
      next: docs.length > limit ? page[page.length - 1].seq : null,
      tags: tagViews(
        present.filter(
          (type): type is TournamentLogType =>
            (TOURNAMENT_LOG_TYPES as readonly string[]).includes(type) &&
            visible.includes(type as TournamentLogType),
        ),
      ),
      visibility: tournament.logVisibility ?? "participants",
      reader,
    };
  }

  async readerAudience(
    tournament: HostedTournament,
    sub: string | undefined,
  ): Promise<LogAudience> {
    if (can(tournament, sub, "viewStaff")) return "organizer";
    if (sub) {
      const teams = await this.teamRepo.findAllByTournament(tournament.id);
      const coaches = teams.some(
        (team) => team.status === "approved" && canOnTeam(team, sub, "chat"),
      );
      if (coaches) return "coach";
    }
    if (tournament.logVisibility === "public") return "public";
    throw new PDZError(ErrorCodes.TOURNAMENT.LOG_HIDDEN, { tournamentSlug: tournament.slug });
  }
}

export function toView(doc: TournamentLogDocument): LogEntryView {
  return {
    seq: doc.seq,
    at: doc.createdAt,
    actorName: doc.actorName ?? null,
    type: doc.type,
    tags: [...(TYPE_TAGS[doc.type] ?? [])],
    audience: audienceOf(doc.type),
    summary: doc.summary,
    ...(doc.target && {
      target: { kind: doc.target.kind, id: doc.target.id, name: doc.target.name },
    }),
    ...(doc.before !== undefined && { before: doc.before }),
    ...(doc.after !== undefined && { after: doc.after }),
    ...(doc.details && { details: doc.details }),
    ...(doc.reason && { reason: doc.reason }),
  };
}
