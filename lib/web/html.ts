/** Minimal HTML -> text for evidence storage. No DOM, no script execution. */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  bull: "•",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

const BLOCK = /<\/?(p|div|br|li|ul|ol|h[1-6]|tr|td|th|table|section|article|header|footer|nav|aside|main|blockquote|dd|dt|address|figcaption|hr)\b[^>]*>/gi;

export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|object)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<head\b[\s\S]*?<\/head>/i, " ");
  s = s.replace(BLOCK, "\n").replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

export function titleOf(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
}

/** Publication date from common meta tags, as YYYY-MM-DD. */
export function publishedDateOf(html: string): string | null {
  const re =
    /<meta[^>]+(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate|publish-date|dc\.date)["'][^>]*>/gi;
  for (const tag of html.match(re) ?? []) {
    const c = tag.match(/content=["']([^"']+)["']/i)?.[1];
    if (!c) continue;
    const d = new Date(c);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return null;
}

/** Same-site links whose path or text suggests an about / company / contact page. */
export function aboutLinks(html: string, baseUrl: string): string[] {
  const out: Array<{ url: string; rank: number }> = [];
  const base = new URL(baseUrl);
  for (const m of html.matchAll(/<a\b[^>]*?\bhref=(?:"([^"]*)"|'([^']*)'|([^\s>"']+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = (m[1] ?? m[2] ?? m[3] ?? "").split("#")[0];
    if (!href) continue;
    let u: URL;
    try {
      u = new URL(decodeEntities(href), base);
    } catch {
      continue;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    if (u.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    const hay = `${u.pathname} ${m[4].replace(/<[^>]+>/g, " ")}`.toLowerCase();
    const rank = /about|who-we-are|our-story|company|history/.test(hay) ? 0 : /contact|locations?/.test(hay) ? 1 : -1;
    if (rank < 0) continue;
    u.hash = "";
    if (!out.some((o) => o.url === u.href)) out.push({ url: u.href, rank });
  }
  return out.sort((a, b) => a.rank - b.rank).map((o) => o.url);
}
