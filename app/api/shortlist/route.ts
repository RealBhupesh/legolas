import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { addShortlist, listTeam, removeShortlist, shortlistView, updateShortlist } from "@/lib/db/deals";
import { crmState } from "@/lib/crm/hubspot";
import { cachedJson, json, requireSession, sameOrigin } from "@/lib/http";
import { STAGES } from "@/lib/pipeline-stages";
import { audit, getUser } from "@/lib/users";

export const runtime = "nodejs";
const Body = z.object({ company_id: z.string().min(1).max(64) });

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const db = await getDb();
  const [items, team, crm] = await Promise.all([shortlistView(db), listTeam(db), crmState(db)]);
  return cachedJson(req, { items, team, crm });
}

export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "company_id required" }, 400);
  const db = await getDb();
  try {
    await addShortlist(db, b.data.company_id);
  } catch {
    return json({ error: "unknown company" }, 404);
  }
  await audit(db, s.user.id, "shortlist.add", { type: "company", id: b.data.company_id });
  return json({ ok: true });
}

const Patch = z.object({ company_id: z.string().min(1).max(64), stage: z.enum(STAGES).optional(), owner_id: z.string().max(64).nullable().optional(), next_step: z.string().trim().max(200).nullable().optional(), due_on: z.iso.date().nullable().optional() });

/** Move a company to another stage, give it an owner, or set its next step and when it is due. */
export async function PATCH(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const b = Patch.safeParse(await req.json().catch(() => null));
  if (!b.success || Object.keys(b.data).length < 2) return json({ error: "Nothing to change." }, 400);
  const db = await getDb();
  const { company_id, ...change } = b.data;
  if (change.owner_id && !(await getUser(db, change.owner_id))) return json({ error: "unknown owner" }, 400);
  if (!(await updateShortlist(db, company_id, change))) return json({ error: "That company is not in the pipeline." }, 404);
  await audit(db, s.user.id, "shortlist.update", { type: "company", id: company_id }, change);
  return json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const id = req.nextUrl.searchParams.get("company_id");
  if (!id) return json({ error: "company_id required" }, 400);
  const db = await getDb();
  await removeShortlist(db, id);
  await audit(db, s.user.id, "shortlist.remove", { type: "company", id });
  return json({ ok: true });
}
