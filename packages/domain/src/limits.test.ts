import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertOrderQty,
  assertPlatePriceRupees,
  clampOrderQty,
  isValidFssaiNumber,
  isValidIndianMobile,
  isValidOtp,
  isValidPinCode,
  ORDER_QTY_MAX,
  ORDER_QTY_MIN,
} from "./limits.js";

describe("limits", () => {
  it("validates Indian mobiles", () => {
    assert.equal(isValidIndianMobile("9876543210"), true);
    assert.equal(isValidIndianMobile("+91 98765 43210"), true);
    assert.equal(isValidIndianMobile("919876543210"), true);
    assert.equal(isValidIndianMobile("0876543210"), false);
    assert.equal(isValidIndianMobile("12345"), false);
    assert.equal(isValidIndianMobile("x9876543210"), false);
  });

  it("validates pin / OTP / FSSAI shapes", () => {
    assert.equal(isValidPinCode("600119"), true);
    assert.equal(isValidPinCode("60011"), false);
    assert.equal(isValidPinCode("6001199"), false);
    assert.equal(isValidPinCode("60011a9"), false);
    assert.equal(isValidOtp("123456"), true);
    assert.equal(isValidOtp("12345"), false);
    assert.equal(isValidFssaiNumber("12345678901234"), true);
    assert.equal(isValidFssaiNumber("123"), false);
    assert.equal(isValidFssaiNumber("123456789012345"), false);
  });

  it("clamps and asserts order qty", () => {
    assert.equal(clampOrderQty(0), ORDER_QTY_MIN);
    assert.equal(clampOrderQty(99), ORDER_QTY_MAX);
    assertOrderQty(1);
    assertOrderQty(ORDER_QTY_MAX);
    assert.throws(() => assertOrderQty(0));
    assert.throws(() => assertOrderQty(ORDER_QTY_MAX + 1));
  });

  it("asserts plate price rupees", () => {
    assertPlatePriceRupees(80);
    assert.throws(() => assertPlatePriceRupees(0));
    assert.throws(() => assertPlatePriceRupees(-1));
  });
});
