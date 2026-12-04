#!/usr/bin/env node
/**
 * Cut-off / expire-unpaid / EOD ops drill (API + optional gcloud Scheduler status).
 *
 * Safe defaults:
 *   - expire-unpaid always (idempotent)
 *   - LUNCH cut-off with force=false (no forced lock)
 *   - EOD only when RUN_EOD=1
 *
 * Usage:
 *   INTERNAL_JOB_TOKEN=… API_URL=https://….run.app ALLOW_REMOTE_PROBE=1 \
 *     node scripts/ops-drill-cutoff-eod.mjs
 *   RUN_EOD=1 INTERNAL_JOB_TOKEN=… node scripts/ops-drill-cutoff-eod.mjs
 */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
try {
  const { config } = await import("dotenv");
  config({ path: resolve(root, ".env"), override: false });
} catch {
  /* optional */
}

const base = (process.env.API_URL ?? process.env.SMOKE_API_URL ?? "http://127.0.0.1:4000").replace(
  /\/$/,
  "",
);
const token = process.env.INTERNAL_JOB_TOKEN?.trim();

function assertSafeTarget() {
  let host = "";
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    throw new Error(`Bad API_URL: ${base}`);
  }
  const local = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (local || process.env.ALLOW_REMOTE_PROBE === "1") return;
  console.error(`Refusing non-local API_URL=${base}. Set ALLOW_REMOTE_PROBE=1.`);
  process.exit(2);
}

const results = [];
function ok(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function req(path, init = {}) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Job-Caller": "owner",
      ...(token ? { "X-Internal-Token": token } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

assertSafeTarget();
console.log(`Cut-off / EOD drill · ${base}\n`);

{
  const anon = await fetch(`${base}/internal/ops/expire-unpaid`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: "{}",
  });
  ok(
    "expire-unpaid rejects anonymous",
    anon.status === 401 || anon.status === 403,
    `status=${anon.status}`,
  );
}

if (!token) {
  ok("INTERNAL_JOB_TOKEN set", false, "export from Secret Manager / .env");
} else {
  const expire = await req("/internal/ops/expire-unpaid", { method: "POST", body: "{}" });
  ok("POST /internal/ops/expire-unpaid", expire.status === 200, `status=${expire.status}`);

  const cutoff = await req("/internal/cutoffs/LUNCH", {
    method: "POST",
    body: JSON.stringify({ force: false }),
  });
  ok(
    "POST /internal/cutoffs/LUNCH (force=false)",
    cutoff.status === 200,
    `status=${cutoff.status} body=${JSON.stringify(cutoff.body)?.slice(0, 120)}`,
  );

  if (process.env.RUN_EOD === "1") {
    const eod = await req("/internal/settlements/eod", { method: "POST", body: "{}" });
    ok("POST /internal/settlements/eod", eod.status === 200, `status=${eod.status}`);
  } else {
    ok("EOD skipped (set RUN_EOD=1 to run)", true, "default safe");
  }

  if (process.env.RUN_RETENTION === "1") {
    const ret = await req("/internal/ops/retention", {
      method: "POST",
      body: JSON.stringify({ mode: "purge" }),
    });
    ok("POST /internal/ops/retention", ret.status === 200, `status=${ret.status}`);
  }
}

// Scheduler job health via gcloud (best-effort)
if (process.env.SKIP_GCLOUD !== "1") {
  const region = process.env.GCP_REGION ?? "asia-south1";
  const jobs = ["localmeals-lunch-cutoff", "localmeals-eod", "localmeals-expire-unpaid", "localmeals-worker-drain"];
  for (const job of jobs) {
    const out = spawnSync(
      "gcloud",
      ["scheduler", "jobs", "describe", job, `--location=${region}`, "--format=value(state)"],
      { encoding: "utf8" },
    );
    if (out.error || out.status !== 0) {
      ok(`Scheduler ${job}`, true, "gcloud unavailable / skip");
      break;
    }
    const state = (out.stdout || "").trim();
    ok(`Scheduler ${job}`, state === "ENABLED", `state=${state || "unknown"}`);
  }
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
