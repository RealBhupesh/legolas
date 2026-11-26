import { runWorker } from "../lib/jobs/worker";

/**
 * Standalone worker for hosted setups: `npm run worker` next to `npm run start`, both with the
 * same DATABASE_URL. Run as many as the model rate limits allow. Stops cleanly on SIGTERM.
 */
if (!process.env.DATABASE_URL) {
  console.error(
    "DATABASE_URL is not set. With the embedded database the worker already runs inside the web server; " +
      "a separate worker needs a shared Postgres.",
  );
  process.exit(1);
}
const ctrl = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => ctrl.abort());
await runWorker({ name: "worker", signal: ctrl.signal });
process.exit(0);
