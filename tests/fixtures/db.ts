import { PGlite } from "@electric-sql/pglite";
import type { Db } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/db/schema";

/** An empty in-memory database with the app's schema. */
export async function memoryDb(): Promise<Db> {
  const pg = new PGlite();
  const db: Db = {
    query: async (sql, params) => ({ rows: (await pg.query(sql, params as unknown[])).rows as never[] }),
    exec: async (sql) => void (await pg.exec(sql)),
  };
  await db.exec(SCHEMA_SQL);
  return db;
}
