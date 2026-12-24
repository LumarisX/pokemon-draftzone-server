import { BusinessExceptionFilter } from "@core/filters/business-exception.filter";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { takeProblems, tapProblem } from "@core/telemetry/problem-tap";
import {
  Controller,
  Get,
  INestApplication,
  Logger,
  MiddlewareConsumer,
  Module,
  Param,
  ValidationPipe,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { text } from "express";
import { AddressInfo } from "net";
import { CounterRow } from "./domain/counter-buffer";
import { RequestMetricsMiddleware } from "./request-metrics.middleware";
import { TelemetryAlertsService } from "./telemetry-alerts.service";
import { TelemetryController } from "./telemetry.controller";
import { ProblemSighting, TelemetryRepository } from "./telemetry.repository";
import { TelemetryService } from "./telemetry.service";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

@Controller("things")
class ThingsController {
  @Get(":thingSlug")
  one(@Param("thingSlug") slug: string) {
    if (slug === "missing") throw new PDZError(ErrorCodes.LEAGUE.NOT_FOUND);
    if (slug === "broken") {
      tapProblem({ level: "error", message: "It broke", stack: ["Error: x"] });
      throw new Error("It broke");
    }
    return { slug };
  }
}

const repository = {
  addCounts: jest.fn(async (_rows: CounterRow[]) => undefined),
  recordSighting: jest.fn(async (_seen: ProblemSighting) => "new" as const),
};
const discord = {
  isEnabled: jest.fn(() => true),
  sendMessage: jest.fn(async () => true),
};
const settings: Record<string, string | undefined> = {};
const config = { get: (key: string) => settings[key] };

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }])],
  controllers: [ThingsController, TelemetryController],
  providers: [
    TelemetryService,
    { provide: TelemetryRepository, useValue: repository },
    { provide: ConfigService, useValue: config },
    {
      provide: TelemetryAlertsService,
      useFactory: () =>
        new TelemetryAlertsService(discord as never, config as never),
    },
  ],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestMetricsMiddleware).forRoutes("{*path}");
    consumer
      .apply(text({ type: "text/plain", limit: "32kb" }))
      .forRoutes(TelemetryController);
  }
}

describe("telemetry over HTTP", () => {
  let app: INestApplication;
  let telemetry: TelemetryService;
  let base: string;

  const saved = () => repository.addCounts.mock.calls.flatMap(([rows]) => rows);
  const send = (body: unknown, userAgent = CHROME) =>
    fetch(`${base}/telemetry`, {
      method: "POST",
      headers: { "content-type": "text/plain", "user-agent": userAgent },
      body: JSON.stringify(body),
    });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    takeProblems();
    jest.clearAllMocks();
    settings.TELEMETRY = "on";
    const module = await Test.createTestingModule({
      imports: [TestModule],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalFilters(new BusinessExceptionFilter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0);
    telemetry = app.get(TelemetryService);
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it("times requests by route pattern and never by address", async () => {
    await fetch(`${base}/things/kanto`);
    await fetch(`${base}/things/johto`);
    await telemetry.flush();

    const requests = saved().filter(({ kind }) => kind === "request");
    expect(requests).toHaveLength(1);
    expect(requests[0].name).toBe("GET /things/:thingSlug");
    expect(
      Object.values(requests[0].counts).reduce((a, b) => a + b, 0),
    ).toBe(2);
    expect(JSON.stringify(saved())).not.toContain("kanto");
  });

  it("counts refusals and gives the request an ID", async () => {
    const response = await fetch(`${base}/things/missing`);
    const body = await response.json();
    await telemetry.flush();

    expect(body.meta.requestId).toBe(response.headers.get("x-request-id"));
    expect(body.meta.requestId).toMatch(/^[0-9a-f]{12}$/);
    expect(saved()).toContainEqual(
      expect.objectContaining({ kind: "refusal", name: "LR-001" }),
    );
  });

  it("records a server error against its endpoint", async () => {
    await fetch(`${base}/things/broken`);
    await telemetry.flush();

    expect(repository.recordSighting).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "server",
        message: "It broke",
        where: "GET /things/:thingSlug",
      }),
    );
  });

  it("accepts a browser batch, and does not count its own request", async () => {
    const response = await send({
      version: "v1",
      device: "desktop",
      signedIn: false,
      counts: [{ kind: "page", name: "planner" }],
      crashes: [{ type: "TypeError", message: "boom", page: "planner" }],
    });
    await telemetry.flush();

    expect(response.status).toBe(204);
    expect(saved().map(({ kind }) => kind).sort()).toEqual(["crash", "page"]);
    expect(repository.recordSighting).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "browser",
        browsers: { "Chrome on Windows": 1 },
      }),
    );
  });

  it("ignores bots, junk, and everything when switched off", async () => {
    const batch = {
      version: "v1",
      device: "desktop",
      counts: [{ kind: "load" }],
    };
    await send(batch, "Googlebot/2.1");
    expect((await send("junk")).status).toBe(204);
    settings.TELEMETRY = "off";
    await send(batch);
    settings.TELEMETRY = "on";
    await telemetry.flush();
    expect(saved()).toEqual([]);
  });

  it("saves what it holds on shutdown", async () => {
    await fetch(`${base}/things/kanto`);
    await app.close();
    expect(saved()).not.toEqual([]);
  });

  it("posts at most five new problems an hour", async () => {
    for (let i = 0; i < 9; i++)
      tapProblem({
        level: "error",
        message: `Broken ${"abcdefghi"[i].repeat(3)}`,
        context: "Somewhere",
      });
    await telemetry.flush();
    expect(repository.recordSighting).toHaveBeenCalledTimes(9);
    expect(discord.sendMessage).toHaveBeenCalledTimes(5);
  });

  it("keeps running when saving fails", async () => {
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    repository.addCounts.mockRejectedValueOnce(new Error("down"));
    await fetch(`${base}/things/kanto`);
    await expect(telemetry.flush()).resolves.toBeUndefined();
  });
});

describe("tapProblem", () => {
  beforeEach(() => void takeProblems());

  it("sorts job and Discord failures, and skips refused forms", () => {
    tapProblem({ level: "error", message: "a", context: "AgendaService" });
    tapProblem({
      level: "warn",
      message: "Failed to send message to channel 123",
      context: new Error("Missing Access"),
    });
    tapProblem({ level: "error", message: "b", context: "ValidationPipe" });
    tapProblem({ level: "warn", message: "c", context: "Other" });
    expect(takeProblems()).toEqual([
      expect.objectContaining({ source: "job", message: "a" }),
      expect.objectContaining({
        source: "discord",
        message: "Failed to send message to channel: Error: Missing Access",
      }),
    ]);
  });
});
