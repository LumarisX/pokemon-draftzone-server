import { readFileSync } from "fs";
import path from "path";

function readVersion(): string {
  try {
    const text = readFileSync(
      path.join(__dirname, "..", "version.txt"),
      "utf8",
    ).trim();
    return /^[\w.-]{1,40}$/.test(text) ? text : "dev";
  } catch {
    return "dev";
  }
}

export const SERVER_VERSION = readVersion();
