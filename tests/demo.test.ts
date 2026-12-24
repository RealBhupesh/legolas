import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { companyView, shortlistView } from "@/lib/db/deals";
import { listRuns, runView } from "@/lib/db/repo";
import { DEMO_USER, demoMode } from "@/lib/demo/mode";
import { prepareDemo, seedDemo } from "@/lib/demo/seed";
import { createSessionCookie } from "@/lib/auth";
import { requireSession } from "@/lib/http";
import { marketCompanies } from "@/lib/market/view";
import { memoryDb } from "./fixtures/db";

let db: Db;
beforeAll(async () => {
  db = await memoryDb();
  await seedDemo(db, new Date("2026-06-01T12:00:00Z"));
  (globalThis as unknown as { __dealDb: Promise<Db> }).__dealDb = Promise.resolve(db);
});
afterEach(() => vi.unstubAllEnvs());

describe("demo", () => {
  it("fills every screen", async () => {
    expect((await marketCompanies(db, { kind: "business" })).total).toBe(240);
    expect((await marketCompanies(db, { signals: "strong" })).total).toBeGreaterThan(5);
    const pipeline = (await shortlistView(db)) as Array<{ company_id: string; next_step: string | null; due_on: string | null }>;
    expect(pipeline).toHaveLength(5);
    const first = pipeline.find((p) => p.next_step?.startsWith("Call back"))!;
    expect(first.due_on).toBe("2026-05-31");
    expect(await companyView(db, first.company_id)).toMatchObject({ contacts: [{ name: "Robin Example" }], notes: [{}] });
    const [run] = (await listRuns(db)) as Array<{ id: string }>;
    const groups = ((await runView(db, run.id))!.companies as Array<{ result_group: string }>).map((c) => c.result_group);
    expect(groups).toContain("confirmed");
    const [digest] = (await db.query<{ content: { due: unknown[]; pipeline: unknown[] } }>(`SELECT content FROM digests`)).rows;
    expect(digest.content.due).toHaveLength(3);
    expect(digest.content.pipeline.length).toBeGreaterThan(0);
  });

  it("leaves a database that is already in use alone", async () => {
    const before = await db.query(`SELECT COUNT(*) FROM companies`);
    await prepareDemo();
    expect(await db.query(`SELECT COUNT(*) FROM companies`)).toEqual(before);
  });

  it("refuses every change in a read-only demo, and treats an unknown mode as read-only", async () => {
    vi.stubEnv("SESSION_SECRET", "x".repeat(32));
    const { value } = await createSessionCookie(DEMO_USER, 1);
    const ask = async (method: string) => {
      const r = await requireSession(new NextRequest("http://x/api/runs", { method, headers: { cookie: `dd_session=${value}` } }));
      return "sessionId" in r ? 200 : r.status;
    };
    vi.stubEnv("DEMO_MODE", "yes");
    expect(demoMode()).toBe("readonly");
    expect([await ask("GET"), await ask("POST"), await ask("PATCH"), await ask("DELETE")]).toEqual([200, 403, 403, 403]);
    vi.stubEnv("DEMO_MODE", "open");
    expect(await ask("POST")).toBe(200);
    vi.stubEnv("DEMO_MODE", "");
    expect([demoMode(), await ask("POST")]).toEqual([null, 200]);
  });
});
