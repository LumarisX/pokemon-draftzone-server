import "reflect-metadata";
import { DEFAULT_POOL_RULES } from "@modules/draft/domain/pool-rules";
import { DraftCount } from "@modules/tier-list/tier-list.domain";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { HostedTournament } from "./hosted-tournament.domain";
import { UpdateRulesDto } from "./hosted-tournament.dto";
import { RULE_TOGGLES, rulesFacts, rulesShownOf } from "./rules-page";

const NOW = new Date("2027-02-10T12:00:00Z");
const PAST = new Date("2027-02-03T04:00:00Z");
const SOON = new Date("2027-02-14T04:00:00Z");
const LATER = new Date("2027-02-21T04:00:00Z");

type Props = ConstructorParameters<typeof HostedTournament>[0];

function build(overrides: Partial<Props> = {}) {
  return new HostedTournament({
    id: "tournament-1",
    name: "Spring Cup",
    slug: "spring-cup",
    signUpDeadline: PAST,
    owner: "auth0|owner",
    leagueId: "league-1",
    leagueSlug: "spring",
    leagueName: "Spring League",
    tierListId: "list-1",
    rules: [],
    stages: [],
    forfeit: { gameDiff: 1, pokemonDiff: 6 },
    diffMode: "pokemon",
    format: "Singles",
    ruleset: "Gen9 NatDex",
    draftCount: new DraftCount({ min: 8, max: 10 }),
    tierRequirements: [],
    ...overrides,
  });
}

function rounds(
  ...deadlines: { matchDeadline?: Date; tradeDeadline?: Date }[]
): Props["rounds"] {
  return deadlines.map((deadline, index) => ({
    ...deadline,
    name: `Round ${index + 1}`,
  })) as Props["rounds"];
}

const facts = (
  overrides: Partial<Props> = {},
  pools: Parameters<typeof rulesFacts>[1] = [],
  tierList: Parameters<typeof rulesFacts>[2] = null,
) => rulesFacts(build(overrides), pools, tierList, NOW);

describe("rulesFacts", () => {
  it("gives the live round's match deadline only while it is still ahead", () => {
    const schedule = rounds(
      { matchDeadline: PAST },
      { matchDeadline: SOON },
      { matchDeadline: LATER },
    );

    expect(facts({ rounds: schedule }).matchDeadline).toBeNull();
    expect(
      facts({ rounds: schedule, currentRoundIndex: 0 }).matchDeadline,
    ).toBeNull();
    expect(
      facts({ rounds: schedule, currentRoundIndex: 1 }).matchDeadline,
    ).toEqual({ round: "Round 2", closes: SOON });
    expect(
      facts({ rounds: schedule, currentRoundIndex: 1, completedAt: PAST })
        .matchDeadline,
    ).toBeNull();
  });

  it("gives the next trade deadline still ahead", () => {
    const schedule = rounds(
      { tradeDeadline: PAST },
      {},
      { tradeDeadline: SOON },
      { tradeDeadline: LATER },
    );

    expect(facts({ rounds: schedule }).trades.deadline).toEqual({
      round: "Round 3",
      closes: SOON,
    });
    expect(
      facts({ rounds: schedule, completedAt: PAST }).trades.deadline,
    ).toBeNull();
  });

  it("names the tiers and drops one that left the tier list", () => {
    const tiers = facts(
      {
        tierRequirements: [
          { tierId: "s", required: 1, max: 2 },
          { tierId: "gone", required: 1 },
          { tierId: "a", required: 2 },
        ],
      },
      [],
      {
        name: "Season 5",
        tiers: [
          { id: "s", name: "S" },
          { id: "a", name: "A" },
        ],
      },
    ).tiers;

    expect(tiers).toEqual([
      { name: "S", required: 1, max: 2 },
      { name: "A", required: 2, max: null },
    ]);
  });

  it("reads each pool, and the shared rules when there are no pools", () => {
    const [attack, speed] = facts({}, [
      { name: "Attack", picksVisibleTo: "ownTeam" },
      { name: "Speed", noTimer: true },
    ]).pools;

    expect(attack).toMatchObject({
      name: "Attack",
      timed: true,
      hiddenPicks: true,
    });
    expect(speed).toMatchObject({ timed: false, hiddenPicks: false });
    expect(
      facts({
        poolRules: { ...DEFAULT_POOL_RULES, orderProgression: "linear" },
      }).pools,
    ).toEqual([expect.objectContaining({ orderProgression: "linear" })]);
  });

  it("has no standings when every stage is a bracket", () => {
    const stage = (type: string) => ({ type }) as never;

    expect(
      facts({ stages: [stage("single-elimination")] }).standings,
    ).toBeNull();
    expect(
      facts({ stages: [stage("round-robin"), stage("single-elimination")] })
        .standings,
    ).not.toBeNull();
    expect(facts().standings).not.toBeNull();
  });

  it("treats a budget of zero as no budget and sorts the prizes", () => {
    const { pointTotal, prizeSplit } = facts({
      pointTotal: 0,
      prizeSplit: [
        { place: 2, percent: 40 },
        { place: 1, percent: 60 },
      ],
    });

    expect(pointTotal).toBeNull();
    expect(prizeSplit.map(({ place }) => place)).toEqual([1, 2]);
  });
});

describe("saving rules", () => {
  const read = (body: object) => {
    const dto = plainToInstance(UpdateRulesDto, { ruleSections: [], ...body });
    return { dto, errors: validateSync(dto, { whitelist: true }) };
  };

  it("keeps every toggle and drops unknown ones", () => {
    const shown = Object.fromEntries(RULE_TOGGLES.map((key) => [key, false]));
    const { dto, errors } = read({ shown: { ...shown, owner: true } });

    expect(errors).toEqual([]);
    expect(rulesShownOf(dto.shown)).toEqual(shown);
    expect(dto.shown).not.toHaveProperty("owner");
  });

  it("accepts a known topic or none, and rejects any other", () => {
    const section = { title: "", body: "Be nice" };

    expect(read({ ruleSections: [section] }).errors).toEqual([]);
    expect(
      read({ ruleSections: [{ ...section, topic: "draft" }] }).errors,
    ).toEqual([]);
    expect(
      read({ ruleSections: [{ ...section, topic: "playoffs" }] }).errors,
    ).not.toEqual([]);
  });
});
