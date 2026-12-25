import { ExtractionError, type CallContext } from "./ai/client";
import { seedFromList } from "./lists";
import { seedFromMarket } from "./market/seed";
import { estimateInMetric, findMarketEstimate } from "./market/size";
import { discover, extractFacts, gatherCompany, sanitizePageText } from "./ai/stages";
import { LIMITS, RUNTIME } from "./config";
import { dedupeCompanies, type DedupeCompany } from "./dedupe";
import { identityDomain, registrableDomain } from "./domains";
import { evaluateExtraction } from "./evaluate";
import { applyFinancialFlags, estimateEbitda } from "./financial";
import { normalizeStateCode } from "./geo";
import { DeadlineError, LimitError } from "./limits";
import { scoreCompany } from "./score";
import { normalizeName, siteNamesCompany } from "./text";
import { isSupportedContentType, verifyAboutFact, verifyFinancialEvidence } from "./verify";
import { classifySource } from "./sources";
import type { Criteria, FinancialFact, Page, ScoreResult } from "./types";
import type { Db } from "./db";
import { newId } from "./db";
import * as repo from "./db/repo";
import type { CapturedSearch } from "./web/tavily";
import type { FetchedPage } from "./web/fetch";

/**
 * Request 1 (startRun): discovery. Request 2+ (continueRun): gather, extract, verify and score
 * the next 3 companies. Each request does one bounded batch under one deadline and leaves a
 * cursor (the pending run_companies rows) for the next Continue.
 */

export interface BatchOutcome {
  status: repo.RunStatus;
  stopReason: string | null;
  processed: number;
  failed: number;
  pending: number;
}

function ctxFor(db: Db, runId: string, deadline: number, logLines: string[]): CallContext {
  return { runId, deadline, usage: repo.usageStore(db), log: (l) => logLines.push(l) };
}

function logSearches(lines: string[], searches: CapturedSearch[]) {
  for (const s of searches) lines.push(`searched: "${s.query}" -> ${s.error ? `error ${s.error}` : `${s.results.length} results`}`);
}

function stopFromError(e: unknown): { status: repo.RunStatus; reason: string } | null {
  if (e instanceof LimitError) return { status: "limited", reason: e.message };
  if (e instanceof DeadlineError) return { status: "partial", reason: e.message };
  return null;
}

export async function startRun(db: Db, sessionId: string, thesis: string, criteria: Criteria): Promise<{ runId: string; outcome: BatchOutcome }> {
  const runId = await repo.createRun(db, sessionId, thesis, criteria);
  const outcome = await discoverMore(db, runId);
  return { runId, outcome };
}

