import { newId, type Db } from "./db";
import { describeEvent, plural, titleCase } from "./events";
import { enqueue } from "./jobs/queue";
import { STAGE_LABEL, type Stage } from "./pipeline-stages";
import { APP_NAME } from "./brand";

/**
 * The weekly update. Every Monday a worker refreshes the license records and stores one update for
 * the team: what changed for pipeline companies, and companies that newly show strong sale signals.
 * It always appears on the Updates page. When it has something to say it also goes to Slack and to
 * the people who asked for email, if those are configured.
 */
/** Shared by every import, so only one runs at a time. */
export const REFRESH_KEY = "market:import";
const LIST = 10;
const WEEK_MS = 7 * 86_400_000;

export interface WeeklyContent {
  pipeline: Array<{ id: string; name: string; stage: Stage; changes: string[] }>;
  /** Next steps due by the end of the week the update opens, overdue ones first. */
  due?: Array<{ id: string; name: string; step: string; due_on: string; owner: string | null }>;
  leads: Array<{ id: string; name: string; county: string | null; city?: string | null; state?: string | null; score: number; reasons: string[] }>;
  /** The market most of the leads are in, for the link to the full list. */
  leads_market?: string;
  leads_total: number;
  market: { joined: number; left: number; transferred: number; holders: number };
  /** When the license records were last read, and why this week's refresh failed, if it did. */
  records_from: string | null;
  refresh_error: string | null;
}
export interface Digest {
  id: string;
  slot: string;
  period_from: string;
  period_to: string;
  content: WeeklyContent;
}

/** The latest Monday 13:00 UTC (7 or 8 in the morning in Texas) at or before `now`. */
export function weeklySlot(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 13));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d > now ? new Date(d.getTime() - WEEK_MS) : d;
}

