import { createServer, request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { excerpt } from "@/lib/text";
import { assertPublicUrl, guardedLookup, guardedProxy, isPrivateAddress } from "@/lib/web/guard";
import { pdfText } from "@/lib/web/pdf";
import { canRender, renderHtml } from "@/lib/web/render";
import { allowedBy, parseRobots } from "@/lib/web/robots";

/** A small but real one-page PDF, with one text line per entry. */
export function makePdf(lines: string[]): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td ${lines.map((l) => `(${l.replace(/[()\\]/g, "\\$&")}) Tj 0 -20 Td`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const at = objs.map((o, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

describe("address guard", () => {
  it("blocks IPv4 addresses written as IPv6, in every spelling the URL parser produces", () => {
    for (const u of ["http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/", "http://[64:ff9b::7f00:1]/", "http://[2002:7f00:1::]/", "http://2130706433/", "http://0x7f.1/", "http://localhost./"])
      expect(() => assertPublicUrl(u), u).toThrow();
    expect(isPrivateAddress("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateAddress("::ffff:7f00:1")).toBe(true);
  });

  it("checks the addresses the connection will really use, so a second DNS answer can't swap them", () => {
    const answers = (list: Array<{ address: string; family: number }>) => ((_h: string, _o: unknown, cb: (e: null, a: unknown) => void) => cb(null, list)) as never;
    const run = (list: Array<{ address: string; family: number }>) => {
      let out: unknown[] = [];
      guardedLookup("evil.test", { all: true }, (...a) => (out = a), answers(list));
      return out;
    };
    expect(run([{ address: "93.184.216.34", family: 4 }])).toEqual([null, [{ address: "93.184.216.34", family: 4 }]]);
    expect(run([{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }])[0]).toBeInstanceOf(Error);
    expect(run([])[0]).toBeInstanceOf(Error);
  });

  it("gives the browser a proxy that refuses this machine, in both request forms", async () => {
    const inside = createServer((_q, r) => r.end("secret"));
    await new Promise<void>((r) => inside.listen(0, "127.0.0.1", r));
    const target = (inside.address() as { port: number }).port;
    const proxy = await guardedProxy();
    try {
      const plain = await new Promise<number>((resolve) => request({ port: proxy.port, host: "127.0.0.1", path: `http://127.0.0.1:${target}/` }, (r) => (r.resume(), resolve(r.statusCode!))).end());
      const tunnel = await new Promise<number>((resolve) => request({ port: proxy.port, host: "127.0.0.1", method: "CONNECT", path: "127.0.0.1:443" }).on("connect", (r) => resolve(r.statusCode!)).end());
      expect([plain, tunnel]).toEqual([403, 403]);
    } finally {
      proxy.close();
      inside.close();
    }
  });
});

describe("robots.txt", () => {
  const rules = parseRobots("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/press\nDisallow: /*.pdf$ # files\nDisallow:\n");
  it("applies the * group, longest rule first, with wildcards", () => {
    expect(["/", "/private/x", "/private/press/1", "/a/b.pdf", "/a/b.pdf?x=1"].map((p) => allowedBy(rules, p))).toEqual([true, false, true, false, true]);
  });
  it("uses our own group when there is one, and allows everything without a file", () => {
    expect(allowedBy(parseRobots("User-agent: *\nDisallow:\nUser-agent: legolas\nDisallow: /"), "/")).toBe(false);
    expect(allowedBy(parseRobots("User-agent: a\nUser-agent: *\nDisallow: /x"), "/x")).toBe(false);
    expect(allowedBy([], "/anything")).toBe(true);
  });
  it("stays fast on a hostile pattern", () => {
    const t = Date.now();
    allowedBy(parseRobots(`User-agent: *\nDisallow: /${"*a".repeat(5000)}$`), `/${"a".repeat(4000)}b`);
    expect(Date.now() - t).toBeLessThan(200);
  });
});

describe("PDF text", () => {
  it("reads lines, and returns null for a file that isn't a PDF", async () => {
    expect(await pdfText(makePdf(["Acme Air annual report", "Revenue was $12.4 million in 2025"]))).toBe("Acme Air annual report\nRevenue was $12.4 million in 2025");
    expect(await pdfText(new TextEncoder().encode("not a pdf"))).toBeNull();
  });
});

describe("page rendering", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is off until a browser is set up", async () => {
    vi.stubEnv("BROWSER_PATH", "");
    expect(canRender()).toBe(false);
    expect(await renderHtml("https://example.com/", 10_000)).toBeNull();
  });

  // Needs a real browser: BROWSER_PATH=/path/to/chrome npm test
  it.runIf(process.env.BROWSER_PATH)("runs a page's scripts, and keeps them away from this machine", async () => {
    let hits = 0;
    const inside = createServer((_q, r) => (hits++, r.setHeader("access-control-allow-origin", "*"), r.end("secret")));
    await new Promise<void>((r) => inside.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(inside.address() as { port: number }).port}/`;
    const page = `<body><script>document.body.append("Written by "+"script. ");fetch(${JSON.stringify(url)}).then(r=>r.text()).then(t=>document.body.append(t)).catch(()=>document.body.append("Kept "+"out."))</script>`;
    const html = await renderHtml(`data:text/html,${encodeURIComponent(page)}`, 15_000);
    inside.close();
    expect(html).toContain("Written by script.");
    expect(html).not.toMatch(/>.*secret/);
    expect(hits).toBe(0);
  }, 20_000);
});

describe("excerpt", () => {
  it("keeps the opening and the money lines of a long page, and marks the gaps", () => {
    const text = [...Array(200).fill("Filler about filters and ducts."), "FY2025 results", "Revenue was $12.4 million", "Thanks", ...Array(200).fill("More filler text.")].join("\n");
    const out = excerpt(text, 2000);
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out).toContain("[...]\nFY2025 results\nRevenue was $12.4 million\nThanks");
    expect(excerpt("short", 100)).toBe("short");
  });
});
