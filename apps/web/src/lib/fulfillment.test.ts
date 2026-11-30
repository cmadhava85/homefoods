import { describe, expect, it } from "vitest";
import { resolveEffectiveFulfillment, showFulfillmentChooser } from "./fulfillment";

describe("resolveEffectiveFulfillment", () => {
  it("honours available modes and falls back", () => {
    expect(
      resolveEffectiveFulfillment("PICKUP", { cookDelivery: true, pickup: true }, true),
    ).toBe("PICKUP");
    // Customer cart ignores arrange even if the cook flag is on
    expect(
      resolveEffectiveFulfillment(
        "CUSTOMER_ARRANGE",
        { cookDelivery: true, pickup: false, customerArrange: true },
        false,
      ),
    ).toBe("DELIVERY");
    expect(
      resolveEffectiveFulfillment(
        "DELIVERY",
        { cookDelivery: false, pickup: true, customerArrange: false },
        true,
      ),
    ).toBe("PICKUP");
  });

  it("shows chooser only when more than one path", () => {
    expect(showFulfillmentChooser({ cookDelivery: true }, false)).toBe(false);
    expect(showFulfillmentChooser({ cookDelivery: true, customerArrange: true }, false)).toBe(
      false,
    );
    expect(showFulfillmentChooser({ cookDelivery: true, pickup: true }, true)).toBe(true);
  });
});
