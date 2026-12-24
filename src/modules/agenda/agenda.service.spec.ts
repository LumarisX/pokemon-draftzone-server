import { ConfigService } from "@nestjs/config";
import type { Agenda } from "agenda";
import { Subject } from "rxjs";

jest.mock("agenda", () => ({}));

import { AgendaService } from "./agenda.service";

type StoredJob = {
  _id: string;
  name: string;
  nextRunAt: Date | null;
  data: { draftId?: unknown; tournamentId?: string; skipTime?: Date };
};

function buildAgendaStub(stored: StoredJob[] = []) {
  let nextId = stored.length + 1;

  const agenda = {
    on: jest.fn(),
    define: jest.fn(),
    start: jest.fn().mockResolvedValue(undefined),
    every: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn(),
    queryJobs: jest.fn(async ({ name }: { name: string }) => ({
      jobs: stored.filter((job) => job.name === name),
      total: stored.length,
    })),
    cancel: jest.fn(async ({ ids }: { ids?: string[] }) => {
      const doomed = new Set(ids ?? []);
      const before = stored.length;
      for (let i = stored.length - 1; i >= 0; i--) {
        if (doomed.has(stored[i]._id)) stored.splice(i, 1);
      }
      return before - stored.length;
    }),
    create: jest.fn((name: string, data: StoredJob["data"]) => {
      let uniqueDraftId: unknown;
      let runAt: Date | null = null;
      const builder = {
        unique: (query: Record<string, unknown>) => {
          uniqueDraftId = query["data.draftId"];
          return builder;
        },
        schedule: (time: Date) => {
          runAt = time;
          return builder;
        },
        save: async () => {
          const existing = stored.find(
            (job) =>
              job.name === name && String(job.data.draftId) === String(uniqueDraftId),
          );
          const job = existing ?? { _id: `job-${nextId++}`, name, data, nextRunAt: runAt };
          job.data = data;
          job.nextRunAt = runAt;
          if (!existing) stored.push(job);
          return { attrs: job };
        },
      };
      return builder;
    }),
  } as unknown as jest.Mocked<Agenda>;

  return { agenda, stored };
}

function buildService(
  nodeEnv: string,
  stored: StoredJob[] = [],
  runningDrafts: Record<string, unknown>[] = [],
  env: Record<string, string> = {},
) {
  const { agenda } = buildAgendaStub(stored);

  const configService = {
    get: jest.fn((key: string) => (key === "NODE_ENV" ? nodeEnv : env[key])),
  } as unknown as jest.Mocked<ConfigService>;

  const draftRepo = {
    findById: jest.fn().mockResolvedValue(null),
    findRunningTimed: jest.fn().mockResolvedValue(runningDrafts),
    findDueReveals: jest.fn().mockResolvedValue([]),
    findDueStarts: jest.fn().mockResolvedValue([]),
    findPopulatedById: jest.fn(async (id: string) =>
      runningDrafts.find((draft) => String(draft._id) === id),
    ),
  } as any;
  const hostedTournamentRepo = {
    findById: jest.fn(async (id: string) => ({ id, tierListId: "tier-list" })),
    findAutoDraftIds: jest.fn().mockResolvedValue([]),
  } as any;
  const tierListRepo = { findForTournament: jest.fn().mockResolvedValue({}) } as any;
  const draftEngine = {
    restartClock: jest.fn().mockResolvedValue(undefined),
    retimeTurn: jest.fn().mockResolvedValue(true),
    startScheduled: jest.fn().mockResolvedValue(true),
  };
  const siteStatus = {
    changes: new Subject<unknown>(),
    pauses: jest.fn((): { start: Date; end: Date }[] => []),
  };
  const roundStart = { startDue: jest.fn(async () => 0) };
  const seasonPosts = { remindDue: jest.fn(async () => undefined) };

  const service = new AgendaService(
    agenda,
    draftRepo,
    hostedTournamentRepo,
    tierListRepo,
    {} as any,
    {} as any,
    configService,
    draftEngine as any,
    {} as any,
    { tagOf: jest.fn(async () => null) } as any,
    siteStatus as any,
    roundStart as any,
    seasonPosts as any,
    { postWeekly: jest.fn() } as any,
  );

  return {
    service,
    agenda,
    draftRepo,
    hostedTournamentRepo,
    draftEngine,
    stored,
    siteStatus,
    roundStart,
    seasonPosts,
  };
}

