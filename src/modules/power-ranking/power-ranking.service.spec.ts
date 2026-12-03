import { Types } from "mongoose";
import { GradeEvent } from "./power-ranking.domain";
import { StoredBallot, StoredSnapshot } from "./power-ranking.repository";
import { PowerRankingService } from "./power-ranking.service";
import { PreseasonService, seasonCrowd } from "./preseason.service";

const OPEN_POOL = new Types.ObjectId();
const DRAFTING_POOL = new Types.ObjectId();

function team(name: string, pool: Types.ObjectId, coach: string) {
  return {
    _id: new Types.ObjectId(),
    slug: name.toLowerCase(),
    teamName: name,
    draftId: pool,
    primaryCoach: { name: coach },
    coaches: [{ _id: new Types.ObjectId(), auth0Id: coach }],
    pickLog: [{ pokemon: { id: `${name.toLowerCase()}mon` } }],
    tradeLog: [],
  };
}

function build(options: {
  firstResultAt?: Date;
  ballots?: (beta: { _id: Types.ObjectId }) => StoredBallot[];
  events?: (beta: { _id: Types.ObjectId }) => GradeEvent[];
  privateProfile?: boolean;
}) {
  const alpha = team("Alpha", OPEN_POOL, "coach-a");
  const beta = team("Beta", OPEN_POOL, "coach-b");
  const gamma = team("Gamma", DRAFTING_POOL, "coach-c");
  const tournament = {
    id: new Types.ObjectId().toString(),
    rounds: [],
    trades: [],
  };
  let ballots = [...(options.ballots?.(beta) ?? [])];
  const inserted: StoredSnapshot[] = [];
  const appended: unknown[] = [];

  const repo = {
    findBallot: jest.fn(
      async (_: string, account: string) =>
        ballots.find((ballot) => ballot.account === account) ?? null,
    ),
    findBallots: jest.fn(async () => ballots),
    saveBallot: jest.fn(async (_: string, account: string, grades) => {
      ballots = [
        ...ballots.filter((ballot) => ballot.account !== account),
        { account, grades, updatedAt: new Date() },
      ];
    }),
    deleteBallot: jest.fn(async (_: string, account: string) => {
      ballots = ballots.filter((ballot) => ballot.account !== account);
    }),
    appendEvents: jest.fn(async (_: string, events: unknown[]) => {
      appended.push(...events);
    }),
    findEventsUntil: jest.fn(async () => options.events?.(beta) ?? []),
    findSnapshot: jest.fn(async () => inserted[0] ?? null),
    insertSnapshot: jest.fn(async (_: string, snapshot: StoredSnapshot) => {
      inserted.push(snapshot);
      return true;
    }),
  };
  const draftRepo = {
    findAllByTournament: jest.fn(async () => [
      { _id: OPEN_POOL, slug: "a", name: "Pool A", status: "COMPLETED" },
      { _id: DRAFTING_POOL, slug: "b", name: "Pool B", status: "IN_PROGRESS" },
    ]),
  };
  const preseason = new PreseasonService(
    repo as any,
    draftRepo as any,
    { findAllByTournament: jest.fn(async () => [alpha, beta, gamma]) } as any,
    { findAllByTournament: jest.fn(async () => []) } as any,
    { firstResultAt: jest.fn(async () => null) } as any,
    { findFirstResultAt: jest.fn(async () => options.firstResultAt ?? null) } as any,
  );
  const service = new PowerRankingService(
    repo as any,
    { findBySlug: jest.fn(async () => tournament) } as any,
    draftRepo as any,
    preseason,
    { run: (work: () => Promise<unknown>) => work() } as any,
    {
      findPublicCard: jest.fn(async () => ({
        accountId: "fan",
        profileId: "0123456789abcdef01234567",
        displayName: "Fan",
        username: null,
        joined: new Date(),
        privateProfile: options.privateProfile ?? false,
      })),
    } as any,
  );
  return { service, repo, alpha, beta, gamma, inserted, appended };
}

