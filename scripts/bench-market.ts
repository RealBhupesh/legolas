/**
 * Offline benchmark of the Market import and list at full size: 20,500 synthetic licenses, a
 * stubbed portal and an in-memory database, so it never touches real data. npm run bench:market
 */
import { performance } from "node:perf_hooks";
import { importTexasHvac } from "../lib/market/import";
import { marketCompanies, marketStats } from "../lib/market/view";
import { memoryDb } from "../tests/fixtures/db";
import { portalFetch, registryFor, syntheticLicenses } from "../tests/fixtures/portal";

const results: Record<string, number> = {};
async function time(name: string, samples: number, fn: () => Promise<unknown>) {
  const ms: number[] = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    await fn();
    ms.push(performance.now() - start);
  }
  results[name] = +ms.sort((a, b) => a - b)[Math.floor(samples / 2)].toFixed(1);
}

const licenses = syntheticLicenses(20_500);
globalThis.fetch = portalFetch(licenses, licenses.filter((_, i) => i % 3 === 1 && i % 4).map(registryFor));
const db = await memoryDb();
await time("import_first_ms", 1, () => importTexasHvac(db));
await time("import_repeat_ms", 1, () => importTexasHvac(db));
await time("stats_ms", 9, () => marketStats(db));
await time("list_ms", 9, () => marketCompanies(db, { kind: "business" }));
await time("list_same_filter_ms", 9, () => marketCompanies(db, { kind: "business", page: 2 }, "bench"));
await time("search_ms", 9, () => marketCompanies(db, { q: "granite" }));
console.log(JSON.stringify(results, null, 1));
process.exit(0);
