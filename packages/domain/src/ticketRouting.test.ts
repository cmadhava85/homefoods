import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ticketNotifyCook,
  ticketNotifyPlatform,
  ticketOwnerFor,
} from "./ticketRouting.js";

describe("ticketOwnerFor", () => {
  it("routes food quality / wrong item to cook", () => {
    assert.equal(ticketOwnerFor({ category: "QUALITY" }), "COOK");
    assert.equal(ticketOwnerFor({ category: "WRONG_ITEM" }), "COOK");
  });

  it("routes payment and cook-raised tickets to platform", () => {
    assert.equal(ticketOwnerFor({ category: "PAYMENT" }), "PLATFORM");
    assert.equal(ticketOwnerFor({ category: "COOK_OPS" }), "PLATFORM");
    assert.equal(ticketOwnerFor({ category: "QUALITY", source: "COOK" }), "PLATFORM");
  });

  it("routes delivery issues by logistics mode", () => {
    assert.equal(
      ticketOwnerFor({ category: "MISSING_DELIVERY", logisticsMode: "SELF" }),
      "COOK",
    );
    assert.equal(
      ticketOwnerFor({ category: "DELAY", logisticsMode: "PARTNER" }),
      "PLATFORM",
    );
  });

  it("treats foodborne as platform-led with dual notify", () => {
    assert.equal(ticketOwnerFor({ category: "FOODBORNE" }), "PLATFORM");
    assert.equal(ticketNotifyPlatform("PLATFORM", "FOODBORNE"), true);
    assert.equal(ticketNotifyCook("PLATFORM", "FOODBORNE"), true);
    assert.equal(ticketNotifyCook("PLATFORM", "PAYMENT"), false);
    assert.equal(ticketNotifyPlatform("COOK", "QUALITY"), false);
  });
});
