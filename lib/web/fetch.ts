import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { BOUNDS } from "../config";
import { htmlToText, publishedDateOf, titleOf } from "./html";

/**
 * Our own page fetcher. The code, not the model, holds the page text that verification checks.
 * Guards: http(s) only, no private/loopback/link-local addresses (checked on every redirect),
 * timeout, byte cap. Pages that need JavaScript come back thin; that is reported, not hidden.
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
  via: "direct" | "tavily_extract";
}

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateIPv4(ip);
  const v = ip.toLowerCase();
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http(s) URLs are fetched");
  if (u.username || u.password) throw new Error("URLs with credentials are not fetched");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("local hostnames are not fetched");
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("address is private or unresolvable");
  return u;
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

const UA = "Mozilla/5.0 (compatible; DealDiscoveryResearch/0.1; evidence fetch for acquisition research)";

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
      const u = await assertPublicUrl(url);
      res = await fetch(u, {
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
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
      await res.body?.cancel();
      return { ...base, url, content_type: "application/pdf" };
    }
    if (ct && !ct.startsWith("text/") && ct !== "application/xhtml+xml") {
      await res.body?.cancel();
      return { ...base, url, content_type: ct };
    }
    const bytes = await readCapped(res, BOUNDS.fetchMaxBytes);
    const body = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const isHtml = ct.includes("html") || /<html|<body|<div/i.test(body.slice(0, 2000));
    const text = (isHtml ? htmlToText(body) : body).slice(0, BOUNDS.pageTextChars);
    return {
      ...base,
      url,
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
