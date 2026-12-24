/**
 * Try the app with made-up data, no API keys and no setup:  npm run demo
 * Uses its own database in .data/demo, so it never touches your real one. Delete that folder to start again.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const port = process.env.PORT || "3000";
const env = {
  ...process.env,
  DEMO_MODE: "open",
  DATABASE_URL: "",
  PGLITE_DIR: `${process.cwd()}/.data/demo`,
  SESSION_SECRET: process.env.SESSION_SECRET || randomBytes(32).toString("hex"),
  WORKER_MODE: "inline",
  PORT: port,
};
const next = (...args) => spawnSync(process.execPath, ["node_modules/next/dist/bin/next", ...args], { stdio: "inherit", env }).status ?? 1;
const built = next("build");
if (built) process.exit(built);
console.log(`\nOpening the demo at http://localhost:${port}\n`);
process.exit(next("start", "-p", port));