describe("AgendaService automatic starts", () => {
  const pools = () =>
    ["507f1f77bcf86cd799439011", "507f1f77bcf86cd799439012"].map((_id) => ({
      _id,
      tournamentId: "t1",
    }));

  it("starts each due draft, and one failure doesn't stop the rest", async () => {
    const { service, draftRepo, hostedTournamentRepo, draftEngine, roundStart } =
      buildService("production", [], pools());
    draftRepo.findDueStarts.mockResolvedValue(pools());
    draftEngine.startScheduled.mockRejectedValueOnce(new Error("busy"));

    await service.startWhatIsDue();

    expect(hostedTournamentRepo.findAutoDraftIds).toHaveBeenCalledWith([
      "roster-locked",
      "drafting",
    ]);
    expect(draftEngine.startScheduled).toHaveBeenCalledTimes(2);
    expect(roundStart.startDue).toHaveBeenCalledTimes(1);
  });

  it("waits out maintenance", async () => {
    const { service, siteStatus, roundStart } = buildService("production");
    siteStatus.pauses.mockReturnValue([
      { start: new Date(Date.now() - 1000), end: new Date(Date.now() + 60_000) },
    ]);

    await service.startWhatIsDue();
    expect(roundStart.startDue).not.toHaveBeenCalled();
  });

  it("does nothing in development without draft jobs", async () => {
    const { service, roundStart } = buildService("development");

    await service.startWhatIsDue();
    expect(roundStart.startDue).not.toHaveBeenCalled();
  });
});

describe("AgendaService maintenance retiming", () => {
  const running = () => [
    {
      _id: "507f1f77bcf86cd799439011",
      tournamentId: "t1",
      skipTime: new Date(Date.now() + 60 * 60_000),
    },
  ];

  it("retimes running clocks at startup and whenever the window changes", async () => {
    const { service, draftEngine, siteStatus } = buildService("production", [], running());

    await service.onModuleInit();
    expect(draftEngine.retimeTurn).toHaveBeenCalledTimes(1);

    siteStatus.changes.next(null);
    await service.retimeRunningClocks();
    expect(draftEngine.retimeTurn).toHaveBeenCalledTimes(3);

    await service.onModuleDestroy();
  });

  it("does not retime in development without draft jobs", async () => {
    const { service, draftEngine, siteStatus } = buildService("development", [], running());

    await service.onModuleInit();
    siteStatus.changes.next(null);

    expect(draftEngine.retimeTurn).not.toHaveBeenCalled();
  });
});

