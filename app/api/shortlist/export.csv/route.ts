import type { NextRequest } from "next/server";
import { toCsv } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { shortlistView } from "@/lib/db/repo";
import { requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const items = (await shortlistView(await getDb())) as Array<Record<string, unknown>>;
  const csv = toCsv(
    ["company", "domain", "website", "hq_city", "hq_state", "group", "score", "group_reason", "flags", "thesis", "run_id", "added_at"],
    items.map((i) => [
      i.display_name, i.primary_domain, i.website_url, i.hq_city, i.hq_state, i.result_group, i.score, i.group_reason,
      ((i.flags as string[]) ?? []).join("; "), i.thesis_text, i.run_id, i.added_at,
    ]),
  );
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="shortlist.csv"' },
  });
}
