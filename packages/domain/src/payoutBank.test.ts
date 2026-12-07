import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bankDetailsError, formatBankNote, parseBankNote } from "./payoutBank.js";

describe("bank payout details", () => {
  it("formats and parses back, cleaning spaces and case", () => {
    const note = formatBankNote({ holder: " Lakshmi  R ", account: "1234 5678 9012", ifsc: "sbin0001234" });
    assert.equal(note, "Lakshmi R · A/c 123456789012 · IFSC SBIN0001234");
    assert.deepEqual(parseBankNote(note), { holder: "Lakshmi R", account: "123456789012", ifsc: "SBIN0001234" });
  });

  it("points at the wrong field", () => {
    assert.equal(bankDetailsError({ holder: "L", account: "123456789", ifsc: "SBIN0001234" }), "holder");
    assert.equal(bankDetailsError({ holder: "Lakshmi", account: "12AB", ifsc: "SBIN0001234" }), "account");
    assert.equal(bankDetailsError({ holder: "Lakshmi", account: "123456789", ifsc: "SBIN1001234" }), "ifsc");
    assert.equal(bankDetailsError({ holder: "Lakshmi", account: "123456789", ifsc: "SBIN0001234" }), null);
  });

  it("free-text notes don't parse", () => {
    assert.equal(parseBankNote("HDFC ****1234"), null);
  });
});
