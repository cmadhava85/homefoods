import { createServiceLogger } from "@localmeals/observability";

let lastReconcileAt = 0;
const RECONCILE_INTERVAL_MS = 60_000;

export async function reconcilePartnerShipments(
  apiBase: string,
  opts: { fetchImpl?: typeof fetch; logger?: ReturnType<typeof createServiceLogger> } = {},
) {
  if (Date.now() - lastReconcileAt < RECONCILE_INTERVAL_MS) {
    return { skipped: true as const };
  }
  lastReconcileAt = Date.now();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Job-Caller": "worker",
  };
  if (process.env.INTERNAL_JOB_TOKEN?.trim()) {
    headers["X-Internal-Token"] = process.env.INTERNAL_JOB_TOKEN.trim();
  }
  const res = await (opts.fetchImpl ?? fetch)(
    `${apiBase}/internal/ops/logistics/reconcile`,
    {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(60_000),
    },
  );
  if (!res.ok) {
    throw new Error(`Partner shipment reconciliation failed (HTTP ${res.status})`);
  }
  const result: unknown = await res.json();
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
    throw new Error("Partner shipment reconciliation returned an invalid result");
  }
  opts.logger?.debug({ result }, "partner shipment reconciliation");
  return result;
}
