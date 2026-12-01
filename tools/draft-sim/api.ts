import { WriteStream } from "fs";

export type CallResult = {
  status: number;
  ok: boolean;
  body: any;
  ms: number;
  networkError?: string;
};

export type CallRecord = {
  at: string;
  actor: string;
  label: string;
  method: string;
  path: string;
  body?: unknown;
  status: number;
  ms: number;
  response?: unknown;
  networkError?: string;
};

export class Recorder {
  readonly calls: CallRecord[] = [];
  readonly serverErrors: CallRecord[] = [];
  networkErrors = 0;

  constructor(private readonly out: WriteStream) {}

  record(entry: CallRecord): void {
    this.calls.push(entry);
    if (entry.status >= 500) this.serverErrors.push(entry);
    if (entry.networkError) this.networkErrors += 1;
    this.out.write(`${JSON.stringify(entry)}\n`);
  }

  note(kind: string, detail: Record<string, unknown>): void {
    this.out.write(
      `${JSON.stringify({ at: new Date().toISOString(), note: kind, ...detail })}\n`,
    );
  }
}

export class Actor {
  constructor(
    readonly name: string,
    readonly sub: string | null,
    private readonly token: string | null,
    readonly ip: string,
    private readonly baseUrl: () => string,
    private readonly recorder: Recorder,
  ) {}

  headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-forwarded-for": this.ip,
    };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  async call(
    label: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<CallResult> {
    const started = Date.now();
    let status = 0;
    let parsed: any;
    let networkError: string | undefined;
    try {
      const response = await fetch(`${this.baseUrl()}${path}`, {
        method,
        headers: this.headers(),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      status = response.status;
      const text = await response.text();
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = text;
      }
    } catch (error) {
      networkError = error instanceof Error ? error.message : String(error);
    }
    const ms = Date.now() - started;
    const isRead = method === "GET";
    this.recorder.record({
      at: new Date(started).toISOString(),
      actor: this.name,
      label,
      method,
      path,
      body,
      status,
      ms,
      response: isRead && status < 400 ? undefined : parsed,
      networkError,
    });
    return {
      status,
      ok: status >= 200 && status < 300,
      body: parsed,
      ms,
      networkError,
    };
  }
}

export type StreamEvent = { type: string; data: any; at: number };

export class EventStream {
  readonly events: StreamEvent[] = [];
  connects = 0;
  private stopped = false;
  private controller?: AbortController;
  private listeners: ((event: StreamEvent) => void)[] = [];

  constructor(
    readonly name: string,
    private readonly url: () => string,
    private readonly headers: () => Record<string, string>,
  ) {}

  onEvent(listener: (event: StreamEvent) => void): void {
    this.listeners.push(listener);
  }

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.controller?.abort();
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      this.controller = new AbortController();
      try {
        const response = await fetch(this.url(), {
          headers: { ...this.headers(), accept: "text/event-stream" },
          signal: this.controller.signal,
        });
        if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
        this.connects += 1;
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1) {
            this.dispatch(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            boundary = buffer.indexOf("\n\n");
          }
        }
      } catch {
        if (this.stopped) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  private dispatch(block: string): void {
    let type = "message";
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    let parsed: any;
    try {
      parsed = JSON.parse(data.join("\n"));
    } catch {
      parsed = data.join("\n");
    }
    const event = { type, data: parsed, at: Date.now() };
    this.events.push(event);
    for (const listener of this.listeners) listener(event);
  }
}
