import { describe, expect, it } from "vitest";
import { legalNav, legalSetupBanner } from "./legalCopyMeta";

describe("legalCopyMeta", () => {
  it("exposes matching EN/TA nav destinations", () => {
    expect(legalNav.en.map((l) => l.href)).toEqual(legalNav.ta.map((l) => l.href));
    expect(legalNav.en.length).toBeGreaterThanOrEqual(6);
    expect(legalNav.ta.every((l) => l.label.trim().length > 0)).toBe(true);
  });

  it("setup banner mentions missing keys in both locales", () => {
    const missing = ["NEXT_PUBLIC_SUPPORT_EMAIL"];
    expect(legalSetupBanner.en(missing)).toContain("NEXT_PUBLIC_SUPPORT_EMAIL");
    expect(legalSetupBanner.ta(missing)).toContain("NEXT_PUBLIC_SUPPORT_EMAIL");
    expect(legalSetupBanner.en([])).toMatch(/not fully published/i);
  });
});
