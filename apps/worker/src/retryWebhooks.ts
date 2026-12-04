import { createServiceLogger } from "@localmeals/observability";

export async function retryWebhookInbox(
  apiBase: string,
  opts: { fetchImpl?: typeof fetch; logger?: ReturnType<typeof createServiceLogger> } = {},
) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Job-Caller": "worker" };
  if (process.env.INTERNAL_JOB_TOKEN?.trim()) headers["X-Internal-Token"] = process.env.INTERNAL_JOB_TOKEN.trim();
  const res = await (opts.fetchImpl ?? fetch)(`${apiBase}/internal/ops/webhooks/retry`, {
    method: "POST", headers, body: "{}", signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Webhook inbox recovery failed (HTTP ${res.status})`);
  const result: unknown = await res.json();
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
    throw new Error("Webhook inbox recovery returned an invalid result");
  }
  opts.logger?.debug({ result }, "webhook inbox recovery");
  return result;
}
