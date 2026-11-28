import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourceLink } from "../app/ui";

const url = "https://www.bizbuysell.com/listing/demo-ridgeline";
const render = (href: string | null = url) => renderToStaticMarkup(createElement(SourceLink, { href }, "Open source page"));

describe("source display", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("does not navigate to an external source during a fixture demo", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO", "1");
    expect(render()).toContain("Synthetic source");
    expect(render()).not.toContain("href=");
    expect(render(null)).toBe("");
  });

  it("keeps the real source link in normal mode", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO", "");
    expect(render()).toContain(`href="${url}"`);
    expect(render()).toContain("Open source page");
    expect(render("javascript:alert(1)")).not.toContain("href=");
  });
});
