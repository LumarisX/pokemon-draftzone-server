import { StageDocument } from "@modules/stage/stage.schema";
import { rulesOf } from "@modules/draft/domain/pool-rules";
import { DraftCount } from "@modules/tier-list/tier-list.domain";
import {
  HostedTournament,
  PrizeShare,
  TierRequirement,
  TournamentAdSettings,
  TournamentDiscordSettings,
  TournamentForfeit,
  TournamentMatchSettings,
  TournamentRule,
} from "./hosted-tournament.domain";
import { HostedTournamentDocument } from "./hosted-tournament.schema";
import { rulesShownOf } from "./rules-page";

export type TournamentLeague = {
  owner: string;
  slug: string;
  name: string;
  logo?: string | null;
  organizers?: readonly { sub: string }[];
};

export function tournamentLeague(league: TournamentLeague): TournamentLeague {
  return {
    owner: league.owner,
    slug: league.slug,
    name: league.name,
    logo: league.logo ?? null,
    organizers: (league.organizers ?? []).map(({ sub }) => ({ sub })),
  };
}

export type TournamentTierListMeta = { format: string; ruleset: string } | null;

export class HostedTournamentMapper {
  static completedAt(doc: {
    completedAt?: Date | null;
    archived?: boolean | null;
    updatedAt?: Date;
    createdAt?: Date;
  }): Date | undefined {
    if (doc.completedAt) return doc.completedAt;
    if (doc.archived) return doc.updatedAt ?? doc.createdAt ?? new Date(0);
    return undefined;
  }

  static fromDatabase(
    doc: HostedTournamentDocument,
    league: TournamentLeague,
    stages: StageDocument[],
    tierListMeta: TournamentTierListMeta = null,
  ): HostedTournament {
    return new HostedTournament({
      id: doc._id.toString(),
      name: doc.name,
      slug: doc.slug,
      description: doc.description,
      signUpDeadline: doc.signUpDeadline,
      draftStart: doc.draftStart,
      draftEnd: doc.draftEnd,
      seasonStart: doc.seasonStart,
      seasonEnd: doc.seasonEnd,
      owner: league.owner,
      leagueId: doc.league.toString(),
      leagueSlug: league.slug,
      leagueName: league.name,
      leagueLogo: league.logo ?? undefined,
      phase: doc.phase,
      completedAt: HostedTournamentMapper.completedAt(doc),
      staff: (league.organizers ?? [])
        .filter(({ sub }) => sub !== league.owner)
        .map(({ sub }) => ({ sub, role: "organizer" as const })),
      finalOrganizers: doc.finalOrganizers?.map(({ sub, owner }) => ({
        sub,
        owner: owner === true,
      })),
      tierListId: doc.tierList?.toString() ?? "",
      tierListVersion: doc.tierListPin?.version,
      rules: doc.rules.map(
        ({ title, body, topic }) => new TournamentRule({ title, body, topic }),
      ),
      rulesShown: rulesShownOf(doc.rulesShown),
      logo: doc.logo,
      discord: doc.discord,
      discordSettings: doc.discordSettings
        ? new TournamentDiscordSettings({
            guildId: doc.discordSettings.guildId,
            guildName: doc.discordSettings.guildName,
            linkedAt: doc.discordSettings.linkedAt,
            coachRoleId: doc.discordSettings.coachRoleId,
            signUpChannelId: doc.discordSettings.signUpChannelId,
            resultsChannelId: doc.discordSettings.resultsChannelId,
            tradesChannelId: doc.discordSettings.tradesChannelId,
            roundsChannelId: doc.discordSettings.roundsChannelId,
            autoGrantCoachRole: doc.discordSettings.autoGrantCoachRole,
          })
        : undefined,
      stages,
      rounds: doc.rounds,
      currentRoundIndex: doc.currentRoundIndex,
      liveRoundSet: doc.liveRoundSet
        ? { at: doc.liveRoundSet.at, back: doc.liveRoundSet.back }
        : undefined,
      trades: doc.trades,
      tradesVersion: doc.tradesVersion ?? 0,
      forfeit: new TournamentForfeit({
        gameDiff: doc.forfeit.gameDiff,
        pokemonDiff: doc.forfeit.pokemonDiff,
      }),
      diffMode: doc.diffMode,
      standingsRules: doc.standingsRules
        ? {
            points: doc.standingsRules.points
              ? {
                  win: doc.standingsRules.points.win,
                  draw: doc.standingsRules.points.draw,
                  loss: doc.standingsRules.points.loss,
                }
              : undefined,
            tiebreakers: doc.standingsRules.tiebreakers
              ? [...doc.standingsRules.tiebreakers]
              : undefined,
          }
        : undefined,
      format: tierListMeta?.format ?? null,
      ruleset: tierListMeta?.ruleset ?? null,
      draftCount: new DraftCount({
        min: doc.draftCount.min,
        max: doc.draftCount.max,
      }),
      pointTotal: doc.pointTotal,
      platforms: doc.platforms,
      enforceBudget: doc.enforceBudget,
      enforceTierLimits: doc.enforceTierLimits,
      maxTeams: doc.maxTeams,
      signUpQuestions: doc.signUpQuestions ?? [],
      signUpAccess: doc.signUpAccess ?? "open",
      visibility: doc.visibility ?? "public",
      advertised: doc.advertised === true,
      viewers: (doc.viewers ?? []).map((viewer) => viewer.sub),
      requireDiscord: doc.requireDiscord === true,
      signUpToken: doc.signUpToken,
      tradePointLimit: doc.tradePointLimit,
      tierRequirements: doc.tierRequirements.map(
        (req) =>
          new TierRequirement({
            tierId: req.tierId.toString(),
            required: req.required,
            max: req.max,
          }),
      ),
      prizeSplit: (doc.prizeSplit ?? []).map(
        (share) =>
          new PrizeShare({ place: share.place, percent: share.percent }),
      ),
      adSettings: doc.adSettings
        ? new TournamentAdSettings({
            skillLevelRange: doc.adSettings.skillLevelRange
              ? {
                  from: doc.adSettings.skillLevelRange.from,
                  to: doc.adSettings.skillLevelRange.to,
                }
              : undefined,
            prizeValue: doc.adSettings.prizeValue,
          })
        : undefined,
      matchSettings: new TournamentMatchSettings({
        chat: doc.matchSettings?.chat,
        coachReporting: doc.matchSettings?.coachReporting,
        opponentApproval: doc.matchSettings?.opponentApproval,
        requireReplays: doc.matchSettings?.requireReplays,
      }),
      tradeSettings: doc.tradeSettings,
      autoStart: {
        drafts: doc.autoStart?.drafts,
        rounds: doc.autoStart?.rounds,
        roundsEarly: doc.autoStart?.roundsEarly,
      },
      poolRules: doc.poolRules ? rulesOf(doc.poolRules) : undefined,
      draftClock: {
        mode: doc.draftClock?.mode,
        onTimeout: doc.draftClock?.onTimeout,
        bank: doc.draftClock?.bank
          ? {
              start: doc.draftClock.bank.start,
              perPick: doc.draftClock.bank.perPick,
              max: doc.draftClock.bank.max,
              turnLimit: doc.draftClock.bank.turnLimit,
            }
          : undefined,
        skipPenalty: doc.draftClock?.skipPenalty,
        penaltyWearsOff: doc.draftClock?.penaltyWearsOff,
        pauseHours: doc.draftClock?.pauseHours
          ? {
              mode: doc.draftClock.pauseHours.mode,
              start: doc.draftClock.pauseHours.start,
              end: doc.draftClock.pauseHours.end,
              timezone: doc.draftClock.pauseHours.timezone,
            }
          : undefined,
      },
    });
  }

