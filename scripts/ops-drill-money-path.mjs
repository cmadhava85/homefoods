#!/usr/bin/env node
/**
 * Money-path ops drill.
 *
 * Modes:
 *   defensive (default) — safe on live: health/browse + mock-confirm blocked + forged webhook rejected
 *   full — local/mock only: OTP → order → mock-confirm → cook cooking→pack→dispatch→delivered
 *
 * Usage:
 *   node scripts/ops-drill-money-path.mjs
 *   API_URL=https://….run.app ALLOW_REMOTE_PROBE=1 node scripts/ops-drill-money-path.mjs
 *   MODE=full API_URL=http://127.0.0.1:4000 node scripts/ops-drill-money-path.mjs
 *
 * Human follow-up (not automated): real Razorpay UPI on live → webhook PAID → cook desk → Mark paid.
 */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";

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
const mode = (process.env.MODE ?? "defensive").toLowerCase();
const slug = process.env.KITCHEN_SLUG ?? "csk-homemade-delights";
const cookMobile = process.env.COOK_MOBILE ?? "+919876543210";

function assertSafeTarget() {
  let host = "";
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    throw new Error(`Bad API_URL: ${base}`);
  }
  const local = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (local) return;
  if (process.env.ALLOW_REMOTE_PROBE === "1") {
    console.log(`WARNING: remote target ${base} (ALLOW_REMOTE_PROBE=1)`);
    return;
  }
  console.error(`Refusing non-local API_URL=${base}. Set ALLOW_REMOTE_PROBE=1 for your staging/prod.`);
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
      ...(init.body ? { "Content-Type": "application/json" } : {}),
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

async function mockLogin(mobile, role) {
  const reqOtp = await req("/auth/otp/request", {
    method: "POST",
    body: JSON.stringify({ mobile, role }),
  });
  if (reqOtp.status !== 200) {
    return { error: `otp request ${reqOtp.status}`, detail: reqOtp.body };
  }
  const code = reqOtp.body?.mockCode ?? process.env.OTP_CODE;
  if (!code) {
    return { error: "no mockCode (MOCK_AUTH off?) — set OTP_CODE for real OTP verify" };
  }
  const verify = await req("/auth/otp/verify", {
    method: "POST",
    body: JSON.stringify({ mobile, role, code }),
  });
  if (verify.status !== 200 || !verify.body?.token) {
    return { error: `otp verify ${verify.status}`, detail: verify.body };
  }
  return { token: verify.body.token, headers: { authorization: `Bearer ${verify.body.token}` } };
}

assertSafeTarget();
console.log(`Money-path drill · mode=${mode} · ${base}\n`);

// --- defensive (always) ---
{
  const health = await req("/health");
  ok("GET /health", health.status === 200 && health.body?.ok === true, `status=${health.status}`);

  const ready = await req("/ready");
  if (ready.status === 404 && process.env.ALLOW_READY_MISSING === "1") {
    ok("GET /ready", true, "404 allowed (ALLOW_READY_MISSING=1 — redeploy for /ready)");
  } else {
    ok(
      "GET /ready",
      ready.status === 200 && ready.body?.ok === true,
      `status=${ready.status}`,
    );
  }

  const kitchens = await req("/kitchens");
  ok("GET /kitchens", kitchens.status === 200 && Array.isArray(kitchens.body), `status=${kitchens.status}`);

  const menu = await req(`/kitchens/${slug}/menu`);
  ok(
    `GET /kitchens/${slug}/menu`,
    menu.status === 200 && menu.body != null,
    `status=${menu.status} orderingOpen=${menu.body?.orderingOpen}`,
  );

  const mockConfirm = await req("/payments/mock-confirm", {
    method: "POST",
    body: JSON.stringify({ gatewayTxnId: "mock_should_be_blocked_or_missing" }),
  });
  ok(
    "POST /payments/mock-confirm blocked on live (or 4xx)",
    mockConfirm.status === 403 ||
      mockConfirm.status === 400 ||
      mockConfirm.status === 404 ||
      mockConfirm.status === 409,
    `status=${mockConfirm.status}`,
  );

  const forged = await req("/webhooks/payments", {
    method: "POST",
    headers: { "X-Razorpay-Signature": "deadbeef" },
    body: JSON.stringify({ event: "payment_link.paid", payload: {} }),
  });
  ok(
    "POST /webhooks/payments rejects forged signature",
    forged.status === 401 || forged.status === 400 || forged.status === 403,
    `status=${forged.status}`,
  );

  const adminPay = await req("/admin/settlements/run-eod", {
    method: "POST",
    body: "{}",
  });
  ok(
    "POST /admin/settlements/run-eod rejects anonymous",
    adminPay.status === 401 || adminPay.status === 403,
    `status=${adminPay.status}`,
  );
}

