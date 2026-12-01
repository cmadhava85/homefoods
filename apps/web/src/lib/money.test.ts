import { describe, expect, it } from "vitest";
import { formatInr, formatInrAmount } from "./money";

describe("INR amounts", () => {
  it("preserves paise and Indian digit grouping", () => {
    expect(formatInrAmount(1_234_567)).toBe("12,345.67");
    expect(formatInrAmount(250)).toBe("2.50");
    expect(formatInr(101)).toBe("₹1.01");
  });

  it("keeps whole-rupee amounts concise", () => {
    expect(formatInrAmount(12_300)).toBe("123");
    expect(formatInr(0)).toBe("₹0");
  });
});
