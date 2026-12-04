import { describe, expect, it } from "vitest";
import { csvCell, maskMobile, toCsv } from "./csv";

describe("csv export", () => {
  it("quotes commas/quotes/newlines and neutralises formulas", () => {
    expect(csvCell('Amma\'s "Box", OMR')).toBe('"Amma\'s ""Box"", OMR"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(-12)).toBe("-12");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [[1, "x\ny"]])).toBe('a,b\n1,"x\ny"');
  });

  it("masks mobiles to the last 4 digits", () => {
    expect(maskMobile("+919840111111")).toBe("••••1111");
    expect(maskMobile("")).toBe("");
  });
});
