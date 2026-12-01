import { createSign, generateKeyPairSync, KeyObject } from "crypto";
import { createServer, Server } from "http";
import { AddressInfo } from "net";

export const SIM_AUDIENCE = "https://draft-sim.local/api";

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export class LocalIssuer {
  private readonly privateKey: KeyObject;
  private readonly jwk: Record<string, unknown>;
  private server?: Server;
  private port = 0;

  constructor(private readonly kid = "draft-sim") {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    this.privateKey = privateKey;
    this.jwk = {
      ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid,
      use: "sig",
      alg: "RS256",
    };
  }

  get issuer(): string {
    return `http://127.0.0.1:${this.port}/`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      if (req.url === "/.well-known/jwks.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [this.jwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(0, "127.0.0.1", resolve),
    );
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
  }

  mint(sub: string, lifetimeSeconds = 6 * 60 * 60): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: this.kid }),
    );
    const payload = base64url(
      JSON.stringify({
        sub,
        iss: this.issuer,
        aud: SIM_AUDIENCE,
        iat: now,
        exp: now + lifetimeSeconds,
      }),
    );
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    const signature = signer.sign(this.privateKey).toString("base64url");
    return `${header}.${payload}.${signature}`;
  }
}
