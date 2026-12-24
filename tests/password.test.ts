import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/db/schema";
import { createReset, useReset } from "@/lib/password-reset";
import { authenticate, createUser, getUser, updateUser } from "@/lib/users";

let db: Db;
let id: string;
const OLD = "old password 123";
beforeAll(async () => {
  const pg = new PGlite();
  await pg.exec(SCHEMA_SQL);
  db = { query: (t, p) => pg.query(t, p) as never, exec: async (t) => void (await pg.exec(t)) };
  id = (await createUser(db, { email: "a@x.co", name: "", role: "member", password: OLD })).id;
}, 30_000);
const version = async () => (await getUser(db, id))!.session_version;

describe("passwords", () => {
  it("ends open sessions when the password changes, not when the role does", async () => {
    const v = await version();
    await updateUser(db, id, { role: "admin" });
    expect(await version()).toBe(v);
    await updateUser(db, id, { password: "another password 1" });
    expect(await version()).toBe(v + 1);
  });

  it("resets with a link once, stores only its hash, and keeps the link after a rejected password", async () => {
    const { token } = (await createReset(db, "a@x.co"))!;
    expect(JSON.stringify((await db.query(`SELECT * FROM password_resets`)).rows)).not.toContain(token);
    await expect(useReset(db, token, "short")).rejects.toThrow(/12/);
    expect(await useReset(db, token, "brand new password")).toBe(id);
    expect(await authenticate(db, "a@x.co", "brand new password")).toBeTruthy();
    await expect(useReset(db, token, "yet another password")).rejects.toThrow(/already used/);
  });

  it("refuses unknown accounts, expired links, and links from before a password change", async () => {
    expect(await createReset(db, "nobody@x.co")).toBeNull();
    const a = (await createReset(db, "a@x.co"))!;
    await db.query(`UPDATE password_resets SET expires_at = now() - interval '1 minute'`);
    await expect(useReset(db, a.token, "a valid password 1")).rejects.toThrow(/expired/);
    const b = (await createReset(db, "a@x.co"))!;
    await updateUser(db, id, { password: "changed by an admin" });
    await expect(useReset(db, b.token, "a valid password 1")).rejects.toThrow(/expired/);
    await updateUser(db, id, { disabled: true });
    expect(await createReset(db, "a@x.co")).toBeNull();
  });
});
