import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageRow } from "@/lib/ai/client";
import { LimitError } from "@/lib/limits";
import { aboutLinks, htmlToText, publishedDateOf, titleOf } from "@/lib/web/html";
import { assertPublicUrl, isPrivateAddress } from "@/lib/web/fetch";
import { tavilySearch } from "@/lib/web/tavily";

describe("htmlToText", () => {
  const html = `<html><head><title>Acme &amp; Sons</title><meta property="article:published_time" content="2025-03-04T10:00:00Z"></head>
  <body><script>alert("x")</script><style>.a{}</style><nav><a href="/about-us">About us</a> <a href="/contact">Contact</a> <a href="https://other.com/about">x</a></nav>
  <p>Acme&rsquo;s revenue was <b>$12M</b> in 2025.</p><div>Call&nbsp;(937) 555-0100</div></body></html>`;

  it("drops scripts and styles, keeps block breaks, decodes entities", () => {
    const t = htmlToText(html);
    expect(t).not.toMatch(/alert|\.a\{/);
    expect(t).toContain("Acme’s revenue was $12M in 2025.");
    expect(t).toContain("Call (937) 555-0100");
  });

  it("reads the title and publication date", () => {
    expect(titleOf(html)).toBe("Acme & Sons");
    expect(publishedDateOf(html)).toBe("2025-03-04");
  });

  it("finds same-site about links first, ignores other sites", () => {
    expect(aboutLinks(html, "https://www.acme.com/")).toEqual(["https://www.acme.com/about-us", "https://www.acme.com/contact"]);
  });

  it("handles unquoted hrefs in minified HTML", () => {
    expect(aboutLinks("<a href=/our-story>Story</a><a href=/blog>Blog</a>", "https://acme.com")).toEqual(["https://acme.com/our-story"]);
  });
});

describe("fetch guard", () => {
  it("flags private, loopback, link-local and metadata addresses", () => {
    for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.20.1.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  it("refuses non-http schemes, credentials, localhost and private IP URLs", async () => {
    await expect(assertPublicUrl("file:///etc/passwd")).rejects.toThrow();
    await expect(assertPublicUrl("http://user:pw@example.com/")).rejects.toThrow();
    await expect(assertPublicUrl("http://localhost:3000/")).rejects.toThrow();
    await expect(assertPublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow();
    await expect(assertPublicUrl("http://[::1]/")).rejects.toThrow();
  });
});

describe("tavilySearch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function ctxWith(spent: { runSpendUsd: number; runSearches: number }) {
    const rows: UsageRow[] = [];
    return {
      rows,
      ctx: {
        runId: "r1",
        deadline: Date.now() + 60_000,
        usage: {
          spent: async () => ({ ...spent, daySpendUsd: spent.runSpendUsd, daySearches: spent.runSearches }),
          record: async (r: UsageRow) => void rows.push(r),
        },
      },
    };
  }

  it("records one search and its credit cost", async () => {
    vi.stubEnv("TAVILY_API_KEY", "test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ results: [{ url: "https://acme.com", title: "Acme", content: "HVAC", published_date: null }], usage: { credits: 1 } }), {
          status: 200,
        }),
      ),
    );
    const { ctx, rows } = ctxWith({ runSpendUsd: 0, runSearches: 0 });
    const r = await tavilySearch(ctx, "discover:search", "hvac ohio", { maxResults: 5 });
    expect(r.results[0].url).toBe("https://acme.com");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ web_search_requests: 1, search_cost_usd: 0.008 });
  });

  it("refuses a search that would cross the run search cap, before sending it", async () => {
    vi.stubEnv("TAVILY_API_KEY", "test");
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const { ctx } = ctxWith({ runSpendUsd: 0, runSearches: 25 });
    await expect(tavilySearch(ctx, "discover:search", "x", { maxResults: 5 })).rejects.toBeInstanceOf(LimitError);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("resultNamesCompany", () => {
  it("matches a headline that drops the descriptive tail via the domain label", async () => {
    const { resultNamesCompany } = await import("@/lib/ai/stages");
    const name = "Service Experts Heating & Air Conditioning";
    expect(resultNamesCompany("Lennox International Acquires Service Experts, Inc.", name, "serviceexperts.com")).toBe(true);
    expect(resultNamesCompany("Service Experts Heating & Air Conditioning revenue", name, null)).toBe(true);
    expect(resultNamesCompany("Top 10 HVAC companies in Texas", name, "serviceexperts.com")).toBe(false);
    // Short, generic labels are not used.
    expect(resultNamesCompany("ABC news", "ABC Heating Company", "abc.com")).toBe(false);
  });
});

describe("topUpQueries", () => {
  it("fills a short model list to the full count with new places and no money words", async () => {
    const { topUpQueries } = await import("@/lib/ai/stages");
    const { criteria } = await import("./fixtures/builders");
    const c = criteria();
    const out = topUpQueries(["HVAC maintenance service Houston, TX"], c, 4);
    expect(out).toHaveLength(4);
    expect(out[0]).toBe("HVAC maintenance service Houston, TX");
    expect(new Set(out.map((q) => q.toLowerCase())).size).toBe(4);
    for (const q of out) expect(q).not.toMatch(/\$|ebitda|revenue|million/i);
    expect(out.slice(1).join(" ")).not.toMatch(/houston/i);
  });
  it("uses the thesis states when the geography is a state", async () => {
    const { topUpQueries } = await import("@/lib/ai/stages");
    const { criteria } = await import("./fixtures/builders");
    const c = criteria({ geography: { description: "Texas", country: "US", states: ["TX"] } });
    const out = topUpQueries([], c, 3);
    expect(out).toHaveLength(3);
    for (const q of out) expect(q).toMatch(/texas/i);
  });
  it("leaves a full list alone", async () => {
    const { topUpQueries } = await import("@/lib/ai/stages");
    const { criteria } = await import("./fixtures/builders");
    expect(topUpQueries(["a", "b", "c", "d"], criteria(), 4)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("describeCriteria", () => {
  it("can leave size out so the candidate step never filters on it", async () => {
    const { describeCriteria } = await import("@/lib/ai/stages");
    const { criteria } = await import("./fixtures/builders");
    expect(describeCriteria(criteria())).toMatch(/Size:/);
    expect(describeCriteria(criteria(), { size: false })).not.toMatch(/Size:|EBITDA|\d{6,}/);
  });
});
