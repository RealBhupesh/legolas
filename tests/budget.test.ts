import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallContext, UsageRow } from "@/lib/ai/client";
import { LimitError } from "@/lib/limits";
import { mapPool } from "@/lib/pool";
import { allowLoginAttempt, clearLoginAttempts } from "@/lib/users";
import { tavilySearch } from "@/lib/web/tavily";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("spend caps with calls running side by side", () => {
  it("never sends more searches than the run cap allows", async () => {
    vi.stubEnv("RUN_SEARCH_LIMIT", "3");
    vi.stubEnv("TAVILY_API_KEY", "test");
    const rows: UsageRow[] = [];
    const ctx: CallContext = {
      runId: "r1",
      deadline: Date.now() + 60_000,
      usage: {
        spent: async () => ({ runSpendUsd: 0, daySpendUsd: 0, runSearches: rows.length, daySearches: rows.length }),
        record: async (r) => void rows.push(r),
      },
    };
    const send = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return Response.json({ results: [], usage: { credits: 1 } });
    });
    vi.stubGlobal("fetch", send);
    const settled = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => tavilySearch(ctx, "t", `q${i}`, { maxResults: 1 })));
    expect(send).toHaveBeenCalledTimes(3);
    const refused = settled.filter((s) => s.status === "rejected");
    expect(refused).toHaveLength(5);
    expect(refused.every((s) => s.reason instanceof LimitError)).toBe(true);
    // A finished or refused call gives its reservation back.
    rows.length = 2;
    await tavilySearch(ctx, "t", "again", { maxResults: 1 });
    expect(send).toHaveBeenCalledTimes(4);
  });
});

describe("mapPool", () => {
  it("keeps order, respects the limit, and stops starting work after an error", async () => {
    let active = 0;
    let peak = 0;
    const out = await mapPool([5, 1, 3, 2], 2, async (n) => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, n));
      active--;
      return n * 2;
    });
    expect(out).toEqual([10, 2, 6, 4]);
    expect(peak).toBe(2);
    const started: number[] = [];
    await expect(
      mapPool([0, 1, 2, 3], 1, async (n) => {
        started.push(n);
        if (n === 1) throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(started).toEqual([0, 1]);
  });
});

describe("sign-in throttle", () => {
  it("allows 10 tries per email per 15 minutes, separately per email", () => {
    const tries = (n: number, email: string, now: number) => Array.from({ length: n }, () => allowLoginAttempt(email, now)).filter(Boolean).length;
    expect(tries(12, "a@x.co", 0)).toBe(10);
    expect(tries(1, "b@x.co", 0)).toBe(1);
    expect(tries(1, "a@x.co", 16 * 60_000)).toBe(1);
    clearLoginAttempts("a@x.co");
    expect(tries(12, "a@x.co", 0)).toBe(10);
  });
});