  static toClientPayload(tournament: HostedTournament) {
    return {
      id: tournament.id,
      name: tournament.name,
      tournamentSlug: tournament.slug,
      description: tournament.description,
      signUpDeadline: tournament.signUpDeadline,
      draftStart: tournament.draftStart,
      draftEnd: tournament.draftEnd,
      seasonStart: tournament.seasonStart,
      seasonEnd: tournament.seasonEnd,
      logo: tournament.logo,
      discord: tournament.discord,
      tierListId: tournament.tierListId,
      format: tournament.format?.name ?? null,
      ruleset: tournament.ruleset?.name ?? null,
      phase: tournament.phase,
      completedAt: tournament.completedAt ?? null,
    };
  }

  static toSettingsPayload(tournament: HostedTournament) {
    return {
      name: tournament.name,
      description: tournament.description,
      signUpDeadline: tournament.signUpDeadline,
      draftStart: tournament.draftStart,
      draftEnd: tournament.draftEnd,
      seasonStart: tournament.seasonStart,
      seasonEnd: tournament.seasonEnd,
      logo: tournament.logo,
      discord: tournament.discord,
      platforms: tournament.platforms,
      discordSettings: tournament.discordSettings,
      forfeit: tournament.forfeit,
      diffMode: tournament.diffMode,
      standingsRules: tournament.effectiveStandingsRules(),
      standingsRulesCustomized: !!tournament.standingsRules?.tiebreakers?.length,
      tierListId: tournament.tierListId,
      format: tournament.format?.name ?? null,
      ruleset: tournament.ruleset?.name ?? null,
      draftCount: tournament.draftCount,
      pointTotal: tournament.pointTotal,
      enforceBudget: tournament.enforceBudget,
      enforceTierLimits: tournament.enforceTierLimits,
      maxTeams: tournament.maxTeams,
      signUpQuestions: tournament.signUpQuestions,
      signUpAccess: tournament.signUpAccess,
      visibility: tournament.visibility,
      advertised: tournament.advertised,
      requireDiscord: tournament.requireDiscord,
      signUpToken: tournament.signUpToken,
      tradePointLimit: tournament.tradePointLimit,
      tierRequirements: tournament.tierRequirements,
      prizeSplit: tournament.prizeSplit,
      adSettings: tournament.adSettings,
      matchSettings: tournament.matchSettings,
      tradeSettings: tournament.tradeSettings,
      autoStart: tournament.autoStart,
      draftClock: tournament.draftClock,
      phase: tournament.phase,
      completed: tournament.completed,
    };
  }
}
