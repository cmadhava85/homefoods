import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { assertSoloKitchenSlug, isSoloKitchenMode, soloKitchenSlug } from "./soloKitchen.js";

const KEYS = ["SOLO_KITCHEN_SLUG", "NEXT_PUBLIC_SOLO_KITCHEN_SLUG"] as const;
const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    const v = saved[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("soloKitchen (api)", () => {
  it("is off by default", () => {
    assert.equal(soloKitchenSlug(), null);
    assert.equal(isSoloKitchenMode(), false);
  });

  it("accepts a valid slug", () => {
    process.env.SOLO_KITCHEN_SLUG = "csk-homemade-delights";
    assert.equal(soloKitchenSlug(), "csk-homemade-delights");
    assert.equal(isSoloKitchenMode(), true);
  });

  it("falls back to NEXT_PUBLIC_SOLO_KITCHEN_SLUG", () => {
    process.env.NEXT_PUBLIC_SOLO_KITCHEN_SLUG = "csk-homemade-delights";
    assert.equal(soloKitchenSlug(), "csk-homemade-delights");
  });

  it("rejects invalid slugs", () => {
    process.env.SOLO_KITCHEN_SLUG = "No Spaces!";
    assert.equal(soloKitchenSlug(), null);
  });

  it("assertSoloKitchenSlug is a no-op when solo is off", () => {
    assert.doesNotThrow(() => assertSoloKitchenSlug("any-kitchen"));
  });

  it("assertSoloKitchenSlug allows only the solo kitchen", () => {
    process.env.SOLO_KITCHEN_SLUG = "csk-homemade-delights";
    assert.doesNotThrow(() => assertSoloKitchenSlug("csk-homemade-delights"));
    assert.throws(() => assertSoloKitchenSlug("amma-priya"), (err: { statusCode?: number }) => {
      assert.equal(err.statusCode, 404);
      return true;
    });
  });
});