/** Discovery round: find candidates, dedupe on identity, enqueue up to the run cap. */
export async function discoverMore(db: Db, runId: string): Promise<BatchOutcome> {
  const run = await repo.getRun(db, runId);
  if (!run) throw new Error("run not found");
  const deadline = Date.now() + RUNTIME.requestDeadlineMs;
  const lines: string[] = [];
  const ctx = ctxFor(db, runId, deadline, lines);
  try {
    const { market, list } = run.cursor;
    if (market || list) {
      // The candidates come from the stored filter or list, not from a web search.
      const { added } = market ? await seedFromMarket(db, runId, market, LIMITS.runCompanies, lines) : await seedFromList(db, runId, list!, LIMITS.runCompanies, lines);
      const pending = await repo.pendingCount(db, runId);
      const cursor = { ...run.cursor, discover_rounds: (run.cursor.discover_rounds ?? 0) + 1 };
      if (pending === 0) {
        const reason = added === 0 && (await repo.runCompanyCount(db, runId)) === 0 ? (market ? "No Market companies match this filter." : "This list has no companies, or was deleted.") : `Every company ${market ? "this filter matches" : "on this list"} is already in the run.`;
        await repo.setRunStatus(db, runId, "complete", reason, cursor);
        return { status: "complete", stopReason: reason, processed: 0, failed: 0, pending: 0 };
      }
      await repo.setRunStatus(db, runId, "running", null, cursor);
      return { status: "running", stopReason: null, processed: 0, failed: 0, pending };
    }
    const existing = await db.query<{ display_name: string }>(
      `SELECT c.display_name FROM run_companies rc JOIN companies c ON c.id=rc.company_id WHERE rc.run_id=$1`,
      [runId],
    );
    const d = await discover(ctx, run.thesis_text, run.criteria, existing.rows.map((r) => r.display_name));
    logSearches(lines, d.searches);

    let count = await repo.runCompanyCount(db, runId);
    const seen = new Set<string>();
    let added = 0;
    for (const c of d.candidates) {
      if (count >= LIMITS.runCompanies) {
        lines.push(`run company cap (${LIMITS.runCompanies}) reached; ${d.candidates.length - added} candidates not queued`);
        break;
      }
      const url = c.website_url ? (c.website_url.startsWith("http") ? c.website_url : `https://${c.website_url}`) : "";
      const domain = identityDomain(url);
      const nameNorm = normalizeName(c.name);
      const key = `${domain ?? ""}|${nameNorm}`;
      if (!nameNorm || seen.has(key)) continue;
      seen.add(key);
      const companyId = await repo.upsertCompany(db, {
        display_name: c.name,
        name_norm: nameNorm,
        primary_domain: domain,
        website_url: domain ? url : "",
        hq_city: c.city,
        hq_state: normalizeStateCode(c.state),
      });
      await repo.addRunCompany(db, runId, companyId, count, { ...c, website_url: url });
      count++;
      added++;
      lines.push(`candidate: ${c.name}${domain ? ` (${domain})` : " (no website identity)"}${c.confirmed ? "" : " [unconfirmed until fetched]"}`);
    }
    const pending = await repo.pendingCount(db, runId);
    const cursor = { ...run.cursor, discover_rounds: (run.cursor.discover_rounds ?? 0) + 1 };
    if (pending === 0 && count === 0) {
      lines.push("no candidate companies found for this thesis");
      await repo.setRunStatus(db, runId, "complete", "No candidates found. Try Continue for another search round or change the thesis.", cursor);
      return { status: "complete", stopReason: "no candidates found", processed: 0, failed: 0, pending: 0 };
    }
    await repo.setRunStatus(db, runId, "running", null, cursor);
    return { status: "running", stopReason: null, processed: 0, failed: 0, pending };
  } catch (e) {
    const stop = stopFromError(e) ?? { status: "failed" as const, reason: `Discovery failed: ${(e as Error).message}` };
    await repo.setRunStatus(db, runId, stop.status, stop.reason);
    lines.push(stop.reason);
    return { status: stop.status, stopReason: stop.reason, processed: 0, failed: 0, pending: await repo.pendingCount(db, runId) };
  } finally {
    await repo.appendLog(db, runId, lines);
  }
}

function pageFromFetch(f: FetchedPage, searchDates: Map<string, string | null>): Page {
  // A PDF without text is a scan, or was too big or too odd to read.
  const supported = !f.error && isSupportedContentType(f.content_type) && !(f.content_type === "application/pdf" && !f.text.trim());
  const text = supported ? sanitizePageText(f.text) : "";
  return {
    id: newId("p_"),
    url: f.url,
    registrable_domain: registrableDomain(f.url),
    content_type: f.content_type || "unknown",
    text,
    text_status: f.error ? "error" : !supported ? "unsupported_format" : text.trim() ? "ok" : "empty",
    retrieved_at: new Date(f.retrieved_at).toISOString(),
    source_date: f.source_date ?? searchDates.get(f.url) ?? searchDates.get(f.requested_url) ?? null,
  };
}

/** Parse published-date strings like "March 3, 2024" or "2024-03-03" into YYYY-MM-DD. */
function toDate(s: string | null): string | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

async function processCompany(db: Db, runId: string, criteria: Criteria, p: repo.PendingCompany, ctx: CallContext, lines: string[]) {
  const company = { id: p.company_id, display_name: p.display_name, aliases: p.aliases ?? [], primary_domain: p.primary_domain };
  const g = await gatherCompany(ctx, {
    name: p.display_name,
    website_url: p.candidate.website_url,
    lead_url: p.candidate.lead_url,
    city: p.candidate.city,
    state: p.candidate.state,
  });
  logSearches(lines, g.searches);
  const sourceDates = new Map<string, string | null>();
  for (const s of g.searches) for (const r of s.results) sourceDates.set(r.url, toDate(r.published_date));

  const pages = new Map<string, Page>();
  const local = new Map<string, string>();
  const forModel: Array<{ localId: string; url: string; text: string; supported: boolean }> = [];
  let i = 0;
  for (const f of g.pages) {
    const page = pageFromFetch(f, sourceDates);
    await repo.savePage(db, runId, p.company_id, page);
    if (page.text_status === "error" || page.text_status === "empty") continue;
    const localId = `p${++i}`;
    local.set(localId, page.id);
    pages.set(page.id, page);
    forModel.push({ localId, url: page.url, text: page.text, supported: page.text_status === "ok" });
  }

  if (forModel.every((m) => !m.supported)) {
    lines.push(`${p.display_name}: no readable pages fetched (thin evidence)`);
  } else {
    const ex = await extractFacts(ctx, { name: p.display_name, website_url: p.candidate.website_url }, forModel);
    const hqState = normalizeStateCode(ex.hq_state) ?? normalizeStateCode(p.candidate.state);
    const aliases = [...new Set([ex.entity_name, ...ex.aliases].filter((a) => a && normalizeName(a) !== normalizeName(p.display_name)))];
    company.aliases = aliases;
    await repo.updateCompanyProfile(db, p.company_id, { aliases, hq_city: ex.hq_city.replace(/,.*$/, "").trim(), hq_state: hqState });
    const { facts, financial } = evaluateExtraction(ex, pages, local, company, hqState, () => newId("f_"), new Date());
    await repo.saveFacts(db, runId, facts, financial);
    const passed = facts.filter((f) => f.verification_status === "source_states").length + financial.filter((f) => f.verification_status === "source_states").length;
    lines.push(`${p.display_name}: ${facts.length + financial.length} claims extracted, ${passed} verified against page text`);
  }
  await repo.setRunCompanyStatus(db, runId, p.company_id, "done", null);
}

