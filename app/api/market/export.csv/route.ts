import type { NextRequest } from "next/server";
import { toCsv } from "@/lib/csv";
import { getDb } from "@/lib/db";
import { requireSession } from "@/lib/http";
import { describeFilters, marketFiltersFromParams } from "@/lib/market/filters";
import { EXPORT_LIMIT, marketCompanies } from "@/lib/market/view";
import { audit } from "@/lib/users";

export const runtime = "nodejs";

/** Every company matching the current Market filter, in the page's order. */
export async function GET(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  const db = await getDb();
  const filters = { ...marketFiltersFromParams(req.nextUrl.searchParams), page: 1 };
  const { companies } = await marketCompanies(db, filters, null, EXPORT_LIMIT);
  await audit(db, s.user.id, "export.market_csv", null, { rows: companies.length, filter: describeFilters(filters) });
  const list = (v: unknown) => ((v as string[] | null) ?? []).join("; ");
  const csv = toCsv(
    ["company", "phone", "address", "city", "state", "zip", "county", "formed_or_licensed", "entity_type", "licenses", "license_classes", "license_holders", "website",
      "est_revenue_low", "est_revenue_high", "estimate_method", "estimate_basis_year", "sale_signals", "sale_signal_score", "sale_signal_reasons", "sale_signal_caution", "in_pipeline"],
    companies.map((c) => [
      c.display_name, c.phone, c.address, c.hq_city, c.hq_state, c.zip, c.county, c.formed_on, c.entity_type,
      list(c.licenses), list(c.classes), list(c.holders), c.website_url, c.revenue_low, c.revenue_high, c.size_method, c.basis_year,
      c.signal_tier, c.signal_score, ((c.signals as Array<{ text: string }> | null) ?? []).map((s) => s.text).join("; "), c.signal_caution, c.saved ? "yes" : "no",
    ]),
  );
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="market.csv"' },
  });
}
