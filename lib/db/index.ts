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
    const pool = new Pool({ connectionString: url, max: 5 });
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
  await db.exec(SCHEMA_SQL);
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

export function newId(prefix = ""): string {
  return `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}
