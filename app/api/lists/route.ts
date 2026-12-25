import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { cachedJson, json, requireSession, sameOrigin } from "@/lib/http";
import { MAX_LIST_ROWS } from "@/lib/list-csv";
import { createList, listLists } from "@/lib/lists";
import { audit } from "@/lib/users";

export const runtime = "nodejs";
const text = z.string().max(200).optional();
const Body = z.object({
  name: z.string().trim().min(1).max(80),
  rows: z.array(z.object({ name: z.string().trim().min(1).max(200), website: text, city: text, state: text, phone: text })).min(1).max(MAX_LIST_ROWS),
});

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  return cachedJson(req, { lists: await listLists(await getDb()) });
}

export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: `Give the list a name and between 1 and ${MAX_LIST_ROWS.toLocaleString("en-US")} companies.` }, 400);
  const db = await getDb();
  const r = await createList(db, s.user.id, b.data.name, b.data.rows);
  await audit(db, s.user.id, "list.import", { type: "list", id: r.id }, { name: b.data.name, rows: b.data.rows.length, companies: r.companies, matched: r.matched });
  return json(r, 201);
}
