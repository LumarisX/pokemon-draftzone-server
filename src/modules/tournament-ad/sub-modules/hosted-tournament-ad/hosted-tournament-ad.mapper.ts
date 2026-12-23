import { getFormat } from "@core/data/formats/formats";
import { LeagueDocument } from "@modules/league/league.schema";
import { HostedTournamentDocument } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";
import {
  DEFAULT_PLATFORMS,
  platformNames,
} from "@modules/tournament/sub-modules/hosted-tournament/platforms";

const DEFAULT_SKILL_FROM = 0;
const DEFAULT_SKILL_TO = 3;

export class HostedTournamentAdMapper {
  static toClientPayload(
    doc: Omit<HostedTournamentDocument, "league">,
    league: LeagueDocument,
    tierListMeta: { format: string; ruleset: string },
  ) {
    const adSettings = doc.adSettings;
    const rawFrom = Number(
      adSettings?.skillLevelRange?.from ?? DEFAULT_SKILL_FROM,
    );
    const rawTo = Number(adSettings?.skillLevelRange?.to ?? DEFAULT_SKILL_TO);
    const skillMin = Math.min(rawFrom, rawTo);
    const skillMax = Math.max(rawFrom, rawTo);
    const skillLevels: number[] = [];
    for (let i = skillMin; i <= skillMax; i++) skillLevels.push(i);

    const prizeValue = adSettings?.prizeValue ? +adSettings.prizeValue : 0;
    const played = doc.platforms?.length ? doc.platforms : DEFAULT_PLATFORMS;
    const platforms = platformNames(played);
    const formats = [tierListMeta.format];
    const rulesets = [tierListMeta.ruleset];

    const tags: { [tag: string]: boolean } = { hosted: true };
    tags.prize = prizeValue > 0;

    for (const format of formats) {
      const layout = getFormat(format).layout;
      if (layout === "1") tags.singles = true;
      if (layout === "2") tags.doubles = true;
    }

    tags.ps = played.includes("showdown");
    tags.game = played.some((platform) => platform !== "showdown");

    if (skillMin <= 0 && skillMax >= 0) tags.poke = true;
    if (skillMin <= 1 && skillMax >= 1) tags.great = true;
    if (skillMin <= 2 && skillMax >= 2) tags.ultra = true;
    if (skillMin <= 3 && skillMax >= 3) tags.master = true;

    return {
      _id: doc._id.toString(),
      leagueName: doc.name,
      description: doc.description ?? "",
      serverLink: doc.discord ?? "",
      skillLevelRange: { from: String(skillMin), to: String(skillMax) },
      skillLevels,
      prizeValue,
      platforms,
      formats,
      rulesets,
      tags: Object.entries(tags)
        .filter((entry) => entry[1])
        .map((entry) => entry[0]),
      status: "Approved" as const,
      signupLink: `/leagues/${league.slug}/tournaments/${doc.slug}/sign-up`,
      closesAt: doc.signUpDeadline,
      seasonStart: doc.seasonStart,
      seasonEnd: doc.seasonEnd,
      createdAt: doc.createdAt,
      hosted: true,
      hostedLinks: {
        leagueSlug: league.slug,
        leagueName: league.name,
        tournamentSlug: doc.slug,
      },
    };
  }
}