export async function weeklyState(db: Db, now = new Date()): Promise<{ enabled: boolean; since: string }> {
  await db.query(`INSERT INTO app_state (key, value) VALUES ('weekly', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify({ enabled: true, since: now.toISOString() })]);
  return (await db.query<{ value: { enabled: boolean; since: string } }>(`SELECT value FROM app_state WHERE key='weekly'`)).rows[0].value;
}

export async function setWeekly(db: Db, enabled: boolean, now = new Date()): Promise<void> {
  await db.query(`INSERT INTO app_state (key, value) VALUES ('weekly', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [
    JSON.stringify({ enabled, since: now.toISOString() }),
  ]);
}

/**
 * Called every few minutes by each worker. Queues this week's refresh once: a job for the week,
 * whatever became of it, or a stored update means it is already taken care of. A week that began
 * before updates were switched on is skipped, and a server that was off on Monday catches up.
 */
export async function scheduleWeekly(db: Db, now = new Date()): Promise<void> {
  if (!(await db.query(`SELECT 1 FROM market_members WHERE active LIMIT 1`)).rows.length) return;
  // A market imported before sale signals existed gets them now instead of at the next import.
  if (!(await db.query(`SELECT 1 FROM sale_signals LIMIT 1`)).rows.length && !(await db.query(`SELECT 1 FROM jobs WHERE kind='market.signals' LIMIT 1`)).rows.length)
    await enqueue(db, "market.signals", {}, { dedupeKey: "market:signals" });
  const { enabled, since } = await weeklyState(db, now);
  const slot = weeklySlot(now);
  if (!enabled || slot.getTime() <= new Date(since).getTime()) return;
  const taken = await db.query(
    `SELECT 1 FROM jobs WHERE kind='market.weekly_refresh' AND payload->>'slot'=$1 UNION ALL SELECT 1 FROM digests WHERE slot=$1::timestamptz`,
    [slot.toISOString()],
  );
  // Shares its key with the manual import: when one is running, the next call tries again.
  if (!taken.rows.length) await enqueue(db, "market.weekly_refresh", { slot: slot.toISOString() }, { dedupeKey: REFRESH_KEY });
}

export async function buildContent(db: Db, from: Date, to: Date, refreshError: string | null = null): Promise<WeeklyContent> {
  const range = [from.toISOString(), to.toISOString()];
  const [events, tiers, leads, market, records, due] = await Promise.all([
    db.query<{ id: string; name: string; stage: Stage; kind: string; data: Record<string, unknown> }>(
      `SELECT c.id, c.display_name AS name, s.stage, e.kind, e.data
       FROM company_events e JOIN shortlist s ON s.company_id = e.company_id AND s.stage <> 'passed' JOIN companies c ON c.id = e.company_id
       WHERE e.detected_at > $1 AND e.detected_at <= $2 AND (e.kind LIKE 'market.%' OR e.kind LIKE 'license.%')
       ORDER BY e.detected_at DESC, e.id`,
      range,
    ),
    db.query<{ id: string; name: string; stage: Stage }>(
      `SELECT c.id, c.display_name AS name, s.stage FROM sale_signals g JOIN shortlist s ON s.company_id = g.company_id AND s.stage <> 'passed'
       JOIN companies c ON c.id = g.company_id WHERE g.tier = 'strong' AND g.tier_since > $1 AND g.tier_since <= $2 ORDER BY g.score DESC, c.id`,
      range,
    ),
    db.query<{ id: string; name: string; county: string | null; city: string | null; state: string | null; market: string | null; score: number; signals: Array<{ text: string }>; total: number }>(
      `SELECT c.id, c.display_name AS name, c.county, c.hq_city AS city, c.hq_state AS state, g.score, g.signals, COUNT(*) OVER ()::int AS total,
              (SELECT MIN(m.market) FROM market_members m WHERE m.company_id = c.id AND m.active) AS market
       FROM sale_signals g JOIN companies c ON c.id = g.company_id
       WHERE g.tier = 'strong' AND g.tier_since > $1 AND g.tier_since <= $2 AND NOT EXISTS (SELECT 1 FROM shortlist s WHERE s.company_id = c.id)
       ORDER BY g.score DESC, c.display_name, c.id LIMIT ${LIST}`,
      range,
    ),
    db.query<WeeklyContent["market"]>(
      `SELECT COUNT(*) FILTER (WHERE kind='market.joined')::int AS joined, COUNT(*) FILTER (WHERE kind='market.left')::int AS "left",
              COUNT(*) FILTER (WHERE kind='license.transferred')::int AS transferred, COUNT(*) FILTER (WHERE kind='license.holders_changed')::int AS holders
       FROM company_events WHERE detected_at > $1 AND detected_at <= $2`,
      range,
    ),
    db.query<{ at: string | Date | null }>(`SELECT MAX(last_seen_at) AS at FROM market_members`),
    db.query<{ id: string; name: string; step: string; due_on: string; owner: string | null }>(
      `SELECT c.id, c.display_name AS name, COALESCE(s.next_step, 'Follow up') AS step, s.due_on::text AS due_on, COALESCE(NULLIF(u.name, ''), u.email) AS owner
       FROM shortlist s JOIN companies c ON c.id = s.company_id LEFT JOIN users u ON u.id = s.owner_id
       WHERE s.stage <> 'passed' AND s.due_on < ($1::timestamptz + interval '7 days')::date ORDER BY s.due_on, c.display_name, c.id`,
      [to.toISOString()],
    ),
  ]);
  const pipeline = new Map<string, WeeklyContent["pipeline"][number]>();
  const note = (r: { id: string; name: string; stage: Stage }, text: string) => {
    const c = pipeline.get(r.id) ?? { id: r.id, name: r.name, stage: r.stage, changes: [] };
    if (!c.changes.includes(text)) c.changes.push(text);
    pipeline.set(r.id, c);
  };
  for (const e of events.rows) note(e, describeEvent(e.kind, e.data));
  for (const t of tiers.rows) note(t, "Now shows strong sale signals");
  const at = records.rows[0]?.at;
  return {
    pipeline: [...pipeline.values()],
    due: due.rows,
    leads: leads.rows.map((l) => ({ id: l.id, name: l.name, county: l.county, city: l.city, state: l.state, score: l.score, reasons: l.signals.slice(0, 2).map((s) => s.text) })),
    leads_market: leads.rows[0]?.market ?? undefined,
    leads_total: leads.rows[0]?.total ?? 0,
    market: market.rows[0],
    records_from: at ? new Date(at).toISOString() : null,
    refresh_error: refreshError,
  };
}

export const hasNews = (c: WeeklyContent) => c.pipeline.length > 0 || c.leads.length > 0 || !!c.due?.length;

/** Store this week's update, or return the one already stored, so a retried job sends the same text. */
export async function storeDigest(db: Db, slot: string, refreshError: string | null, now = new Date()): Promise<Digest> {
  const last = await db.query<{ at: string | Date | null }>(`SELECT MAX(period_to) AS at FROM digests WHERE slot < $1::timestamptz`, [slot]);
  const from = last.rows[0]?.at ? new Date(last.rows[0].at) : new Date(now.getTime() - WEEK_MS);
  const content = await buildContent(db, from, now, refreshError);
  await db.query(`INSERT INTO digests (id, slot, period_from, period_to, content) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (slot) DO NOTHING`, [
    newId("w_"), slot, from.toISOString(), now.toISOString(), JSON.stringify(content),
  ]);
  return (await db.query<Digest>(`SELECT * FROM digests WHERE slot=$1::timestamptz`, [slot])).rows[0];
}

/** Send to everyone not reached yet. One bad address does not hold back the rest; the job retries only what failed. */
export async function deliverDigest(db: Db, d: Digest, ch: Channels = channels()): Promise<number> {
  if (!hasNews(d.content)) return 0;
  const people = ch.email ? (await db.query<{ id: string; email: string }>(`SELECT id, email FROM users WHERE weekly_email AND NOT disabled ORDER BY id`)).rows : [];
  const targets = [
    ...(ch.slack ? [{ key: "slack", send: () => sendSlack(ch.slack!, slackText(d.content, ch.appUrl)) }] : []),
    ...people.map((p) => ({ key: `email:${p.id}`, send: () => sendEmail(ch.email!, p.email, emailMessage(d.content, ch.appUrl)) })),
  ];
  const sent = new Set((await db.query<{ target: string }>(`SELECT target FROM digest_deliveries WHERE digest_id=$1`, [d.id])).rows.map((r) => r.target));
  const errors: string[] = [];
  let n = 0;
  for (const t of targets.filter((t) => !sent.has(t.key))) {
    try {
      await t.send();
    } catch (e) {
      errors.push((e as Error).message);
      continue;
    }
    await db.query(`INSERT INTO digest_deliveries (digest_id, target) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [d.id, t.key]);
    n++;
  }
  if (errors.length) throw new Error([...new Set(errors)].join(" "));
  return n;
}

// ------------------------------------------------------------------ channels

export interface Channels {
  slack: string | null;
  email: { url: string; from: string } | null;
  appUrl: string | null;
  /** Settings that are present but unusable, in words an admin can act on. Never the values. */
  problems: string[];
}

/** Read from the environment, because webhook URLs and mail passwords are secrets. */
export function channels(env: Record<string, string | undefined> = process.env): Channels {
  const problems: string[] = [];
  const url = (key: string, protocols: string[], hint: string) => {
    const v = env[key]?.trim();
    if (!v) return null;
    if (URL.canParse(v) && protocols.includes(new URL(v).protocol)) return v;
    problems.push(`${key} ${hint}`);
    return null;
  };
  const slack = url("SLACK_WEBHOOK_URL", ["https:"], "must be an https:// address.");
  const smtp = url("SMTP_URL", ["smtp:", "smtps:"], "must start with smtp:// or smtps://.");
  const from = env.EMAIL_FROM?.trim();
  if (smtp && !from) problems.push("EMAIL_FROM is missing, so no email can be sent.");
  const appUrl = url("APP_URL", ["http:", "https:"], "must be an http:// or https:// address.")?.replace(/\/+$/, "") ?? null;
  return { slack, email: smtp && from ? { url: smtp, from } : null, appUrl, problems };
}

/** Errors name the service, never the webhook address or mail login: they are stored and shown to admins. */
export async function sendSlack(webhook: string, text: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error("Slack could not be reached.");
  }
  if (!res.ok) throw new Error(`Slack refused the message (HTTP ${res.status}).`);
}

export async function sendEmail(c: { url: string; from: string }, to: string, m: { subject: string; text: string; html: string }): Promise<void> {
  const { createTransport } = await import("nodemailer");
  const t = createTransport({ url: c.url, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000, disableFileAccess: true, disableUrlAccess: true });
  try {
    await t.sendMail({ from: c.from, to: { name: "", address: to }, ...m });
  } catch (e) {
    const { code, responseCode } = e as { code?: string; responseCode?: number };
    throw new Error(`The mail server did not accept an email (${[code, responseCode].filter(Boolean).join(" ") || "unknown error"}).`);
  } finally {
    t.close();
  }
}

// ------------------------------------------------------------------ text

export function headline(c: WeeklyContent): string {
  const parts = [
    c.due?.length && `${plural(c.due.length, "next step", "next steps")} due`,
    c.pipeline.length && `${plural(c.pipeline.length, "pipeline company", "pipeline companies")} changed`,
    c.leads_total && `${plural(c.leads_total, "company", "companies")} newly with strong sale signals`,
  ].filter(Boolean);
  return parts.join(", ") || "Nothing new this week";
}

const SIGNAL_NOTE = "Signals are signs in public records that an owner may be open to a sale. They do not mean a company is for sale.";
const staleNote = (c: WeeklyContent) =>
  c.refresh_error ? `This week's license refresh failed, so this uses records from ${c.records_from ? new Date(c.records_from).toDateString() : "an earlier import"}.` : null;
const place = (l: WeeklyContent["leads"][number]) => (l.county ? ` (${titleCase(l.county)} County)` : l.city ? ` (${l.city}, ${l.state})` : "");
const dueTail = (d: NonNullable<WeeklyContent["due"]>[number]) => `: ${d.step}, due ${new Date(`${d.due_on}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}${d.owner ? ` (${d.owner})` : ""}`;
const more = (n: number) => (n > LIST ? `and ${n - LIST} more` : null);

export function slackText(c: WeeklyContent, appUrl: string | null): string {
  // Escaping "<" also stops a company name from pinging the channel.
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const link = (path: string, label: string) => (appUrl ? `<${appUrl}${path}|${esc(label).replace(/\|/g, "/")}>` : esc(label));
  const lines = [`*${APP_NAME} weekly update:* ${esc(headline(c))}`];
  if (c.due?.length) {
    lines.push("", "*Next steps due*");
    for (const d of c.due.slice(0, LIST)) lines.push(`• ${link(`/companies/${d.id}`, d.name)}${esc(dueTail(d))}`);
    if (more(c.due.length)) lines.push(more(c.due.length)!);
  }
  if (c.pipeline.length) {
    lines.push("", "*Your pipeline*");
    for (const p of c.pipeline.slice(0, LIST)) lines.push(`• ${link(`/companies/${p.id}`, p.name)}: ${esc(p.changes.join("; "))}`);
    if (more(c.pipeline.length)) lines.push(more(c.pipeline.length)!);
  }
  if (c.leads.length) {
    lines.push("", "*Newly strong sale signals*");
    for (const l of c.leads) lines.push(`• ${link(`/companies/${l.id}`, l.name)}${esc(place(l))}: ${esc(l.reasons.join("; "))}`);
    if (more(c.leads_total)) lines.push(more(c.leads_total)!);
    lines.push(`_${SIGNAL_NOTE}_`);
  }
  if (staleNote(c)) lines.push("", staleNote(c)!);
  if (appUrl) lines.push("", link("/updates", "Open the full update"));
  return lines.join("\n");
}

export function emailMessage(c: WeeklyContent, appUrl: string | null): { subject: string; text: string; html: string } {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const text = [`${APP_NAME} weekly update: ${headline(c)}`];
  const html: string[] = [`<p style="font-size:16px"><strong>${esc(headline(c))}</strong></p>`];
  const section = (title: string, items: Array<{ id: string; name: string; tail: string }>, rest: string | null, note?: string) => {
    if (!items.length) return;
    text.push("", title, ...items.map((i) => `- ${i.name}${i.tail}${appUrl ? `\n  ${appUrl}/companies/${i.id}` : ""}`));
    html.push(`<h2 style="font-size:14px;margin:24px 0 8px">${esc(title)}</h2><ul style="margin:0;padding-left:18px">`);
    for (const i of items) {
      const name = appUrl ? `<a href="${esc(`${appUrl}/companies/${i.id}`)}" style="color:#0a6b58">${esc(i.name)}</a>` : `<strong>${esc(i.name)}</strong>`;
      html.push(`<li style="margin:0 0 8px">${name}${esc(i.tail)}</li>`);
    }
    html.push("</ul>");
    for (const extra of [rest, note]) if (extra) (text.push(extra), html.push(`<p style="color:#5c6965;font-size:13px">${esc(extra)}</p>`));
  };
  section("Next steps due", (c.due ?? []).slice(0, LIST).map((d) => ({ ...d, tail: dueTail(d) })), more(c.due?.length ?? 0));
  section("Your pipeline", c.pipeline.slice(0, LIST).map((p) => ({ ...p, tail: ` (${STAGE_LABEL[p.stage]}): ${p.changes.join("; ")}` })), more(c.pipeline.length));
  section("Newly strong sale signals", c.leads.map((l) => ({ ...l, tail: `${place(l)}: ${l.reasons.join("; ")}` })), more(c.leads_total), SIGNAL_NOTE);
  const foot = [staleNote(c), appUrl ? `See the full update or stop these emails: ${appUrl}/updates` : "Stop these emails from the Updates page."].filter((x) => x !== null);
  text.push("", ...foot);
  html.push(`<p style="color:#5c6965;font-size:13px;margin-top:24px">${foot.map(esc).join("<br>").replace(/(https?:\/\/[^\s<]+)$/, '<a href="$1" style="color:#0a6b58">$1</a>')}</p>`);
  return {
    subject: `${APP_NAME}: ${headline(c)}`,
    text: text.join("\n"),
    html: `<div style="font:14px/1.5 system-ui,sans-serif;color:#1a2421;max-width:600px">${html.join("")}</div>`,
  };
}
