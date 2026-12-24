import { SCHEMA_SQL } from "./schema";

/**
 * One tiny interface over two backends:
 *  - DATABASE_URL set   -> node-postgres Pool (local Postgres in development).
 *  - DATABASE_URL empty -> embedded PGlite (real Postgres compiled to WASM) in ./.data/pglite,
 *                          so the app runs with zero setup. Never another project's database.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<void>;
}

const g = globalThis as unknown as { __dealDb?: Promise<Db> };

async function create(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  let db: Db;
  if (url) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_SIZE) || 5 });
    // Without a listener, a dropped idle connection (database restart, failover) kills the process.
    pool.on("error", (e) => console.error(JSON.stringify({ at: new Date().toISOString(), src: "db", event: "pool.error", error: e.message })));
    db = {
      query: async (sql, params) => {
        const r = await pool.query(sql, params as unknown[]);
        return { rows: r.rows };
      },
      exec: async (sql) => {
        await pool.query(sql);
      },
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const dir = process.env.PGLITE_DIR || `${process.cwd()}/.data/pglite`;
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const pg = new PGlite(dir);
    await pg.waitReady;
    db = {
      query: async (sql, params) => {
        const r = await pg.query(sql, params as unknown[]);
        return { rows: r.rows as never[] };
      },
      exec: async (sql) => {
        await pg.exec(sql);
      },
    };
  }
  // One implicit transaction: the lock makes web and worker processes that start together take turns.
  await db.exec(`SELECT pg_advisory_xact_lock(7236401);\n${SCHEMA_SQL}`);
  return db;
}

export function getDb(): Promise<Db> {
  if (!g.__dealDb) {
    g.__dealDb = create().catch((e) => {
      g.__dealDb = undefined;
      throw e;
    });
  }
  return g.__dealDb;
}

/**
 * Insert many rows with one statement per 1,000 rows. `columns` maps each column to its Postgres
 * type; values travel as one JSON parameter, so there is no placeholder limit to work around.
 * `onConflict` is raw SQL. Rows sharing a conflict key must be deduplicated by the caller.
 */
export async function insertMany<C extends string>(
  db: Db,
  table: string,
  columns: Record<C, string>,
  rows: Array<Record<NoInfer<C>, unknown>>,
  onConflict = "",
): Promise<void> {
  const names = Object.keys(columns).join(", ");
  const types = Object.entries(columns).map(([c, t]) => `${c} ${t}`).join(", ");
  for (let i = 0; i < rows.length; i += 1000) {
    await db.query(
      `INSERT INTO ${table} (${names}) SELECT ${names} FROM jsonb_to_recordset($1::jsonb) AS r(${types}) ${onConflict}`,
      [JSON.stringify(rows.slice(i, i + 1000))],
    );
  }
}

export function newId(prefix = ""): string {
  return `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}
