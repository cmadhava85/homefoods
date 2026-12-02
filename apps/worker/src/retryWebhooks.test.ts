import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { retryWebhookInbox } from "./retryWebhooks.js";

describe("webhook inbox recovery trigger", () => {
  it("calls the authenticated recovery job even without any outgoing notifications", async () => {
    const previous = process.env.INTERNAL_JOB_TOKEN;
    process.env.INTERNAL_JOB_TOKEN = "test-worker-token";
    try {
      const result = await retryWebhookInbox("http://api.test", {
        fetchImpl: async (url, init) => {
          assert.equal(url, "http://api.test/internal/ops/webhooks/retry");
          assert.equal(init?.method, "POST");
          assert.equal(new Headers(init?.headers).get("X-Internal-Token"), "test-worker-token");
          assert.equal(new Headers(init?.headers).get("X-Job-Caller"), "worker");
          assert.ok(init?.signal);
          return Response.json({ ok: true, scanned: 1, processed: 1, failed: 0 });
        },
      });
      assert.deepEqual(result, { ok: true, scanned: 1, processed: 1, failed: 0 });
    } finally {
      if (previous == null) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previous;
    }
  });

  it("surfaces API outages and invalid responses instead of claiming recovery succeeded", async () => {
    await assert.rejects(retryWebhookInbox("http://api.test", {
      fetchImpl: async () => new Response("unavailable", { status: 503 }),
    }), /HTTP 503/);
    await assert.rejects(retryWebhookInbox("http://api.test", {
      fetchImpl: async () => Response.json({ ok: false }),
    }), /invalid result/);
  });
});
