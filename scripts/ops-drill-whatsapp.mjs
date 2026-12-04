#!/usr/bin/env node
/**
 * WhatsApp ops drill: Graph credentials + HMAC crypto + live API webhook verify endpoint.
 * Optional outbound ping when WHATSAPP_SMOKE_TO is set (Meta test recipient).
 *
 *   node scripts/ops-drill-whatsapp.mjs
 *   API_URL=https://….run.app ALLOW_REMOTE_PROBE=1 node scripts/ops-drill-whatsapp.mjs
 *   WHATSAPP_SMOKE_TO=9198XXXXXXXX node scripts/ops-drill-whatsapp.mjs
 *
 * Human follow-up: phone OTP login + Menu / pay templates on a real handset.
 */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
try {
  const { config } = await import("dotenv");
  config({ path: resolve(root, ".env"), override: false });
} catch {
  /* optional */
}

const results = [];
function ok(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

console.log("WhatsApp ops drill\n");

// 1) Existing Graph + HMAC smoke (adapters build required)
const smoke = spawnSync(process.execPath, [resolve(root, "scripts/smoke-whatsapp.mjs")], {
  cwd: root,
  encoding: "utf8",
  env: process.env,
  stdio: ["ignore", "pipe", "pipe"],
});
console.log(smoke.stdout || "");
if (smoke.stderr) console.error(smoke.stderr);
ok("smoke-whatsapp.mjs", smoke.status === 0, `exit=${smoke.status}`);

// 2) Live API webhook challenge (verify token)
const api = (process.env.API_URL ?? process.env.SMOKE_API_URL ?? "").replace(/\/$/, "");
const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
if (api && verifyToken) {
  let host = "";
  try {
    host = new URL(api).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const local = host === "127.0.0.1" || host === "localhost";
  if (!local && process.env.ALLOW_REMOTE_PROBE !== "1") {
    ok("API webhook verify", true, "skipped (set ALLOW_REMOTE_PROBE=1 + API_URL)");
  } else {
    const challenge = `ops-drill-${Date.now()}`;
    const url = `${api}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=${encodeURIComponent(challenge)}`;
    try {
      const res = await fetch(url);
      const text = await res.text();
      ok(
        "GET /webhooks/whatsapp verify challenge",
        res.status === 200 && text === challenge,
        `status=${res.status} body=${text.slice(0, 40)}`,
      );
    } catch (e) {
      ok("GET /webhooks/whatsapp verify challenge", false, e instanceof Error ? e.message : String(e));
    }

    // Bad signature POST should fail closed
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const bad = await fetch(`${api}/webhooks/whatsapp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": "sha256=deadbeef",
      },
      body: raw,
    });
    ok(
      "POST /webhooks/whatsapp rejects bad HMAC",
      bad.status === 401 || bad.status === 403 || bad.status === 400,
      `status=${bad.status}`,
    );

    if (process.env.WHATSAPP_APP_SECRET) {
      const hex = createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(raw).digest("hex");
      const good = await fetch(`${api}/webhooks/whatsapp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": `sha256=${hex}`,
        },
        body: raw,
      });
      ok(
        "POST /webhooks/whatsapp accepts valid HMAC (empty entry)",
        good.status === 200,
        `status=${good.status}`,
      );
    }
  }
} else {
  ok("API webhook verify", true, "skipped (set API_URL + WHATSAPP_VERIFY_TOKEN)");
}

console.log(`
Human (real phone):
  1. Meta → add your number as test recipient (if still in test mode)
  2. Web login OTP via WhatsApp
  3. Menu / pay / cook ORDER_PAID template if registered
`);

const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
