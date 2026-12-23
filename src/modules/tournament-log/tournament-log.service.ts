import { TeamRepository } from "@modules/team/team.repository";
import { canOnTeam } from "@modules/tournament/membership";
import { HostedTournament } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.domain";
import { HostedTournamentRepository } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.repository";
import { can } from "@modules/tournament/tournament-policy";
import { UserService } from "@modules/user/user.service";
import { Injectable } from "@nestjs/common";
import { TournamentLogRepository } from "./tournament-log.repository";
import {
  SYSTEM_ACTOR,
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
    private readonly userService: UserService,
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
        searchActors: await this.actorsNamed(tournament.id, query.search),
        before: query.before,
        limit: limit + 1,
      }),
      this.logRepo.typesIn(tournament.id),
    ]);
    const page = docs.slice(0, limit);
    const names = await this.actorNames(page.map((doc) => doc.actor));

    return {
      entries: page.map((doc) => toView(doc, names)),
      next: docs.length > limit ? page[page.length - 1].seq : null,
      tags: tagViews(
        present.filter(
          (type): type is TournamentLogType =>
            (TOURNAMENT_LOG_TYPES as readonly string[]).includes(type) &&
            visible.includes(type as TournamentLogType),
        ),
      ),
      reader,
    };
  }

  private async actorNames(actors: string[]): Promise<Map<string, string>> {
    const names = await this.userService.displayNamesFor(
      actors.filter((actor) => actor !== SYSTEM_ACTOR),
    );
    return names.set(SYSTEM_ACTOR, "DraftZone");
  }

  private async actorsNamed(
    tournamentId: string,
    search: string | undefined,
  ): Promise<string[]> {
    const needle = search?.trim().toLowerCase();
    if (!needle) return [];
    const names = await this.actorNames(
      await this.logRepo.actorsIn(tournamentId),
    );
    return [...names]
      .filter(([, name]) => name.toLowerCase().includes(needle))
      .map(([actor]) => actor);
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
    return "public";
  }
}

export function toView(
  doc: TournamentLogDocument,
  names: ReadonlyMap<string, string>,
): LogEntryView {
  return {
    seq: doc.seq,
    at: doc.createdAt,
    actorName: names.get(doc.actor) ?? null,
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
