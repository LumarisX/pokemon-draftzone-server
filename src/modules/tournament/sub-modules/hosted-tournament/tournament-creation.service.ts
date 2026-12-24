import { TransactionRunner } from "@core/database/transaction-runner";
import { nullIfNotFound, PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { rulesOf, storedRules } from "@modules/draft/domain/pool-rules";
import { DraftRepository } from "@modules/draft/draft.repository";
import { leagueRole } from "@modules/league/league-access";
import { LeagueRepository } from "@modules/league/league.repository";
import { TierListAccessService } from "@modules/tier-list/tier-list-access.service";
import { TierListRepository } from "@modules/tier-list/tier-list.repository";
import { pinOf } from "./tier-list-pin";
import { Injectable } from "@nestjs/common";
import { Types } from "mongoose";
import { assertRosterRules } from "./hosted-tournament.domain";
import { CreateTournamentDto } from "./hosted-tournament.dto";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { HostingAccessService } from "./hosting-access.service";
import { DEFAULT_PLATFORMS } from "./platforms";
import {
  HostedTournamentEntity,
  SignUpQuestionEntity,
} from "./hosted-tournament.schema";

export const DEFAULT_POOL_NAME = "Draft Pool";

export const DEFAULT_DRAFT_COUNT = { min: 10, max: 12 } as const;

const DEFAULT_SIGN_UP_DAYS = 14;

export function defaultSignUpDeadline(now = new Date()): Date {
  const deadline = new Date(now);
  deadline.setUTCDate(deadline.getUTCDate() + DEFAULT_SIGN_UP_DAYS);
  return deadline;
}

export function carriedQuestions(
  questions: readonly SignUpQuestionEntity[],
): SignUpQuestionEntity[] {
  const kept = questions.filter((question) => !question.archived);
  const keptIds = new Set(kept.map((question) => question.id));
  return kept.map(({ dependsOn, ...question }) =>
    dependsOn && keptIds.has(dependsOn.questionId)
      ? { ...question, dependsOn }
      : question,
  );
}

function carriedPoolRules(rules: HostedTournamentEntity["poolRules"]) {
  if (!rules) return undefined;
  return storedRules({
    ...rulesOf(rules),
    draftStart: null,
    draftEnd: null,
    channelId: null,
  });
}

export function carriedSettings(
  source: HostedTournamentEntity,
): Partial<HostedTournamentEntity> {
  return {
    description: source.description,
    logo: source.logo,
    discord: source.discord,
    rules: source.rules,
    rulesShown: source.rulesShown,
    signUpQuestions: carriedQuestions(source.signUpQuestions ?? []),
    maxTeams: source.maxTeams,
    forfeit: source.forfeit,
    diffMode: source.diffMode,
    standingsRules: source.standingsRules,
    draftCount: source.draftCount,
    pointTotal: source.pointTotal,
    enforceBudget: source.enforceBudget,
    enforceTierLimits: source.enforceTierLimits,
    tradePointLimit: source.tradePointLimit,
    prizeSplit: source.prizeSplit,
    matchSettings: source.matchSettings,
    tradeSettings: source.tradeSettings,
    autoStart: source.autoStart,
    draftClock: source.draftClock,
    poolRules: carriedPoolRules(source.poolRules),
    adSettings: source.adSettings,
  };
}

@Injectable()
export class TournamentCreationService {
  constructor(
    private readonly leagueRepo: LeagueRepository,
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly tierListRepo: TierListRepository,
    private readonly hosting: HostingAccessService,
    private readonly transactions: TransactionRunner,
    private readonly draftRepo: DraftRepository,
    private readonly tierListAccess: TierListAccessService,
  ) {}

  async createTournament(
    leagueSlug: string,
    sub: string,
    dto: CreateTournamentDto,
  ) {
    const league = await this.leagueRepo.findBySlug(leagueSlug);
    const role = leagueRole(league, sub);
    if (!role)
      throw new PDZError(ErrorCodes.LEAGUE.NOT_ORGANIZER, { leagueSlug });
    if (role === "owner") await this.hosting.assertCanCreateTournament(sub);

    const source = dto.copyFrom
      ? await this.tournamentRepo.findPlainInLeague(league._id, dto.copyFrom)
      : null;
    if (dto.copyFrom && !source)
      throw new PDZError(ErrorCodes.TOURNAMENT.COPY_SOURCE_INVALID, {
        copyFrom: dto.copyFrom,
      });

    const tierListSlug =
      dto.tierListFrom === undefined ? dto.copyFrom : dto.tierListFrom;
    const tierListTournament = !tierListSlug
      ? null
      : tierListSlug === dto.copyFrom
        ? source
        : await this.tournamentRepo.findPlainInLeague(league._id, tierListSlug);

    const picked = dto.tierListSlug
      ? await this.tierListAccess.resolve(dto.tierListSlug, sub, "view")
      : null;
    if (picked && dto.organizersCanEditTierList && picked.access !== "manage")
      throw new PDZError(ErrorCodes.TIER_LIST.FORBIDDEN);
    const sourceTierList = picked
      ? picked.tierList
      : tierListTournament?.tierList
        ? await nullIfNotFound(
            this.tierListRepo.findForTournament({
              tierListId: tierListTournament.tierList.toString(),
              tierListVersion: tierListTournament.tierListPin?.version,
            }),
          )
        : null;
    if (dto.tierListFrom && !sourceTierList)
      throw new PDZError(ErrorCodes.TOURNAMENT.COPY_SOURCE_INVALID, {
        tierListFrom: dto.tierListFrom,
      });

    const draftCount =
      dto.draftCount ?? source?.draftCount ?? DEFAULT_DRAFT_COUNT;
    const diffMode = dto.diffMode ?? source?.diffMode ?? "pokemon";

    const tierRequirements =
      sourceTierList && source && tierListTournament === source && !dto.tierListSlug
        ? (source.tierRequirements ?? [])
        : [];
    assertRosterRules({
      tierIds: sourceTierList
        ? new Set(sourceTierList.tiers.map((tier) => tier.id))
        : null,
      draftCount,
      tierRequirements: tierRequirements.map((requirement) => ({
        tierId: requirement.tierId.toString(),
        required: requirement.required,
        max: requirement.max,
      })),
    });

    const created = await this.transactions.run(async () => {
      const tournament = await this.tournamentRepo.create({
        ...(source ? carriedSettings(source) : {}),
        platforms: [...(source?.platforms ?? DEFAULT_PLATFORMS)],
        name: dto.name,
        league: league._id,
        signUpDeadline: dto.signUpDeadline ?? defaultSignUpDeadline(),
        signUpAccess: "closed",
        forfeit: source?.forfeit ?? { gameDiff: 0, pokemonDiff: 0 },
        diffMode,
        draftCount: { min: draftCount.min, max: draftCount.max },
        tierRequirements,
      });
      if (sourceTierList) {
        await this.tournamentRepo.updateSettings(tournament._id, {
          tierList: new Types.ObjectId(sourceTierList.id),
          tierListPin: pinOf(sourceTierList),
        });
        await this.tierListRepo.incrementUseCount(sourceTierList.id);
        if (picked && dto.organizersCanEditTierList)
          await this.tierListRepo.updateSettings(sourceTierList.id, {
            editableBy: league._id.toString(),
          });
      }
      await this.draftRepo.create({
        tournamentId: tournament._id,
        name: DEFAULT_POOL_NAME,
        rules: rulesOf(carriedPoolRules(source?.poolRules) ?? {}),
      });
      return tournament;
    });

    return { tournamentSlug: created.slug };
  }
}
