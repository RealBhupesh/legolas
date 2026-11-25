import { describe, expect, it } from "vitest";
import { actualCost, checkCall, worstCaseCost } from "@/lib/limits";
import { csvCell, toCsv } from "@/lib/csv";

const gather = { model: "openai/gpt-oss-120b", inputTokens: 1_000_000, maxTokens: 100_000, searchMaxUses: 1 };

describe("limits", () => {
  it("computes worst-case cost from max_uses and max_tokens at list price", () => {
    // 1M * $0.15/M + 100k * $0.60/M + 1 Tavily credit * $0.008
    expect(worstCaseCost(gather)).toBeCloseTo(0.15 + 0.06 + 0.008, 6);
  });

  it("refuses a call that would cross the run spend cap before it is sent", () => {
    const r = checkCall({ runSpendUsd: 2.85, runSearches: 0, daySpendUsd: 2.85, daySearches: 0 }, gather, true);
    expect(r.ok).toBe(false);
    expect(r.scope).toBe("run");
  });

  it("refuses a call that would cross the run search cap", () => {
    const r = checkCall({ runSpendUsd: 0, runSearches: 25, daySpendUsd: 0, daySearches: 25 }, gather, true);
    expect(r).toMatchObject({ ok: false, scope: "run" });
  });

  it("refuses a call that would cross the daily cap", () => {
    expect(checkCall({ runSpendUsd: 0, runSearches: 0, daySpendUsd: 9.85, daySearches: 0 }, gather, true)).toMatchObject({
      ok: false,
      scope: "daily",
    });
    expect(checkCall({ runSpendUsd: 0, runSearches: 0, daySpendUsd: 0, daySearches: 100 }, gather, true)).toMatchObject({
      ok: false,
      scope: "daily",
    });
  });

  it("allows a call under every cap", () => {
    expect(checkCall({ runSpendUsd: 0.5, runSearches: 4, daySpendUsd: 1, daySearches: 10 }, gather, true).ok).toBe(true);
  });

  it("prices actual usage including searches", () => {
    expect(actualCost("openai/gpt-oss-120b", { input_tokens: 1_000_000, output_tokens: 100_000 }, 3)).toBeCloseTo(0.15 + 0.06 + 0.024, 6);
    expect(actualCost("openai/gpt-oss-20b", { input_tokens: 1_000_000, output_tokens: 1_000_000 }, 0)).toBeCloseTo(0.075 + 0.3, 6);
  });
});

describe("csv", () => {
  it("prefixes formula-leading cells to block formula injection", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("plain")).toBe("plain");
    expect(toCsv(["a", "b"], [["x,y", null]])).toBe('a,b\r\n"x,y",\r\n');
  });
});