/** Rescore every finished company in the run, after dedupe. Pure code, no API calls. */
export async function rescoreRun(db: Db, runId: string, criteria: Criteria) {
  const done = await repo.doneCompanies(db, runId);
  const dedupeInput: DedupeCompany[] = [];
  const evidence = await repo.loadEvidence(db, runId, done.map((c) => c.company_id));
  for (const c of done) {
    const ev = evidence.get(c.company_id)!;
    // Identity check: the site's homepage must name the company before its domain counts as
    // the company's own (a guessed URL or a directory listing must not lend its text).
    if (c.primary_domain) {
      const isRoot = (u: string) => new URL(u).pathname.replace(/\/+$/, "") === "";
      const home = [...ev.pages.values()].find((pg) => pg.registrable_domain === c.primary_domain && pg.text_status === "ok" && isRoot(pg.url));
      // A website URL with a path is a listing on someone else's site unless the root names the company.
      const listing = !home && !!c.website_url && !isRoot(c.website_url);
      if ((home && !siteNamesCompany(home.text, c.display_name)) || listing) {
        await repo.rejectCompanyDomain(db, c.company_id, c.primary_domain);
        c.identity_keys = { ...(c.identity_keys ?? {}), rejected_domain: c.primary_domain };
        c.primary_domain = null;
      }
    }
    dedupeInput.push({
      id: c.company_id,
      display_name: c.display_name,
      primary_domain: c.primary_domain,
      state: c.hq_state,
      verified_phones: ev.facts.filter((f) => f.field === "phone" && f.verification_status === "source_states").map((f) => f.value),
      verified_addresses: ev.facts.filter((f) => f.field === "hq_address" && f.verification_status === "source_states").map((f) => f.value),
    });
  }
  const d = dedupeCompanies(dedupeInput);
  for (const m of d.merges) {
    await repo.applyMerge(db, runId, m.kept_company_id, m.merged_company_id, m.matched_key);
  }
  const kept = done.filter((c) => !d.mergedInto.has(c.company_id));
  // Survivors must see the evidence moved by applyMerge (including facts from chained merges).
  const survivors = [...new Set(d.mergedInto.values())];
  for (const [id, ev] of await repo.loadEvidence(db, runId, survivors)) evidence.set(id, ev);
  await repo.deleteEstimates(db, runId, kept.map((c) => c.company_id));

  const benchmark = await repo.getBenchmark(db, criteria.industry_key);
  const scores: Array<ScoreResult & { company_id: string }> = [];
  const figures: FinancialFact[] = [];
  for (const c of kept) {
    const ev = evidence.get(c.company_id)!;
    // Cached evidence predates deleteEstimates; never reinsert an old calculation.
    const sourceFinancial = ev.financial.filter((f) => f.source_type !== "our_calculation");
    // Re-verify about-facts against the stored text, so rule changes apply to earlier batches.
    const identity = { id: c.company_id, display_name: c.display_name, aliases: c.aliases ?? [], primary_domain: c.primary_domain };
    for (const f of ev.facts) {
      const v = verifyAboutFact({ page_id: f.page_id, quote: f.quote, field: f.field, value: f.value, ownership_type: f.ownership_type }, ev.pages, identity);
      if (v.status !== f.verification_status || v.reason !== f.verification_reason) {
        await repo.updateFactVerification(db, f.id, v.status, v.reason);
        f.verification_status = v.status;
        f.verification_reason = v.reason;
      }
    }
    for (const f of sourceFinancial) {
      const page = f.page_id ? ev.pages.get(f.page_id) : undefined;
      const { sourceType, fromModel } = classifySource(page, identity, f.quote, f.source_type_suggested);
      const v = verifyFinancialEvidence(
        { page_id: f.page_id, quote: f.quote, metric: f.metric, value_low: f.value_low, value_high: f.value_high, entity_name_in_source: f.entity_name_in_source,
          fiscal_year: f.fiscal_year, as_of_date: f.as_of_date },
        ev.pages,
        identity,
        sourceType,
      );
      f.source_type = sourceType;
      f.source_type_from_model = fromModel;
      f.fiscal_year = v.fiscal_year;
      f.as_of_date = v.as_of_date;
      f.verification_status = v.status;
      f.verification_reason = v.reason;
    }
    const reflagged = applyFinancialFlags(sourceFinancial, new Date());
    const est = estimateEbitda(reflagged, criteria, benchmark, () => newId("f_"));
    const financial = est ? [...reflagged, est] : reflagged;
    figures.push(...financial);
    const extraFlags = [...(d.flags.get(c.company_id) ?? [])];
    if (c.identity_keys?.rejected_domain) extraFlags.push(`${c.identity_keys.rejected_domain} does not name this company; not used as its website`);
    else if (!c.primary_domain) extraFlags.push("no website identity");
    else if (![...ev.pages.values()].some((pg) => pg.registrable_domain === c.primary_domain && pg.text_status === "ok")) {
      extraFlags.push("website unconfirmed (own site not fetched)");
    }
    if (![...ev.pages.values()].some((pg) => pg.text_status === "ok")) extraFlags.push("thin evidence");
    const found = await findMarketEstimate(db, c);
    const estimate = found ? estimateInMetric(found, criteria.size_metric, benchmark) : null;
    const s = scoreCompany({
      estimate,
      company: { id: c.company_id, display_name: c.display_name, aliases: c.aliases ?? [], primary_domain: c.primary_domain },
      facts: ev.facts,
      financial,
      pages: ev.pages,
      criteria,
      extraFlags,
    });
    scores.push({ ...s, company_id: c.company_id });
  }
  await repo.saveFacts(db, runId, [], figures);
  await repo.saveScores(db, runId, scores);
}

