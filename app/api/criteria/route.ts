import type { NextRequest } from "next/server";
import { parseThesis } from "@/lib/ai/stages";
import { ExtractionError } from "@/lib/ai/client";
import { ThesisInput } from "@/lib/criteria";
import { getDb } from "@/lib/db";
import { usageStore } from "@/lib/db/repo";
import { json, requireSession, sameOrigin } from "@/lib/http";
import { LimitError } from "@/lib/limits";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Parse a thesis into editable criteria (one tool-free extract call). */
export async function POST(req: NextRequest) {
  const s = await requireSession(req);
  if (!("sessionId" in s)) return s;
  if (!sameOrigin(req)) return json({ error: "bad origin" }, 403);
  const input = ThesisInput.safeParse(await req.json().catch(() => null));
  if (!input.success) return json({ error: "thesis must be 5 to 500 characters" }, 400);
  if (!process.env.GROQ_API_KEY) return json({ error: "Reading a thesis needs a Groq key. Ask your admin to set GROQ_API_KEY." }, 503);
  const db = await getDb();
  try {
    const criteria = await parseThesis({ runId: null, deadline: Date.now() + 30_000, usage: usageStore(db) }, input.data.thesis);
    return json({ criteria });
  } catch (e) {
    if (e instanceof LimitError) return json({ error: e.message }, 429);
    if (e instanceof ExtractionError) return json({ error: e.message }, 502);
    return json({ error: `could not parse thesis: ${(e as Error).message}` }, 502);
  }
}
