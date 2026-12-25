/**
 * Starts the background worker inside the web server when WORKER_MODE resolves to "inline".
 * Default: inline with the embedded database (it allows only one process), external when
 * DATABASE_URL points at a shared Postgres and `npm run worker` runs separately.
 * The NEXT_RUNTIME check must wrap the import so the edge build drops the database code.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.DEMO_MODE) await (await import("./lib/demo/seed")).prepareDemo();
    const mode = process.env.WORKER_MODE || (process.env.DATABASE_URL ? "external" : "inline");
    if (mode === "inline") {
      const { startInlineWorker } = await import("./lib/jobs/worker");
      startInlineWorker();
    }
  }
}
