import { escapeMarkdown, time } from "discord.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SHORT_ROUND_SHARE = 0.25;
const MESSAGE_LIMIT = 2000;
const MENTION = /^<@\d{17,20}>$/;

export type PostSide = { name: string; tag?: string | null; dropped?: boolean };

export type PostMatch = {
  side1: PostSide;
  side2: PostSide;
  state: "open" | "reported" | "done";
  score?: { side1: number; side2: number };
  deadline?: Date | null;
};

export type PostGroup = { name: string | null; matches: PostMatch[] };

type PostRound = { matchDeadline?: Date | null };

export function plain(text: string): string {
  return escapeMarkdown(text, { maskedLink: true })
    .replace(/@/g, "@\u200b")
    .replace(/\s+/g, " ")
    .trim();
}

export function reminderLead(
  rounds: readonly PostRound[],
  index: number,
  seasonStart?: Date | null,
): number {
  const end = rounds[index]?.matchDeadline?.getTime();
  const start = (
    index > 0 ? rounds[index - 1]?.matchDeadline : seasonStart
  )?.getTime();
  if (end === undefined || start === undefined || end <= start) return DAY_MS;
  return Math.min(DAY_MS, (end - start) * SHORT_ROUND_SHARE);
}

export function reminderDue(
  deadline: Date | null,
  lead: number,
  now: Date,
): boolean {
  if (!deadline) return false;
  const left = deadline.getTime() - now.getTime();
  return left > 0 && left <= lead;
}

function sideText(side: PostSide, ping: boolean): string {
  const name = `**${plain(side.name)}**`;
  if (side.dropped) return `${name} (dropped)`;
  if (!ping || !side.tag) return name;
  return `${name} (${MENTION.test(side.tag) ? side.tag : plain(side.tag)})`;
}

export function matchLine(match: PostMatch): string {
  const ping = match.state === "open";
  const [one, two] = [sideText(match.side1, ping), sideText(match.side2, ping)];
  if (match.state === "done")
    return match.score
      ? `- ${one} ${match.score.side1} – ${match.score.side2} ${two}`
      : `- ${one} vs ${two}, settled`;
  const line = `- ${one} vs ${two}`;
  if (match.state === "reported") return `${line}, result in review`;
  return match.deadline ? `${line}, due ${time(match.deadline, "f")}` : line;
}

export function splitMessage(
  lines: readonly string[],
  limit = MESSAGE_LIMIT,
): string[] {
  const messages: string[] = [];
  let current = "";
  for (const line of lines) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length <= limit) {
      current = next;
      continue;
    }
    if (current) messages.push(current);
    current = line.slice(0, limit);
  }
  if (current) messages.push(current);
  return messages;
}

function dueText(deadline: Date): string {
  return `${time(deadline, "F")} (${time(deadline, "R")})`;
}

export function roundPost(post: {
  tournament: string;
  round: string;
  deadline: Date | null;
  groups: readonly PostGroup[];
  url: string;
  again: boolean;
  now: Date;
}): string[] {
  const round = `**${plain(post.round)}** of **${plain(post.tournament)}**`;
  const lines = [post.again ? `Matches for ${round}` : `${round} has started!`];
  if (post.deadline && post.deadline > post.now)
    lines.push(`Matches are due ${dueText(post.deadline)}.`);
  const named = post.groups.length > 1;
  for (const group of post.groups) {
    if (named && group.name) lines.push(`__${plain(group.name)}__`);
    lines.push(...group.matches.map(matchLine));
  }
  lines.push(`<${post.url}>`);
  return splitMessage(lines);
}

export function reminderPost(post: {
  tournament: string;
  round: string;
  deadline: Date;
  matches: readonly PostMatch[];
  url: string;
}): string[] {
  return splitMessage([
    `Still to play in **${plain(post.round)}** of **${plain(post.tournament)}**, due ${dueText(post.deadline)}:`,
    ...post.matches.map(matchLine),
    `<${post.url}>`,
  ]);
}
