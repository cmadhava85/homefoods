import { describe, expect, it } from "vitest";
import { kitchenOrderHref, parseRetryParams } from "./kitchenHref";

describe("pay-again link", () => {
  it("round-trips the failed order's dish, date, qty and spice", () => {
    const href = kitchenOrderHref({
      slug: "csk",
      mealType: "LUNCH",
      retry: { menuItemId: 42, serviceDate: "2026-12-05", qty: 2, spice: "LESS" },
    });
    expect(href).toBe("/kitchen/csk?meal=lunch&date=2026-12-05&retry=42%3A2%3AL");
    const q = new URL(href, "http://x").searchParams;
    expect(parseRetryParams(q.get("date"), q.get("retry"))).toEqual({
      menuItemId: 42,
      serviceDate: "2026-12-05",
      qty: 2,
      spice: "LESS",
    });
  });

  it("ignores malformed params", () => {
    expect(parseRetryParams("2026-12-05", "42:0:N")).toBeNull();
    expect(parseRetryParams("05-12-2026", "42:1:N")).toBeNull();
    expect(parseRetryParams("2026-12-05", "x")).toBeNull();
    expect(parseRetryParams(null, "42:1:N")).toBeNull();
  });
});