describe("PowerRankingService", () => {
  it("offers only teams whose pool has finished drafting", async () => {
    const { service, alpha, beta } = build({});
    const view = await service.getRankings("l", "t", undefined);
    expect(view.teams.map((entry) => entry.id)).toEqual([
      alpha._id.toString(),
      beta._id.toString(),
    ]);
    expect(view.pools.map((pool) => pool.open)).toEqual([true, false]);
  });

  it("refuses a grade for a team still drafting", async () => {
    const { service, gamma } = build({});
    await expect(
      service.saveBallot("l", "t", "fan", {
        grades: [{ team: gamma._id.toString(), grade: 5 }],
      }),
    ).rejects.toMatchObject({ code: "TRN-025" });
  });

  it("keeps a coach's grade of their own team out of its crowd grade", async () => {
    const { service, alpha, beta, appended } = build({});
    const view = await service.saveBallot("l", "t", "coach-a", {
      grades: [
        { team: alpha._id.toString(), grade: 5 },
        { team: beta._id.toString(), grade: 4 },
      ],
    });
    const crowd = (id: string) =>
      view.crowd.find((row) => row.team === id.toString())!;
    expect(crowd(alpha._id.toString()).ballots).toBe(0);
    expect(crowd(beta._id.toString()).ballots).toBe(1);
    expect(view.ballot?.grades).toHaveLength(2);
    expect(appended).toEqual([
      expect.objectContaining({ team: alpha._id.toString(), own: true, grade: 5 }),
      expect.objectContaining({ team: beta._id.toString(), own: false, grade: 4 }),
    ]);
  });

  it("keeps factors and a blurb on a team not graded yet without counting it", async () => {
    const { service, beta, appended } = build({});
    const view = await service.saveBallot("l", "t", "fan", {
      grades: [
        { team: beta._id.toString(), grade: null, factors: { speed: 4 }, note: "quick" },
      ],
    });
    expect(view.ballot?.grades).toEqual([
      expect.objectContaining({ grade: null, factors: { speed: 4 }, note: "quick" }),
    ]);
    expect(view.crowd.find((row) => row.team === beta._id.toString())!.ballots).toBe(0);
    expect(appended).toEqual([]);
  });

  it("drops an entry with no grade, factors or blurb", async () => {
    const { service, beta } = build({});
    const view = await service.saveBallot("l", "t", "fan", {
      grades: [{ team: beta._id.toString(), grade: null, note: "  " }],
    });
    expect(view.ballot).toBeNull();
  });

  it("marks the viewer's own team", async () => {
    const { service, alpha } = build({});
    const view = await service.getRankings("l", "t", "coach-a");
    expect(view.teams.find((entry) => entry.own)?.id).toBe(alpha._id.toString());
  });

  it("snapshots preseason from grades given before the first result", async () => {
    const firstResultAt = new Date(Date.now() - 1000);
    const grade = (value: number, at: Date) => (graded: { _id: Types.ObjectId }) => ({
      account: "fan",
      team: graded._id.toString(),
      pool: OPEN_POOL.toString(),
      grade: value,
      own: false,
      at,
    });
    const { service, beta, inserted } = build({
      firstResultAt,
      events: (graded) => [
        grade(3, new Date(firstResultAt.getTime() - 5000))(graded),
        grade(5, firstResultAt)(graded),
      ],
    });
    const view = await service.getRankings("l", "t", undefined);
    expect(inserted).toHaveLength(1);
    expect(view.preseason!.cutoff).toEqual(new Date(firstResultAt.getTime() - 1));
    const row = view.preseason!.teams.find(
      (entry) => entry.team === beta._id.toString(),
    )!;
    expect(row.ballots).toBe(1);
    expect(row.mean).toBe(3);
    expect(row.roster).toEqual(["betamon"]);
  });

  it("takes no snapshot before any result", async () => {
    const { service, inserted } = build({});
    const view = await service.getRankings("l", "t", undefined);
    expect(view.preseason).toBeNull();
    expect(view.cutoff).toBeNull();
    expect(inserted).toHaveLength(0);
  });

  it("records removals when a ballot is cleared", async () => {
    const { service, beta, appended } = build({
      ballots: (graded) => [
        {
          account: "fan",
          updatedAt: null,
          grades: [
            {
              team: graded._id.toString(),
              pool: OPEN_POOL.toString(),
              grade: 3,
              order: 0,
            },
          ],
        },
      ],
    });
    const view = await service.deleteBallot("l", "t", "fan");
    expect(view.ballot).toBeNull();
    expect(appended).toEqual([
      expect.objectContaining({ team: beta._id.toString(), grade: null }),
    ]);
  });
});

describe("PowerRankingService.getBallot", () => {
  const fanBallot = (graded: { _id: Types.ObjectId }): StoredBallot[] => [
    {
      account: "fan",
      updatedAt: new Date("2026-11-02T00:00:00.000Z"),
      grades: [
        {
          team: graded._id.toString(),
          pool: OPEN_POOL.toString(),
          grade: 4,
          order: 0,
          note: "Strong core",
        },
      ],
    },
  ];

  it("shows one person's grades by profile id", async () => {
    const { service, beta } = build({ ballots: fanBallot });
    const view = await service.getBallot(
      "l",
      "t",
      "0123456789abcdef01234567",
      undefined,
    );
    expect(view).toMatchObject({
      displayName: "Fan",
      isYou: false,
      private: false,
      ballot: {
        grades: [
          expect.objectContaining({
            team: beta._id.toString(),
            grade: 4,
            note: "Strong core",
          }),
        ],
      },
    });
    expect(view.teams.map((team) => team.name)).toEqual(["Alpha", "Beta"]);
  });

  it("keeps a private profile's grades from everyone but its owner", async () => {
    const { service } = build({ ballots: fanBallot, privateProfile: true });
    const stranger = await service.getBallot("l", "t", "0123456789abcdef01234567", "other");
    expect(stranger).toMatchObject({ private: true, ballot: null, teams: [] });
    const owner = await service.getBallot("l", "t", "0123456789abcdef01234567", "fan");
    expect(owner).toMatchObject({ isYou: true, private: true });
    expect(owner.ballot?.grades).toHaveLength(1);
  });
});

describe("seasonCrowd", () => {
  it("ranks only teams with enough ballots, out of the ranked count", () => {
    const cutoff = new Date(Date.UTC(2026, 10, 1));
    const row = (team: string, rank: number | null) => ({
      team,
      pool: "p",
      roster: [],
      ballots: rank === null ? 1 : 5,
      mean: 5,
      median: 5,
      distribution: [],
      factors: {},
      rank,
    });
    const crowd = seasonCrowd({
      kind: "preseason",
      cutoff,
      takenAt: cutoff,
      teams: [row("a", 1), row("b", null), row("c", 2)],
    })!;

    expect(crowd.cutoff).toBe(cutoff);
    expect([...crowd.teams]).toEqual([
      ["a", { rank: 1, of: 2 }],
      ["c", { rank: 2, of: 2 }],
    ]);
    expect(seasonCrowd(null)).toBeNull();
  });
});