describe("AgendaService.onModuleInit", () => {
  it("does not schedule the recurring cleanup-file-uploads cron in development", async () => {
    const { service, agenda } = buildService("development");

    await service.onModuleInit();

    expect(agenda.every).not.toHaveBeenCalled();
  });

  it("schedules cleanup-file-uploads daily outside development", async () => {
    const { service, agenda } = buildService("production");

    await service.onModuleInit();

    expect(agenda.every).toHaveBeenCalledWith(
      "0 3 * * *",
      "cleanup-file-uploads",
    );
  });

  it("defines the cleanup-file-uploads job handler outside development", async () => {
    const { service, agenda } = buildService("production");

    await service.onModuleInit();

    expect(agenda.define).toHaveBeenCalledWith(
      "cleanup-file-uploads",
      expect.any(Function),
    );
  });

  it("never defines the upload cleanup or account purge handlers in development, so a copied jobs collection cannot run them", async () => {
    const { service, agenda } = buildService("development", [], [], {
      DRAFT_JOBS_IN_DEV: "true",
    });

    await service.onModuleInit();

    const defined = agenda.define.mock.calls.map(([name]) => name);
    expect(defined).not.toContain("cleanup-file-uploads");
    expect(defined).not.toContain("purge-deleted-accounts");
    expect(defined).toContain("skip-draft-pick");
  });

  it("runs draft jobs in development when DRAFT_JOBS_IN_DEV is true, without the recurring jobs", async () => {
    const { service, agenda, draftRepo } = buildService("development", [], [], {
      DRAFT_JOBS_IN_DEV: "true",
    });

    await service.onModuleInit();
    await service.onModuleDestroy();

    expect(draftRepo.findRunningTimed).toHaveBeenCalled();
    expect(agenda.start).toHaveBeenCalled();
    expect(agenda.every).not.toHaveBeenCalled();
  });

  it("starts the agenda client outside development", async () => {
    const { service, agenda } = buildService("production");

    await service.onModuleInit();

    expect(agenda.start).toHaveBeenCalled();
  });

  it("never starts the agenda client in development, including when scheduling", async () => {
    const { service, agenda } = buildService("development");

    await service.onModuleInit();
    await service.cancelSkipPick({ _id: "draft-1" } as any);
    await service.onModuleDestroy();

    expect(agenda.start).not.toHaveBeenCalled();
  });

  it("drops skip jobs on startup when the draft no longer has a running timer", async () => {
    const stored: StoredJob[] = [
      {
        _id: "job-a",
        name: "skip-draft-pick",
        nextRunAt: new Date("2026-01-01T00:00:30.000Z"),
        data: { draftId: "draft-1" },
      },
    ];
    const { service } = buildService("production", stored);

    await service.onModuleInit();

    expect(stored).toHaveLength(0);
  });

  it("recreates a missing skip job for a running draft whose deadline is ahead", async () => {
    const skipTime = new Date(Date.now() + 60_000);
    const { service, stored, draftEngine } = buildService("production", [], [
      {
        _id: "draft-1",
        tournamentId: "tournament-1",
        status: "IN_PROGRESS",
        noTimer: false,
        skipTime,
      },
    ]);

    await service.onModuleInit();

    const picks = stored.filter((job) => job.name === "skip-draft-pick");
    expect(picks).toHaveLength(1);
    expect(picks[0].nextRunAt).toEqual(skipTime);
    expect(draftEngine.restartClock).not.toHaveBeenCalled();
  });

  it("restarts the clock, never skips, when the deadline passed while the server was down", async () => {
    const overdue = {
      _id: "draft-1",
      tournamentId: "tournament-1",
      status: "IN_PROGRESS",
      noTimer: false,
      skipTime: new Date(Date.now() - 60_000),
    };
    const stored: StoredJob[] = [
      {
        _id: "job-a",
        name: "skip-draft-pick",
        nextRunAt: overdue.skipTime,
        data: { draftId: "draft-1", skipTime: overdue.skipTime },
      },
    ];
    const { service, draftEngine } = buildService("production", stored, [
      overdue,
    ]);

    await service.onModuleInit();

    expect(stored).toHaveLength(0);
    expect(draftEngine.restartClock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tournament-1" }),
      overdue,
    );
  });

  it("reconciles before the runner starts, so an overdue job cannot fire first", async () => {
    const { service, agenda, draftRepo } = buildService("production");
    const order: string[] = [];
    draftRepo.findRunningTimed.mockImplementation(async () => {
      order.push("reconcile");
      return [];
    });
    (agenda.start as jest.Mock).mockImplementation(async () => {
      order.push("start");
    });

    await service.onModuleInit();

    expect(order[0]).toBe("reconcile");
    expect(order.indexOf("start")).toBe(order.length - 1);
  });
});

