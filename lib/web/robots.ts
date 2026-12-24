import { guardedFetch } from "./guard";

/** robots.txt, read the way RFC 9309 describes, and remembered per site for a day. */
export const BOT = "Legolas";
export const USER_AGENT = `Mozilla/5.0 (compatible; ${BOT}/1.0; reads public company pages for acquisition research)`;

type Rule = { allow: boolean; path: string };
const TTL_MS = 86_400_000;
const cache = new Map<string, { at: number; rules: Promise<Rule[]> }>();

/** The rules for our bot: its own group if there is one, otherwise the "*" group. */
export function parseRobots(text: string, bot = BOT): Rule[] {
  const groups = new Map<string, Rule[]>();
  let agents: string[] = [];
  let inRules = false;
  for (const line of text.slice(0, 500_000).split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(line);
    if (!m) continue;
    const [key, value] = [m[1].toLowerCase(), m[2]];
    if (key === "user-agent") {
      if (inRules) (agents = []), (inRules = false);
      agents.push(value.toLowerCase());
      if (!groups.has(value.toLowerCase())) groups.set(value.toLowerCase(), []);
    } else if (key === "allow" || key === "disallow") {
      inRules = true;
      if (value) for (const a of agents) groups.get(a)!.push({ allow: key === "allow", path: value });
    }
  }
  return groups.get(bot.toLowerCase()) ?? groups.get("*") ?? [];
}

/** "*" matches anything and a final "$" the end. Finds each piece in turn, so no pattern is slow. */
function matches(pattern: string, path: string): boolean {
  const end = pattern.endsWith("$");
  const parts = (end ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (const part of parts.slice(1, end ? -1 : undefined)) {
    const i = path.indexOf(part, at);
    if (i < 0) return false;
    at = i + part.length;
  }
  if (!end) return true;
  const last = parts.length > 1 ? parts.at(-1)! : "";
  return parts.length > 1 ? path.length - last.length >= at && path.endsWith(last) : at === path.length;
}

/** The longest matching rule wins; on a tie, allow. */
export function allowedBy(rules: Rule[], path: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) if (matches(r.path, path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  return best?.allow ?? true;
}

async function load(origin: string): Promise<Rule[]> {
  try {
    const signal = AbortSignal.timeout(5_000);
    let url = new URL("/robots.txt", origin);
    for (let hop = 0; hop < 5; hop++) {
      const res = await guardedFetch(url, { signal, headers: { "user-agent": USER_AGENT, accept: "text/plain" } });
      const next = res.status >= 300 && res.status < 400 && res.headers.get("location");
      if (!next) {
        // No file means no rules. A server error means the site can't say, so stay away.
        if (res.status >= 500) return (await res.body?.cancel(), [{ allow: false, path: "/" }]);
        if (!res.ok) return (await res.body?.cancel(), []);
        return parseRobots(await res.text());
      }
      await res.body?.cancel();
      url = new URL(next, url);
    }
    return [];
  } catch {
    // Unreachable: the page request itself will report the real problem.
    return [];
  }
}

export async function robotsAllow(raw: string | URL): Promise<boolean> {
  const u = new URL(raw);
  let hit = cache.get(u.origin);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
    hit = { at: Date.now(), rules: load(u.origin) };
    cache.set(u.origin, hit);
  }
  return allowedBy(await hit.rules, u.pathname + u.search);
}
