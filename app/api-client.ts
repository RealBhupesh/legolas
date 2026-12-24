"use client";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

/**
 * A small shared cache for GET requests. A page shows what it last knew at once and refreshes in
 * the background, so going back to a screen is instant. Unchanged answers (same ETag) don't re-render.
 */
interface Snapshot<T = unknown> {
  data?: T;
  error?: string;
  status?: number;
}
interface Entry {
  snap: Snapshot;
  etag: string | null;
  at: number;
  subs: Set<() => void>;
  inflight?: Promise<void>;
  /** Bumped by each write, so a read that started before it can't put old data back. */
  gen: number;
}
const EMPTY: Snapshot = {};
const FRESH_MS = 3_000;
const MAX_ENTRIES = 80;
const cache = new Map<string, Entry>();

function entry(url: string): Entry {
  let e = cache.get(url);
  if (!e) {
    if (cache.size >= MAX_ENTRIES) for (const [k, old] of cache) if (!old.subs.size && !old.inflight) { cache.delete(k); break; }
    e = { snap: EMPTY, etag: null, at: 0, subs: new Set(), gen: 0 };
    cache.set(url, e);
  }
  return e;
}

function set(e: Entry, snap: Snapshot) {
  e.snap = snap;
  for (const s of e.subs) s();
}

function load(url: string): Promise<void> {
  const e = entry(url);
  if (e.inflight) return e.inflight;
  const gen = e.gen;
  const p = (async () => {
    try {
      const r = await fetch(url);
      if (r.status === 401) return void (window.location.href = "/login");
      const etag = r.headers.get("etag");
      const body = await r.json().catch(() => null);
      if (e.gen !== gen) return;
      e.at = Date.now();
      if (!r.ok) return set(e, { data: e.snap.data, status: r.status, error: body?.error ?? `Something went wrong (${r.status}).` });
      if (etag && etag === e.etag && !e.snap.error) return;
      e.etag = etag;
      set(e, { data: body });
    } catch {
      if (e.gen === gen) set(e, { data: e.snap.data, error: "Can't reach the server. Check your connection." });
    }
  })().finally(() => {
    if (e.inflight === p) e.inflight = undefined;
  });
  e.inflight = p;
  return p;
}

/** Fetch ahead of a likely click (hover or focus). */
export function prefetch(url: string) {
  if (Date.now() - entry(url).at > FRESH_MS) void load(url);
}

/** After a write: refetch what is on screen under this prefix and forget the rest. */
export function invalidate(...prefixes: string[]) {
  for (const [url, e] of cache) {
    if (!prefixes.some((p) => url.startsWith(p))) continue;
    e.gen++;
    e.at = 0;
    e.inflight = undefined;
    if (e.subs.size) void load(url);
    else cache.delete(url);
  }
}

/** Show a change at once; the following invalidate() replaces it with the server's answer. */
export function patchCache<T>(url: string, fn: (data: T) => T) {
  const e = cache.get(url);
  if (!e?.snap.data) return;
  e.gen++;
  e.etag = null;
  e.inflight = undefined;
  set(e, { data: fn(e.snap.data as T) });
}

/** `keep` shows the previous URL's data until the new one arrives (paging, filtering). */
export function useApi<T>(url: string | null, opts: { pollMs?: number | null; keep?: boolean } = {}): Snapshot<T> & { stale: boolean } {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (!url) return () => {};
      const e = entry(url);
      e.subs.add(cb);
      return () => e.subs.delete(cb);
    },
    [url],
  );
  const snap = useSyncExternalStore(subscribe, () => (url ? (cache.get(url)?.snap ?? EMPTY) : EMPTY), () => EMPTY) as Snapshot<T>;
  useEffect(() => {
    if (url && Date.now() - entry(url).at > FRESH_MS) void load(url);
  }, [url]);
  const { pollMs, keep } = opts;
  useEffect(() => {
    if (!url || !pollMs) return;
    const t = setInterval(() => document.visibilityState === "visible" && void load(url), pollMs);
    return () => clearInterval(t);
  }, [url, pollMs]);
  const last = useRef<T | undefined>(undefined);
  useEffect(() => {
    if (snap.data !== undefined) last.current = snap.data;
  }, [snap.data]);
  const stale = keep === true && snap.data === undefined && !snap.error && last.current !== undefined;
  return stale ? { data: last.current, stale } : { ...snap, stale: false };
}

/** Send a change. Resolves to the response body, or throws an Error with a readable message. */
export async function send<T = Record<string, unknown>>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error("Can't reach the server. Check your connection.");
  }
  if (r.status === 401) window.location.href = "/login";
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error ?? `That did not work (${r.status}).`);
  return d as T;
}
