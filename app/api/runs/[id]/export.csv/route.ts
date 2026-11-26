import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runView } from "@/lib/db/repo";
import { runCsv } from "@/lib/export";
import { json, requireSession } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const { id } = await params;
  const db = await getDb();
  const view = await runView(db, id);
  if (!view) return json({ error: "not found" }, 404);
  await audit(db, s.user.id, "export.run_csv", { type: "run", id }, { rows: view.companies.length });
  const csv = runCsv(view.companies, view.financial, view.pages);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="run-${id}.csv"`,
      "x-content-type-options": "nosniff",
    },
  });
}
