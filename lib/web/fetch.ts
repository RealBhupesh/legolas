import { BOUNDS } from "../config";
import { assertPublicUrl, guardedFetch } from "./guard";
import { htmlToText, publishedDateOf, titleOf } from "./html";
import { pdfText } from "./pdf";
import { canRender, renderHtml } from "./render";
import { robotsAllow, USER_AGENT } from "./robots";

/**
 * Our own page fetcher. The code, not the model, holds the page text that verification checks.
 * Guards: public addresses only (see guard.ts), robots.txt on every hop, timeout, byte cap. PDFs are
 * read in a separate thread. A page that needs JavaScript is opened in a browser when one is set up;
 * otherwise it comes back thin, and that is reported, not hidden.
 */

export interface FetchedPage {
  url: string; // final URL after redirects
  requested_url: string;
  content_type: string; // "text/html", "text/plain", "application/pdf", ...
  text: string;
  html: string; // raw HTML (kept only in memory, for link discovery)
  title: string;
  source_date: string | null;
  retrieved_at: string;
  error: string | null;
  via: "direct" | "browser" | "tavily_extract";
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(Math.min(total, maxBytes));
  let off = 0;
  for (const c of chunks) {
    out.set(c.subarray(0, out.length - off), off);
    off += c.byteLength;
    if (off >= out.length) break;
  }
  return out;
}

/** The site asks not to be read. Callers must not read it another way either. */
export const ROBOTS_ERROR = "robots_disallow";

export async function fetchPage(rawUrl: string, deadline: number): Promise<FetchedPage> {
  const base: FetchedPage = {
    url: rawUrl,
    requested_url: rawUrl,
    content_type: "",
    text: "",
    html: "",
    title: "",
    source_date: null,
    retrieved_at: new Date().toISOString(),
    error: null,
    via: "direct",
  };
  const timeout = Math.min(BOUNDS.fetchTimeoutMs, deadline - Date.now() - 1_000);
  if (timeout <= 1_000) return { ...base, error: "deadline" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    let url = rawUrl;
    let res: Response | null = null;
    for (let hop = 0; hop < 5; hop++) {
      const u = assertPublicUrl(url);
      if (!(await robotsAllow(u))) return { ...base, url, error: ROBOTS_ERROR };
      res = await guardedFetch(u, {
        signal: controller.signal,
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = new URL(res.headers.get("location")!, u).href;
        await res.body?.cancel();
        continue;
      }
      break;
    }
    if (!res) return { ...base, error: "no response" };
    if (res.status >= 300 && res.status < 400) return { ...base, url, error: "too many redirects" };
    if (!res.ok) {
      await res.body?.cancel();
      return { ...base, url, error: `http_${res.status}` };
    }
    const ct = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (ct === "application/pdf" || url.toLowerCase().endsWith(".pdf")) {
      const bytes = await readCapped(res, BOUNDS.pdfMaxBytes);
      // A cut-off file can't be read reliably, so an oversized one stays unread.
      const text = bytes.length < BOUNDS.pdfMaxBytes ? await pdfText(bytes, Math.min(20_000, deadline - Date.now() - 1_000)) : null;
      return { ...base, url, content_type: "application/pdf", text: text ?? "", retrieved_at: new Date().toISOString() };
    }
    if (ct && !ct.startsWith("text/") && ct !== "application/xhtml+xml") {
      await res.body?.cancel();
      return { ...base, url, content_type: ct };
    }
    const bytes = await readCapped(res, BOUNDS.fetchMaxBytes);
    let body = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const isHtml = ct.includes("html") || /<html|<body|<div/i.test(body.slice(0, 2000));
    let text = (isHtml ? htmlToText(body) : body).slice(0, BOUNDS.pageTextChars);
    let via: FetchedPage["via"] = "direct";
    if (isHtml && text.length < BOUNDS.thinChars && canRender()) {
      const rendered = await renderHtml(url, Math.min(15_000, deadline - Date.now() - 1_000));
      const seen = rendered ? htmlToText(rendered).slice(0, BOUNDS.pageTextChars) : "";
      if (seen.length > text.length) [body, text, via] = [rendered!, seen, "browser"];
    }
    return {
      ...base,
      url,
      via,
      content_type: isHtml ? "text/html" : "text/plain",
      text,
      html: isHtml ? body : "",
      title: isHtml ? titleOf(body) : "",
      source_date: isHtml ? publishedDateOf(body) : null,
      retrieved_at: new Date().toISOString(),
    };
  } catch (e) {
    return { ...base, error: controller.signal.aborted ? "timeout" : (e as Error).message.slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}
