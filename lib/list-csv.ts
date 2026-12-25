/** Reading a pasted or uploaded company list. Client-safe: the browser shows the columns before anything is sent. */
export const LIST_FIELDS = ["name", "website", "city", "state", "phone"] as const;
export type ListField = (typeof LIST_FIELDS)[number];
export type ListRow = { name: string } & Partial<Record<Exclude<ListField, "name">, string>>;
export const MAX_LIST_ROWS = 2000;

/** Rows of cells. Reads commas, semicolons or tabs, quoted cells, and quoted line breaks. */
export function parseTable(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const first = src.slice(0, src.search(/[\r\n]|$/));
  const delimiter = ["\t", ";", ","].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (ch === '"' && !cell.trim()) (quoted = true), (cell = "");
    else if (ch === delimiter) row.push(cell.trim()), (cell = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
  }
  endRow();
  return rows;
}

const HEADERS: Record<ListField, RegExp[]> = {
  name: [/^(company|business|account|organi[sz]ation|firm)( name)?$/, /^(display |legal )?name$/, /company|business name/],
  website: [/^(website|domain|url|web ?site url|homepage)$/, /website|domain|url/],
  city: [/^city$/, /\bcity\b/],
  state: [/^(state|st|province)$/, /\bstate\b/],
  phone: [/^(phone|telephone|tel)( number)?$/, /phone/],
};

/** Which column holds each field, guessed from the header row. -1 when none looks right. */
export function guessColumns(header: string[]): Record<ListField, number> {
  const names = header.map((h) => h.toLowerCase().replace(/[_-]+/g, " ").trim());
  const used = new Set<number>();
  const pick = (f: ListField) => {
    for (const re of HEADERS[f]) {
      const i = names.findIndex((n, at) => !used.has(at) && re.test(n));
      if (i >= 0) return used.add(i), i;
    }
    return -1;
  };
  return Object.fromEntries(LIST_FIELDS.map((f) => [f, pick(f)])) as Record<ListField, number>;
}

/** Rows with a company name, using the chosen columns. */
export function toListRows(rows: string[][], columns: Record<ListField, number>): ListRow[] {
  return rows.flatMap((r) => {
    const at = (f: ListField) => (columns[f] >= 0 ? (r[columns[f]] ?? "").slice(0, 200) : "");
    if (!at("name")) return [];
    return [Object.fromEntries(LIST_FIELDS.map((f) => [f, at(f)]).filter(([, v]) => v)) as ListRow];
  });
}
