import { ChildProcess, spawn } from "child_process";
import { createWriteStream, WriteStream } from "fs";
import { join } from "path";

export type ServerOptions = {
  port: number;
  mongoUri: string;
  issuer: string;
  audience: string;
  clockScale: number;
  logFile: string;
};

const READY_LINE = "successfully running on port";
const SERVER_ROOT = join(__dirname, "..", "..");

export class SimServer {
  private child?: ChildProcess;
  private log: WriteStream;
  private starts = 0;
  readonly errorLines: string[] = [];

  constructor(private readonly options: ServerOptions) {
    this.log = createWriteStream(options.logFile, { flags: "a" });
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.options.port}`;
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null;
  }

  async start(timeoutMs = 180_000): Promise<number> {
    const started = Date.now();
    this.starts += 1;
    this.log.write(`\n===== start #${this.starts} at ${new Date().toISOString()} =====\n`);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(this.options.port),
      NODE_ENV: "development",
      MONGODB_URI: this.options.mongoUri,
      AUTH0_ISSUER: this.options.issuer,
      AUTH0_AUDIENCE: this.options.audience,
      ACCOUNT_ID_MODE: "auth0",
      DISCORD_DISABLED: "true",
      DISCORD_TOKEN: "",
      AWS_ACCESS_KEY_ID: "",
      AWS_SECRET_ACCESS_KEY: "",
      GEMINI_API_KEY: "",
      DRAFT_JOBS_IN_DEV: "true",
      DRAFT_CLOCK_SCALE: String(this.options.clockScale),
      SWAGGER_ENABLED: "false",
      TRUST_PROXY_HOPS: "1",
      TS_NODE_TRANSPILE_ONLY: "true",
      FORCE_COLOR: "0",
    };
    const child = spawn(
      process.execPath,
      ["-r", "ts-node/register", "-r", "tsconfig-paths/register", "src/main.ts"],
      { cwd: SERVER_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    this.child = child;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Server did not start within ${timeoutMs / 1000}s`));
      }, timeoutMs);
      const onData = (chunk: Buffer) => {
        const text = chunk.toString();
        this.log.write(text);
        for (const raw of text.split(/\r?\n/)) {
          const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
          if (/^\S+ \S+ error: /.test(line)) this.errorLines.push(line.trim());
        }
        if (text.includes(READY_LINE)) {
          clearTimeout(timer);
          resolve();
        }
      };
      child.stdout!.on("data", onData);
      child.stderr!.on("data", onData);
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited during startup (code ${code})`));
      });
    });
    child.removeAllListeners("exit");
    child.once("exit", (code, signal) => {
      this.log.write(`\n===== exited code=${code} signal=${signal} =====\n`);
    });
    return Date.now() - started;
  }

  async kill(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGKILL");
    });
    this.log.write(`\n===== killed at ${new Date().toISOString()} =====\n`);
  }

  async close(): Promise<void> {
    await this.kill();
    await new Promise<void>((resolve) => this.log.end(resolve));
  }
}
