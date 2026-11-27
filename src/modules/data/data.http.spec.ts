import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import http from "http";
import { AddressInfo } from "net";
import { brotliDecompressSync, gunzipSync } from "zlib";
import { DataModule } from "./data.module";

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

const RULESET = encodeURIComponent("Kanto Dex");

describe("data routes over HTTP", () => {
  let app: INestApplication;
  let port: number;

  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<Reply>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }),
          );
        })
        .on("error", reject);
    });

  const json = (reply: Reply) => {
    const encoding = reply.headers["content-encoding"];
    const body =
      encoding === "br"
        ? brotliDecompressSync(reply.body)
        : encoding === "gzip"
          ? gunzipSync(reply.body)
          : reply.body;
    return JSON.parse(body.toString());
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [DataModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, "127.0.0.1");
    port = (app.getHttpServer().address() as AddressInfo).port;
  }, 60_000);

  afterAll(() => app?.close());

  it("sends the lean list brotli-compressed with a validator", async () => {
    const reply = await get(`/data/pokemon?ruleset=${RULESET}&learns=false`, {
      "accept-encoding": "gzip, deflate, br",
    });

    expect(reply.status).toBe(200);
    expect(reply.headers["content-encoding"]).toBe("br");
    expect(reply.headers["content-type"]).toMatch(/application\/json/);
    expect(reply.headers["cache-control"]).toBe("public, no-cache");
    expect(reply.headers["vary"]).toMatch(/Accept-Encoding/);
    expect(reply.headers["etag"]).toMatch(/^"[\w-]{32}"$/);
    const list = json(reply);
    expect(list).toHaveLength(151);
    expect(list[0]).not.toHaveProperty("learns");
  }, 60_000);

  it("answers a matching validator with 304 and no body", async () => {
    const first = await get(`/data/pokemon?ruleset=${RULESET}&learns=false`);
    const second = await get(`/data/pokemon?ruleset=${RULESET}&learns=false`, {
      "if-none-match": first.headers["etag"] as string,
    });

    expect(second.status).toBe(304);
    expect(second.body).toHaveLength(0);
  });

  it("falls back to gzip, then to plain JSON", async () => {
    const gzip = await get(`/data/pokemon?ruleset=${RULESET}&learns=false`, {
      "accept-encoding": "gzip",
    });
    const plain = await get(`/data/pokemon?ruleset=${RULESET}&learns=false`);

    expect(gzip.headers["content-encoding"]).toBe("gzip");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(json(gzip)).toEqual(json(plain));
  });

  it("still includes learnsets for callers that do not opt out", async () => {
    const list = json(await get(`/data/pokemon?ruleset=${RULESET}`));

    expect(list.find((p: { id: string }) => p.id === "pikachu").learns).toContain("Thunderbolt");
  }, 60_000);

  it("serves learnsets that name the same moves as the full list", async () => {
    const full: { id: string; learns: string[] }[] = json(await get(`/data/pokemon?ruleset=${RULESET}`));
    const reply = await get(`/data/learnsets?ruleset=${RULESET}`, { "accept-encoding": "br" });
    const { moves, learnsets } = json(reply);

    expect(reply.headers["content-encoding"]).toBe("br");
    expect(Object.keys(learnsets)).toHaveLength(full.length);
    for (const pokemon of full) {
      const names = learnsets[pokemon.id].map((index: number) => moves[index].name);
      expect([pokemon.id, names.sort()]).toEqual([pokemon.id, [...pokemon.learns].sort()]);
    }
  }, 60_000);

  it("refuses learnsets without a ruleset", async () => {
    const reply = await get("/data/learnsets");

    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(reply.status).toBeLessThan(500);
  });
});
