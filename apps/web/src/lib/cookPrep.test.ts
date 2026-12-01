import { describe, expect, it } from "vitest";
import { prepTotals } from "./cookPrep";

describe("prepTotals", () => {
  it("counts plates still to cook by dish, including less-spicy plates", () => {
    expect(
      prepTotals([
        { itemName: "Sambar Rice", qty: 2, spice: "NORMAL", status: "PAID" },
        { itemName: "Sambar Rice", qty: 1, spice: "LESS", status: "COOKING" },
        { itemName: "Curd Rice", qty: 1, spice: "NORMAL", status: "PAID" },
      ]),
    ).toEqual([
      { itemName: "Sambar Rice", plates: 3, lessSpicy: 1, cancelPending: 0 },
      { itemName: "Curd Rice", plates: 1, lessSpicy: 0, cancelPending: 0 },
    ]);
  });

  it("leaves out packed, delivered and unpaid orders, and lists cancel requests separately", () => {
    expect(
      prepTotals([
        { itemName: "Sambar Rice", qty: 1, spice: "NORMAL", status: "PACKED" },
        { itemName: "Sambar Rice", qty: 1, spice: "NORMAL", status: "DELIVERED" },
        { itemName: "Sambar Rice", qty: 1, spice: "NORMAL", status: "AWAITING_PAYMENT" },
        { itemName: "Sambar Rice", qty: 2, spice: "NORMAL", status: "CANCEL_REQUESTED" },
      ]),
    ).toEqual([{ itemName: "Sambar Rice", plates: 0, lessSpicy: 0, cancelPending: 2 }]);
  });
});
