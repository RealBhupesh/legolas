import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const port = args[0] ?? "3100";
if (args.length > 1 || !/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
  console.error("Usage: npm run demo -- [port between 1024 and 65535]");
  process.exit(2);
}

const data = join(root, ".data");
mkdirSync(data, { recursive: true, mode: 0o700 });
const demoDir = mkdtempSync(join(data, "fixture-demo-"));
const password = randomBytes(18).toString("base64url");
const env = {
  ...process.env,
  NODE_ENV: "development",
  DATABASE_URL: "",
  PGLITE_DIR: demoDir,
  GROQ_API_KEY: "",
  TAVILY_API_KEY: "",
  SOCRATA_APP_TOKEN: "",
  // Do not run background jobs or collect Next telemetry in the fixture demo.
  WORKER_MODE: "external",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO: "1",
  APP_PASSWORD: password,
  SESSION_SECRET: randomBytes(32).toString("hex"),
};

const opts = { cwd: root, env, stdio: "inherit" };
const seed = spawnSync(process.execPath, ["--import", "tsx", "scripts/seed-demo.ts"], opts);
if (seed.status !== 0) {
  console.error(seed.error?.message ?? "Fixture setup failed; no server was started.");
  process.exit(seed.status ?? 1);
}

console.log(`\nLocal fixture demo: http://127.0.0.1:${port}`);
console.log("First sign-in: demo@example.invalid");
console.log(`Demo password: ${password}`);
console.log("Open the DEMO DATA run under Recent runs. Live research is not available in this demo.");
console.log(`Isolated data directory: ${demoDir}\n`);

const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", port], opts);
server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
server.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.kill(signal));
}