if (mode === "full") {
  console.log("\n--- full mock money path ---\n");
  const mobile = `+9199${String(Date.now()).slice(-8)}`.slice(0, 13);
  const cust = await mockLogin(mobile, "CUSTOMER");
  ok("customer mock OTP login", !!cust.headers, cust.error ?? "");
  if (cust.headers) {
    let addressId;
    const listed = await req("/me/addresses", { headers: cust.headers });
    const existing = listed.body?.addresses?.find((a) => a.label === "HOME");
    if (existing) {
      addressId = existing.id;
    } else {
      const created = await req("/me/addresses", {
        method: "POST",
        headers: cust.headers,
        body: JSON.stringify({
          label: "HOME",
          line1: "Ops drill flat",
          pinCode: "600119",
          isDefault: true,
        }),
      });
      ok("create HOME address", created.status === 200, `status=${created.status}`);
      addressId = created.body?.id;
    }

    const menu = await req(`/kitchens/${slug}/menu`);
    const menuItemId = menu.body?.menus?.[0]?.id;
    const serviceDate = menu.body?.serviceDate;
    ok("menu has plate", !!menuItemId && !!serviceDate, `item=${menuItemId} date=${serviceDate}`);

    if (menuItemId && addressId) {
      const order = await req("/orders", {
        method: "POST",
        headers: cust.headers,
        body: JSON.stringify({
          cookSlug: slug,
          menuItemId,
          quantity: 1,
          serviceDate,
          addressId,
          mealType: "LUNCH",
        }),
      });
      ok("POST /orders", order.status === 200 || order.status === 201, `status=${order.status}`);
      const publicId = order.body?.publicId ?? order.body?.order?.publicId;
      const gatewayTxnId = order.body?.gatewayTxnId ?? order.body?.payment?.gatewayTxnId;
      ok("order ids present", !!publicId && !!gatewayTxnId, `publicId=${publicId}`);

      if (gatewayTxnId) {
        const pay = await req("/payments/mock-confirm", {
          method: "POST",
          body: JSON.stringify({ gatewayTxnId }),
        });
        ok("mock-confirm paid", pay.status === 200, `status=${pay.status}`);
      }

      const cook = await mockLogin(cookMobile, "COOK");
      ok("cook mock OTP login", !!cook.headers, cook.error ?? "");
      if (cook.headers && publicId) {
        for (const step of ["cooking", "pack", "dispatch", "delivered"]) {
          const res = await req(`/orders/${publicId}/${step}`, {
            method: "POST",
            headers: cook.headers,
            body: "{}",
          });
          ok(`cook ${step}`, res.status === 200, `status=${res.status}`);
        }
      }
    }
  }
} else {
  console.log(`
Human (live money — not automated):
  1. Place CSK lunch on web → pay with Razorpay test/live UPI
  2. Confirm order → PAID via webhook (not mock-confirm)
  3. Cook desk: cooking → pack → dispatch → delivered
  4. Admin → Mark paid / Run EOD after dinner
`);
}

const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
