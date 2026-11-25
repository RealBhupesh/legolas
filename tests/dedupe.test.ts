import { describe, expect, it } from "vitest";
import { dedupeCompanies, type DedupeCompany } from "@/lib/dedupe";
import { identityDomain, registrableDomain } from "@/lib/domains";

function co(p: Partial<DedupeCompany> & { id: string; display_name: string }): DedupeCompany {
  return { primary_domain: null, state: null, verified_phones: [], verified_addresses: [], ...p };
}

describe("domains", () => {
  it("uses the Public Suffix List with private suffixes", () => {
    expect(registrableDomain("https://shop.acme.co.uk/about")).toBe("acme.co.uk");
    expect(registrableDomain("https://acme.wixsite.com/home")).toBe("acme.wixsite.com");
  });

  it("a LinkedIn or Yelp URL is never an identity", () => {
    expect(identityDomain("https://www.linkedin.com/company/acme")).toBeNull();
    expect(identityDomain("https://www.yelp.com/biz/acme-dayton")).toBeNull();
    expect(identityDomain("https://www.bizbuysell.com/listing/1")).toBeNull();
    expect(identityDomain("https://acme.wixsite.com/home")).toBeNull();
    expect(identityDomain("acmehvac.com")).toBe("acmehvac.com");
  });
});

describe("dedupeCompanies", () => {
  it("merges same registrable domain and same normalized name", () => {
    const r = dedupeCompanies([
      co({ id: "a", display_name: "Acme Heating, Inc.", primary_domain: "acmehvac.com" }),
      co({ id: "b", display_name: "Acme Heating LLC", primary_domain: "acmehvac.com" }),
    ]);
    expect(r.mergedInto.get("b")).toBe("a");
    expect(r.merges).toHaveLength(1);
    expect(r.merges[0].matched_key).toMatch(/domain/);
  });

  it("two businesses on one domain with different names stay separate and flagged", () => {
    const r = dedupeCompanies([
      co({ id: "a", display_name: "Acme Heating", primary_domain: "acmegroup.com" }),
      co({ id: "b", display_name: "Acme Plumbing", primary_domain: "acmegroup.com" }),
    ]);
    expect(r.mergedInto.size).toBe(0);
    expect(r.flags.get("a")).toContain("shares a domain with Acme Plumbing");
    expect(r.flags.get("b")).toContain("shares a domain with Acme Heating");
  });

  it("a similar name in the same state with nothing else in common is flagged, not merged", () => {
    const r = dedupeCompanies([
      co({ id: "a", display_name: "Comfort Air Systems", primary_domain: "comfortair.com", state: "TX" }),
      co({ id: "b", display_name: "Comfort Air System", primary_domain: "comfortairsystem.net", state: "TX" }),
    ]);
    expect(r.mergedInto.size).toBe(0);
    expect(r.flags.get("a")?.[0]).toMatch(/possible duplicate of Comfort Air System/);
    expect(r.flags.get("b")?.[0]).toMatch(/possible duplicate/);
  });

  it("companies without websites merge only on a verified phone or address plus a similar name", () => {
    const phoneMatch = dedupeCompanies([
      co({ id: "a", display_name: "Joe's Heating", verified_phones: ["(937) 555-0100"] }),
      co({ id: "b", display_name: "Joes Heating", verified_phones: ["+1 937-555-0100"] }),
    ]);
    expect(phoneMatch.mergedInto.get("b")).toBe("a");

    const nameOnly = dedupeCompanies([
      co({ id: "a", display_name: "Joe's Heating", state: "OH" }),
      co({ id: "b", display_name: "Joes Heating", state: "OH" }),
    ]);
    expect(nameOnly.mergedInto.size).toBe(0);
    expect(nameOnly.flags.get("a")).toBeDefined();

    const phoneButDifferentName = dedupeCompanies([
      co({ id: "a", display_name: "Joe's Heating", verified_phones: ["9375550100"] }),
      co({ id: "b", display_name: "Riverside Mechanical", verified_phones: ["9375550100"] }),
    ]);
    expect(phoneButDifferentName.mergedInto.size).toBe(0);
  });

  it("same name with different verified addresses stays separate", () => {
    const r = dedupeCompanies([
      co({ id: "a", display_name: "ABC Heating", state: "OH", verified_addresses: ["10 Main St, Dayton, OH 45402"] }),
      co({ id: "b", display_name: "ABC Heating", state: "OH", verified_addresses: ["99 Oak Ave, Toledo, OH 43604"] }),
    ]);
    expect(r.mergedInto.size).toBe(0);
    expect(r.flags.size).toBe(0);
  });

  it("different domains with the same verified phone and address merge and record both domains", () => {
    const r = dedupeCompanies([
      co({ id: "a", display_name: "Acme Heating", primary_domain: "acmehvac.com", verified_phones: ["9375550100"], verified_addresses: ["10 Main Street, Dayton, OH 45402"] }),
      co({ id: "b", display_name: "Acme Comfort", primary_domain: "acmecomfort.com", verified_phones: ["937.555.0100"], verified_addresses: ["10 Main St, Dayton, OH 45402"] }),
    ]);
    expect(r.mergedInto.get("b")).toBe("a");
    expect(r.extraDomains.get("a")).toEqual(["acmecomfort.com"]);
  });
});

describe("siteNamesCompany", () => {
  it("accepts a homepage that names the company, ignoring generic words", async () => {
    const { siteNamesCompany } = await import("@/lib/text");
    expect(siteNamesCompany("Martin Bros. Distributing Co. | Foodservice since 1951", "Martin Bros. Dist.")).toBe(true);
    expect(siteNamesCompany("Welcome to Kahn Mechanical Contractors", "Kahn Mechanical")).toBe(true);
    expect(siteNamesCompany("Greco and Sons - Italian food distributor", "Greco & Sons")).toBe(true);
  });
  it("rejects a guessed or directory site that does not name the company", async () => {
    const { siteNamesCompany } = await import("@/lib/text");
    expect(siteNamesCompany("Couple - The dating app that learns who you are", "Cougle Commission Company")).toBe(false);
    expect(siteNamesCompany("Buy Local Nebraska: find farms and food near you", "Lone Tree Foods")).toBe(false);
  });
});