describe("AgendaService skip-job scheduling", () => {
  const tournament = { id: "tournament-1" } as any;

  function buildDraft(overrides: Record<string, unknown> = {}) {
    return {
      _id: "draft-1",
      name: "Spring Draft",
      status: "IN_PROGRESS",
      noTimer: false,
      skipTime: new Date(Date.now() + 30_000),
      ...overrides,
    } as any;
  }

  it("keeps exactly one skip job no matter how often it is rescheduled", async () => {
    const { service, stored } = buildService("production");
    const draft = buildDraft();

    await service.resumeSkipPick(tournament, draft);
    draft.skipTime = new Date(Date.now() + 90_000);
    await service.resumeSkipPick(tournament, draft);
    await service.resumeSkipPick(tournament, draft);

    const picks = stored.filter((job) => job.name === "skip-draft-pick");
    expect(picks).toHaveLength(1);
    expect(picks[0].nextRunAt).toEqual(draft.skipTime);
  });

  it("collapses duplicates left behind by earlier builds, including ObjectId-typed draftIds", async () => {
    const stored: StoredJob[] = [
      {
        _id: "legacy-1",
        name: "skip-draft-pick",
        nextRunAt: new Date(Date.now() + 10_000),
        data: { draftId: { toString: () => "draft-1" } },
      },
      {
        _id: "legacy-2",
        name: "skip-draft-pick",
        nextRunAt: new Date(Date.now() + 20_000),
        data: { draftId: "draft-1" },
      },
    ];
    const { service } = buildService("production", stored);

    await service.resumeSkipPick(tournament, buildDraft());

    expect(stored.filter((job) => job.name === "skip-draft-pick")).toHaveLength(
      1,
    );
  });

  it("deletes every job for the draft when the timer is paused", async () => {
    const { service, stored } = buildService("production");
    const draft = buildDraft({ skipTime: new Date(Date.now() + 3 * 60 * 60_000) });

    await service.resumeSkipPick(tournament, draft);
    expect(stored.length).toBeGreaterThan(0);

    draft.status = "PAUSED";
    draft.skipTime = undefined;
    await service.cancelSkipPick(draft);

    expect(stored).toHaveLength(0);
  });

  it("schedules a one-hour reminder only when more than an hour remains", async () => {
    const { service, stored } = buildService("production");

    await service.resumeSkipPick(
      tournament,
      buildDraft({ skipTime: new Date(Date.now() + 30_000) }),
    );
    expect(stored.some((job) => job.name === "skip-draft-reminder")).toBe(false);

    await service.resumeSkipPick(
      tournament,
      buildDraft({ skipTime: new Date(Date.now() + 3 * 60 * 60_000) }),
    );
    expect(
      stored.filter((job) => job.name === "skip-draft-reminder"),
    ).toHaveLength(1);
  });

  it("removes the reminder once the skip time moves inside the last hour", async () => {
    const { service, stored } = buildService("production");
    const draft = buildDraft({ skipTime: new Date(Date.now() + 3 * 60 * 60_000) });

    await service.resumeSkipPick(tournament, draft);
    draft.skipTime = new Date(Date.now() + 30_000);
    await service.resumeSkipPick(tournament, draft);

    expect(stored.some((job) => job.name === "skip-draft-reminder")).toBe(false);
  });

  it("leaves no jobs for a turn that is waiting past its deadline", async () => {
    const { service, stored } = buildService("production");
    const draft = buildDraft();

    await service.resumeSkipPick(tournament, draft);
    draft.timeUpFor = draft.skipTime;
    await service.resumeSkipPick(tournament, draft);

    expect(stored).toHaveLength(0);
  });

  it("cancels instead of scheduling when the draft runs without a timer", async () => {
    const { service, stored } = buildService("production");
    const draft = buildDraft();

    await service.resumeSkipPick(tournament, draft);
    draft.noTimer = true;
    await service.resumeSkipPick(tournament, draft);

    expect(stored).toHaveLength(0);
  });
});
