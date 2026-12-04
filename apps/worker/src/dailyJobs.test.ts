import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dailyJobDue, dayInt } from "./dailyJobs.js";

describe("daily job catch-up", () => {
  const today = dayInt("2026-12-03");
  it("runs from the scheduled hour until midnight, once a day", () => {
    assert.equal(dailyJobDue(20, 21, null, today), false, "before 21:00");
    assert.equal(dailyJobDue(21, 21, dayInt("2026-12-02"), today), true, "on time");
    assert.equal(dailyJobDue(23, 21, dayInt("2026-12-02"), today), true, "worker was down at 21:00");
    assert.equal(dailyJobDue(23, 21, today, today), false, "already ran today");
  });
});
