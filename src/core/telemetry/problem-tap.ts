import { currentRequest } from "@core/request/request-context";

export type ServerProblemSource = "server" | "job" | "discord";

export interface ServerProblem {
  source: ServerProblemSource;
  message: string;
  where: string;
  stack: string;
}

const WAITING_LIMIT = 200;
const IGNORED_CONTEXTS = new Set(["ValidationPipe"]);
const DISCORD_POST_FAILED = "Failed to send message to channel";

let waiting: ServerProblem[] = [];

function stackText(info: Record<string, unknown>): string {
  const [first] = Array.isArray(info.stack) ? info.stack : [info.stack];
  const held = first ?? info.context;
  if (held instanceof Error) return held.stack ?? held.message;
  return typeof held === "string" && first ? held : "";
}

export function tapProblem(info: Record<string, unknown>): void {
  const message = String(info.message ?? "");
  const discordFailure =
    info.level === "warn" && message.startsWith(DISCORD_POST_FAILED);
  if (info.level !== "error" && info.level !== "fatal" && !discordFailure)
    return;

  const context = typeof info.context === "string" ? info.context : "";
  if (IGNORED_CONTEXTS.has(context) || waiting.length >= WAITING_LIMIT) return;

  const stack = stackText(info);
  waiting.push({
    source: discordFailure
      ? "discord"
      : context === "AgendaService"
        ? "job"
        : "server",
    message: discordFailure
      ? `${DISCORD_POST_FAILED}: ${stack.split("\n")[0] || "unknown"}`
      : message,
    where: currentRequest()?.endpoint() ?? (context || "Server"),
    stack,
  });
}

export function takeProblems(): ServerProblem[] {
  const taken = waiting;
  waiting = [];
  return taken;
}
