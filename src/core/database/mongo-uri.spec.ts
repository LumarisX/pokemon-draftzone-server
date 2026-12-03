import { ConfigService } from "@nestjs/config";
import {
  buildMongoUri,
  describeMongoUri,
  isLocalMongoUri,
  LOCAL_MONGO_URI,
} from "./mongo-uri";

function config(values: Record<string, string>) {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

const ATLAS =
  "mongodb+srv://user:pass@draftzonedatabase.5nc6cbu.mongodb.net/draftzone?retryWrites=true&w=majority&appName=DraftzoneDatabase";

describe("buildMongoUri", () => {
  it("uses MONGODB_URI when it is set", () => {
    const uri = buildMongoUri(
      config({
        MONGODB_URI: "mongodb://localhost:27017/test",
        MONGODB_USER: "user",
        MONGODB_PASS: "pass",
      }),
    );
    expect(uri).toBe("mongodb://localhost:27017/test");
  });

  it("builds the Atlas uri and encodes the user and password otherwise", () => {
    const uri = buildMongoUri(
      config({ MONGODB_USER: "us er", MONGODB_PASS: "p@ss:w/rd#?" }),
    );
    expect(uri).toBe(
      "mongodb+srv://us%20er:p%40ss%3Aw%2Frd%23%3F@draftzonedatabase.5nc6cbu.mongodb.net/draftzone?retryWrites=true&w=majority&appName=DraftzoneDatabase",
    );
  });

  describe("PDZ_DATABASE", () => {
    it("prod ignores a local MONGODB_URI", () => {
      const uri = buildMongoUri(
        config({
          PDZ_DATABASE: "prod",
          MONGODB_URI: "mongodb://127.0.0.1:27017/draftzone_dev",
          MONGODB_USER: "user",
          MONGODB_PASS: "pass",
        }),
      );
      expect(uri).toBe(ATLAS);
    });

    it("local uses MONGODB_URI when it is local", () => {
      expect(
        buildMongoUri(
          config({
            PDZ_DATABASE: "local",
            MONGODB_URI: "mongodb://localhost:27017/draftzone_test",
          }),
        ),
      ).toBe("mongodb://localhost:27017/draftzone_test");
    });

    it("local falls back to the local dev copy", () => {
      expect(buildMongoUri(config({ PDZ_DATABASE: "local" }))).toBe(
        LOCAL_MONGO_URI,
      );
    });

    it("local refuses a remote MONGODB_URI", () => {
      expect(() =>
        buildMongoUri(config({ PDZ_DATABASE: "local", MONGODB_URI: ATLAS })),
      ).toThrow("not a local database");
    });

    it("refuses an unknown target", () => {
      expect(() => buildMongoUri(config({ PDZ_DATABASE: "staging" }))).toThrow(
        'PDZ_DATABASE must be "local" or "prod"',
      );
    });
  });
});

describe("isLocalMongoUri", () => {
  it("accepts loopback hosts only", () => {
    expect(isLocalMongoUri("mongodb://127.0.0.1:27017/draftzone_dev")).toBe(true);
    expect(isLocalMongoUri("mongodb://localhost/x?directConnection=true")).toBe(true);
    expect(isLocalMongoUri(ATLAS)).toBe(false);
    expect(isLocalMongoUri("mongodb://127.0.0.1,db.example.com/x")).toBe(false);
  });
});

describe("describeMongoUri", () => {
  it("names the host and database without the credentials", () => {
    expect(describeMongoUri(ATLAS)).toBe(
      "draftzonedatabase.5nc6cbu.mongodb.net/draftzone",
    );
    expect(describeMongoUri("mongodb://127.0.0.1:27017/draftzone_dev")).toBe(
      "127.0.0.1/draftzone_dev",
    );
  });
});
