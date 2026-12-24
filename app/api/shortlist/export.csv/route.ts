import type { NextRequest } from "next/server";
import { toCsv } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { shortlistView } from "@/lib/db/deals";
import { requireSession } from "@/lib/http";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const db = await getDb();
  const items = (await shortlistView(db)) as Array<Record<string, unknown>>;
  await audit(db, s.user.id, "export.shortlist_csv", null, { rows: items.length });
  const csv = toCsv(
    ["company", "stage", "owner", "next_step", "due_on", "domain", "website", "hq_city", "hq_state", "group", "score", "group_reason", "flags", "thesis", "run_id", "sale_signals", "sale_signal_caution", "added_at"],
    items.map((i) => [
      i.display_name, i.stage, i.owner_email, i.next_step, i.due_on, i.primary_domain, i.website_url, i.hq_city, i.hq_state, i.result_group, i.score, i.group_reason,
      ((i.flags as string[]) ?? []).join("; "), i.thesis_text, i.run_id, i.signal_tier, i.signal_caution, i.added_at,
    ]),
  );
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="shortlist.csv"' },
  });
}
