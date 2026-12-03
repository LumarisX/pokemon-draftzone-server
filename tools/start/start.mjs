import { spawn } from "node:child_process";

const [target, ...rest] = process.argv.slice(2);

if (target !== "local" && target !== "prod") {
  console.error("Usage: node tools/start/start.mjs local|prod [--debug]");
  process.exit(1);
}

if (target === "prod")
  console.warn(
    "\n  Starting against the PRODUCTION database. Every write is real.\n",
  );

const args = ["nest", "start", "--watch", ...rest];
const child = spawn("npx", args, {
  stdio: "inherit",
  shell: true,
  env: { ...process.env, PDZ_DATABASE: target },
});

for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));

child.on("exit", (code) => process.exit(code ?? 0));