export async function continueRun(db: Db, runId: string): Promise<BatchOutcome> {
  const run = await repo.getRun(db, runId);
  if (!run) throw new Error("run not found");
  const deadline = Date.now() + RUNTIME.requestDeadlineMs;
  const lines: string[] = [];
  const ctx = ctxFor(db, runId, deadline, lines);
  let processed = 0;
  let failed = 0;
  let stop: { status: repo.RunStatus; reason: string } | null = null;

  try {
    const batch = await repo.nextPending(db, runId, RUNTIME.batchSize);
    const queue = [...batch];
    const worker = async () => {
      while (queue.length && !stop) {
        if (deadline - Date.now() < RUNTIME.minTimeToStartCompanyMs) {
          stop = { status: "partial", reason: "Stopped: not enough time left in this request to start another company" };
          return;
        }
        const p = queue.shift()!;
        try {
          await processCompany(db, runId, run.criteria, p, ctx, lines);
          processed++;
          // Flush progress so the UI's log updates while the batch is still running.
          await repo.appendLog(db, runId, lines.splice(0));
        } catch (e) {
          const s = stopFromError(e);
          if (s) {
            // Leave the company pending so Continue can retry it.
            stop = stop ?? s;
            lines.push(`${p.display_name}: ${s.reason}`);
            return;
          }
          failed++;
          const msg = e instanceof ExtractionError ? e.message : `error: ${(e as Error).message}`;
          lines.push(`${p.display_name}: failed (${msg})`);
          await repo.setRunCompanyStatus(db, runId, p.company_id, "failed", msg.slice(0, 500));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(RUNTIME.concurrency, batch.length) }, worker));
    await rescoreRun(db, runId, run.criteria);
  } finally {
    await repo.appendLog(db, runId, lines);
  }

  const pending = await repo.pendingCount(db, runId);
  const s = stop as { status: repo.RunStatus; reason: string } | null;
  let status: repo.RunStatus;
  let reason: string | null;
  if (s) {
    status = s.status;
    reason = s.reason;
  } else if (pending === 0) {
    status = "complete";
    reason = null;
  } else {
    status = "running";
    reason = null;
  }
  await repo.setRunStatus(db, runId, status, reason);
  return { status, stopReason: reason, processed, failed, pending };
}
