import { isMarket, marketDef } from "./market/markets";

// Client-safe: the pages, the weekly update and its Slack and email text all word changes the same way.

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const holder = (h: string) => {
  const m = /^([^,]+),\s*(.+)$/.exec(h);
  return titleCase(m ? `${m[2]} ${m[1]}` : h);
};
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);

/** License holders are filed as "LAST, FIRST". */
export const holderName = holder;

/** One sentence for a recorded change in the public license records. */
export function describeEvent(kind: string, d: Record<string, unknown>): string {
  switch (kind) {
    case "market.joined":
      {
      const where = isMarket(d.market) && d.market !== "tx-hvac" ? `the ${marketDef(d.market).short} list` : "the list";
      return d.returned ? "Licensed again after lapsing" : `New to ${where} with ${plural(list(d.licenses).length, "license")}`;
    }
    case "market.left":
      return "No longer holds a current license";
    case "license.transferred": {
      const from = ((d.from as Array<{ name: string }>) ?? []).map((f) => f.name).join(", ");
      return `Took over ${plural(list(d.licenses).length, "license")} from ${from}`;
    }
    case "license.count_changed":
      return `Went from ${d.before} to ${plural(Number(d.after), "license")}`;
    case "license.holders_changed":
      return `License holder changed from ${list(d.before).map(holder).join(", ") || "nobody"} to ${list(d.after).map(holder).join(", ") || "nobody"}`;
    default:
      return kind;
  }
}
