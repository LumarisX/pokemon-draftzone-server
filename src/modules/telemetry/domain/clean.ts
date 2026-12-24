import { createHash } from "crypto";

const KEEP_AFTER = /(reading|setting|property|evaluating|calling) $/i;
const QUOTED = /(^|[\s([{=:,])(['"`])(.{1,300}?)\2(?=$|[\s)\]}.,:;])/g;

export function cleanText(text: string, max = 300): string {
  const cleaned = text
    .slice(0, 4000)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`)]+/gi, "[address]")
    .replace(/\b(?:auth0|google-oauth2|oauth2|discord)\|[^\s,;)]+/gi, "[account]")
    .replace(/[^\s@'"`]+@[^\s@'"`]+\.[^\s@'"`]+/g, "[email]")
    .replace(QUOTED, (match, before: string, _quote, _value, offset: number, whole: string) =>
      KEEP_AFTER.test(whole.slice(0, offset) + before)
        ? match
        : `${before}[text]`,
    )
    .replace(/\b(?=\w*\d)(?=\w*[a-z])\w{8,}\b/gi, "[id]")
    .replace(/\d{5,}/g, "[number]")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

export function serverStack(stack: string): string[] {
  return stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, 15)
    .map((line) => line.slice(0, 240));
}

export function errorType(stack: string): string {
  return /^(\w*(?:Error|Exception))\b/.exec(stack)?.[1] ?? "Error";
}

export function problemKey(
  source: string,
  type: string,
  message: string,
  where: string,
): string {
  const grouped = message
    .replace(/(^|[^\w$.])[\w$]{1,2}(?=\.)/g, "$1_")
    .replace(/\d+/g, "0");
  return createHash("sha256")
    .update([source, type, grouped, where].join("\n"))
    .digest("hex")
    .slice(0, 24);
}
