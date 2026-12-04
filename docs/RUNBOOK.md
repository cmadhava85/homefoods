# LocalMeals runbook

**Audience:** on-call / ops / whoever ships and keeps lunch running  
**Companion:** [HANDBOOK.md](./HANDBOOK.md) · [INCIDENTS.md](./INCIDENTS.md) · [PENDING.md](./PENDING.md) · [MVP1_LAUNCH.md](./MVP1_LAUNCH.md)

Use this under pressure. Prefer **feature flags** and **Admin tools** before redeploying.

## Solo launch go-live (short)

1. Commit + push → wait for CI.
2. Deploy Cloud Run (api / web / worker) with solo slug env set.
3. Smoke: CSK kitchen → address → pay → cook desk → deliver.
4. WhatsApp: your Meta test number → inbound menu / status ping.
5. Admin → Features: leave **Self delivery fee** and **Delivery distance limits** OFF until ready; use Features to kill ordering if needed.

---

## 1. Service map

| Service | Role | Health / entry |
|---------|------|----------------|
| **Web** | Next.js UI | Public URL; proxies `/lm-api` → API |
| **API** | Sync HTTP + webhooks | `GET /health` → `{ ok: true }` |
| **Worker** | Webhook recovery + outbox drain (WA, etc.) | Polling with CPU available, or push mode with a one-minute Scheduler fallback |
| **Postgres** | Source of truth | Cloud SQL |
| **Scheduler** | Cut-off + EOD (+ optional retention) | Calls API with `X-Internal-Token` |
| **GCS** | Menu/concern photos | When `GCS_UPLOADS_BUCKET` set |

Staging URLs (current): see [MVP1_LAUNCH.md](./MVP1_LAUNCH.md).

---

## 2. Daily ops ritual (lunch pin)

1. **Before cut-off** — Admin → **Cooks**: LIVE kitchens have FSSAI + UPI; menus for today look right. Unpaid rows for **past service dates** auto-cancel (`expireUnpaidOrdersPastServiceDate` on My orders load + meal cut-off job).  
2. **Cut-off window** — Confirm Scheduler fired `POST /internal/cutoffs/LUNCH` (or cook WA Status still works for in-flight).  
3. **During service** — Cook desk / WA: cooking → packed → dispatch/deliver. **Cancel requests** (after cut-off): Accept = full refund, Decline = keep cooking. Tickets for disputes.  
4. **After delivery** — Admin → **Payouts**: after EOD, **Mark paid** + UTR if Route transfer not completing.  
5. **Analytics** — Admin → **Analytics**: week/month GMV if Route/RBI asks.  
6. **Incidents** — Admin → **Features**: turn off ordering / late / WA outbound / EOD as needed.

---

## 3. Scheduled jobs

| Job | When (IST) | Endpoint | Headers |
|-----|------------|----------|---------|
| Lunch cut-off | ~08:00 (align to pin) | `POST /internal/cutoffs/LUNCH` | `X-Internal-Token` + `X-Job-Caller: scheduler` |
| EOD settlement | 21:00 | `POST /internal/settlements/eod` | same |
| Retention (optional) | daily / worker 03:00 | `POST /internal/ops/retention` | worker sends `X-Job-Caller: worker` |

`X-Job-Caller` allowlist: `scheduler` | `worker` | `owner` (missing/unknown → `owner`). Audited as `RUN_EOD` / `RUN_CUTOFF` / `RUN_RETENTION` in `admin_action_log`.

**Manual EOD (Admin):** Ops console → Payouts → **Run EOD**, or `POST /admin/settlements/run-eod` as admin session (audited `RUN_EOD`).

**Pricing (Admin):** Ops console → Features → **Pricing** sets the customer platform fee (₹, max ₹50) and the default cook commission (% of food, max 10%); Cooks → *Commission override* sets a per-cook rate (blank = default). Both apply to **new orders only** — each order stores `platform_fee_paise` + `commission_bps`. EOD pays `net = food − commission − recovery`; the commission shows on each payout card (`fees_paise`), in the turnover report, and on the cook desk. Changes are audited as `PRICING_UPDATED` / `COOK_COMMISSION_SET`.

**Manual cut-off / EOD (curl):**

```bash
curl -sS -X POST "$API_URL/internal/cutoffs/LUNCH" \
  -H "X-Internal-Token: $INTERNAL_JOB_TOKEN" \
  -H "X-Job-Caller: scheduler"
curl -sS -X POST "$API_URL/internal/settlements/eod" \
  -H "X-Internal-Token: $INTERNAL_JOB_TOKEN" \
  -H "X-Job-Caller: scheduler"
```

If EOD flag is off: Ops console → Features → `eod_settlement_enabled`.

### Scheduler OIDC (preferred; dual-auth during migration)

Terraform (`scheduler_oidc_enabled=true`) attaches **Google OIDC** (run SA, audience = API URL) to cut-off / EOD / expire-unpaid jobs. The API verifies Bearer tokens when `INTERNAL_OIDC_AUDIENCE` (+ optional `INTERNAL_OIDC_SA_EMAIL`) is set on Cloud Run.

1. Keep `scheduler_send_internal_token=true` until OIDC is confirmed in logs (dual auth).
2. Deploy sets `INTERNAL_OIDC_AUDIENCE` from the public API URL — never enable `INTERNAL_OIDC_STUB` in prod (accepts any Bearer).
3. After a green lunch window on OIDC: set `scheduler_send_internal_token=false`, `terraform apply`, then rotate `INTERNAL_JOB_TOKEN` (worker still uses the token header).
4. Always send `X-Job-Caller: scheduler` so audits stay attributable.

**Terraform import** (jobs already created outside TF; names stay `localmeals-lunch-cutoff` / `localmeals-eod`):

```bash
cd infra/terraform
PROJECT_ID=home-food-513806 REGION=asia-south1
terraform import 'google_cloud_scheduler_job.lunch_cutoff[0]' \
  "projects/${PROJECT_ID}/locations/${REGION}/jobs/localmeals-lunch-cutoff"
terraform import 'google_cloud_scheduler_job.eod_settlement[0]' \
  "projects/${PROJECT_ID}/locations/${REGION}/jobs/localmeals-eod"
# Also: breakfast-cutoff, dinner-cutoff, expire-unpaid — see infra/terraform/README.md
```

With `create_cloud_run=false`, set `api_url` (or `web_public_api_url`) so Scheduler still manages these jobs.

---

## 4. Deploy & rollback

### Pre-deploy

- [ ] New migrations are **backward compatible** with the revision still serving (expand → deploy → contract: add nullable columns/tables first, drop or rename only in a later release)  
- [ ] Secrets present in Secret Manager; Cloud Run mounts them  
- [ ] `GCS_UPLOADS_BUCKET` on API if multi-instance  
- [ ] CI green (`.github/workflows/ci.yml`)  

Checklist: [DEPLOY.md](./DEPLOY.md) · infra: [INFRASTRUCTURE.md](./INFRASTRUCTURE.md).

### Deploy (GitHub **Deploy Cloud Run**, `ENABLE_GCP_DEPLOY=true`)

The pipeline does, in order (a failed step stops the deploy; earlier revisions keep serving):

1. Build/push `api`, `worker`, `web` images tagged with the commit SHA.  
2. **Migrate:** Cloud Run Job `localmeals-migrate` (API image, `node /app/packages/db/dist/migrate.js`, `--wait`). Failure → deploy stops before any service changes.  
3. **API:** deployed with `--no-traffic --tag=candidate`; `scripts/smoke-staging.mjs` runs against the candidate URL; only on success is traffic moved (`--to-latest`) and the tag removed.  
4. **Worker:** deployed after the API is promoted (it calls the API's internal routes).  
5. **Web:** same candidate → smoke (`/`, `/legal/terms`, 404 page) → promote flow.

Manual migration (if ever needed): `gcloud run jobs execute localmeals-migrate --region=$REGION --wait`.

### Ops roles

`ADMIN_SCOPES` (API env) limits what each admin mobile in `ADMIN_MOBILES` can do, e.g. `ADMIN_SCOPES="+919811111111=SUPPORT;+919822222222=FINANCE,SUPPORT"`. Mobiles not listed keep **OWNER** (everything).

| Role | Can |
|------|-----|
| SUPPORT | Orders, tickets, kitchens (approve / suspend / correct), refunds, outbox retry, waitlist, catering bookings |
| FINANCE | Settlements & payouts, cook payout details & commission, turnover, catering money actions, payment reconcile, refunds |
| PLATFORM | Feature switches, pricing, session policy, ads |

Enforced centrally in `apps/api/src/http/adminScopes.ts`; the ops page hides tabs the role can't use (`GET /admin/me`).

**SMS backup:** not configured (decision 3 Dec 2026) — transactional messages go over WhatsApp only.

### Area directory (kitchen search by area name / location)

Customers can search by area name (e.g. “Nanmangalam”), PIN, or current location. Area names come from the `localities` table:

- **India Post directory** (all PINs, post-office names + coordinates). Load once per environment and refresh occasionally; re-runs are safe (upsert):
  - Local: `DATA_GOV_IN_API_KEY=… npm run import:localities -w @localmeals/db` (free key from data.gov.in → My Account), or `npm run import:localities -w @localmeals/db -- --csv <All-India-Pincode-Directory.csv>`. Default `--state "TAMIL NADU"`; `--state ALL` for India.
  - Cloud: `gcloud run jobs execute localmeals-migrate --region=$REGION --wait --args=/app/packages/db/dist/import-localities.js --update-env-vars=DATA_GOV_IN_API_KEY=…`
- **Cook-added areas** — neighbourhoods without a post office (Nanmangalam is served by Kovilambakkam 600129). Cooks enter an area name + kitchen GPS at enrollment or in the cook desk (“Kitchen location”); the name becomes searchable when the kitchen goes LIVE (`source = 'COOK'`). Remove a bad name with `DELETE FROM localities WHERE source = 'COOK' AND name_key = '…'`.

- **Served areas** — cooks can list other areas they serve, comma-separated (“Medavakkam, Nanmangalam 600129, 600100”; max 15, each within 15 km of the kitchen). Names without a PIN must already be in the directory; new names need a PIN and become searchable when LIVE. Stored in `cook_profiles.service_areas`.

`GET /kitchens?lat&lng` returns kitchens within 5 km of the point, plus kitchens that list the searched PIN as served; kitchens without GPS still match by PIN. Kitchen coordinates are only published at ~1 km precision and distances in 0.5 km steps.

### Sticky Cloud Run env

Deploy uses `--update-env-vars` (merge) so ops-set keys are not wiped. Each API deploy also `--remove-env-vars` for known one-offs:

| Key | Why remove |
|-----|------------|
| `INTERNAL_OIDC_STUB` | Accepts any Bearer as Scheduler — never leave on in prod |
| `ALLOW_SCHEMA_BEHIND` | Disables schema boot gate — lunch-outage class |

To clear something else after a firefight:

```bash
gcloud run services update localmeals-api --region=$REGION \
  --remove-env-vars=INTERNAL_OIDC_STUB,ALLOW_SCHEMA_BEHIND
```

Prefer fixing via the next Deploy Cloud Run run rather than leaving temporary keys.

### Rollback

1. **Soft:** flip `ordering_enabled` off (stop new pain).  
2. **Traffic rollback (seconds):**  
   ```bash
   gcloud run revisions list --service=localmeals-api --region=$REGION --limit=5
   gcloud run services update-traffic localmeals-api --region=$REGION --to-revisions=<PREVIOUS_REVISION>=100
   ```  
   Same for `localmeals-web`. Worker has no traffic split: `gcloud run deploy localmeals-worker --image=<REGISTRY>/worker:<PREVIOUS_SHA>`.  
3. Do **not** reverse migrations casually — prefer forward fix (old revisions keep working because migrations are expand-only).  
4. If payments broken: keep `MOCK_PAYMENTS=false` but pause ordering; do not leave prod on mocks.  
5. Data loss / bad migration: see **§13 Database restore (PITR)**.

### Graceful shutdown

API and worker handle `SIGTERM` (Cloud Run scale-down / new revision): the API stops accepting connections and finishes in-flight requests; the worker stops polling, lets the current outbox batch finish (unfinished rows are re-claimed after `OUTBOX_LEASE_SEC`), then both close the DB pool and flush traces — bounded to 8 s. An `uncaughtException` now **exits 1** after the same cleanup so Cloud Run replaces the instance (previously it was logged and the process kept running in an unknown state).

---

## 5. Order support lookup (first tool)

**Status / support page (app down):** static [`infra/status/index.html`](../infra/status/index.html) — GCS website via Terraform stub [`infra/terraform/status_bucket.tf`](../infra/terraform/status_bucket.tf) (`enable_status_page = true`). Upload with `gsutil cp infra/status/index.html gs://$PROJECT_ID-localmeals-status/index.html`; URL from `terraform output -raw status_page_url`. Toggle the incident banner in that HTML during an outage. In-app contact: `/legal/contact` (needs `NEXT_PUBLIC_LEGAL_*` / `NEXT_PUBLIC_SUPPORT_*` build args).

Admin → **Orders** → paste any of:

| Key | Example |
|-----|---------|
| publicId | `LM-…` |
| checkoutId | week cart id |
| traceId | `trc_…` |
| gatewayTxnId | Razorpay payment / link id |

Bundle shows status, address, payments, **outbox** (WA notify pending/failed), activity, and a Cloud Logging filter.

| Symptom | Where to look |
|---------|----------------|
| Paid but cook quiet | Outbox `OrderPaid` failed / `OUTBOX_NOTIFY_FAILED` + Meta allowlist |
| Refund unclear | Activity `ORDER_REFUNDED` + payments REFUND row |
| UPI paid, still CONFIRMING | Activity `PAYMENT_CONFIRMING_STUCK` + Razorpay webhook §B |
| Child Pays waiting | `CHILD_PAYS_REQUESTED` + payer mobile on card |

Full log join: [OBSERVABILITY.md](./OBSERVABILITY.md).

---

## 6. Incident playbooks

### A. “Nobody can order”

| Check | Action |
|-------|--------|
| Admin Features → `ordering_enabled` | Turn on if accidentally off |
| API `/health` | If down → Cloud Run logs / revision / Cloud SQL |
| Cooks all paused / not LIVE | Admin → Cooks approve + UPI |
| Cut-off already passed | Late path needs `late_orders_enabled` + cook approve |

### B. Payments stuck / not PAID

| Check | Action |
|-------|--------|
| `MOCK_PAYMENTS` on prod | Must be `false`; mock-confirm returns 403 |
| Razorpay webhook URL + secret | Dashboard → `…/webhooks/payments`; secret matches SM |
| Events subscribed | `payment_link.paid`, `qr_code.credited`, `payment.captured`, failures, refunds |
| Order amount mismatch | 409 paths — check gateway amount vs order |
| API logs around webhook | HMAC failures → wrong `RAZORPAY_WEBHOOK_SECRET` |
| Still CONFIRMING after ~15m | Worker calls `POST /payments/confirm-return` (plink + QR); Activity `PAYMENT_CONFIRMING_STUCK` if still unpaid |
| Paid on Razorpay, still AWAITING | Worker also silently reconciles stale AWAITING with a txn id; Admin → order lookup → **Pull payment from Razorpay** |

Customer workaround: do not manually mark paid in DB; worker reconcile / Admin pull / webhook fix first; else Razorpay dashboard + support.

### C. WhatsApp silent / inbound broken

| Check | Action |
|-------|--------|
| `MOCK_WHATSAPP` | Prod `false`; local can stay `true` + `/wa` |
| Meta webhook verify | GET verify uses `WHATSAPP_VERIFY_TOKEN` |
| App secret / signature | Inbound POST HMAC with `WHATSAPP_APP_SECRET` |
| Access token expired | Rotate System User token → SM → sync Run |
| `whatsapp_outbound_enabled` | Flag off → no worker sends |
| Worker scheduling | Poll mode needs CPU available; push mode needs the one-minute `/drain` Scheduler fallback even when Pub/Sub wakes are enabled |

Smoke: `node scripts/smoke-whatsapp.mjs`.

### D. Cut-off or EOD missed

1. Check Cloud Scheduler job history (Asia/Kolkata).  
2. Confirm `INTERNAL_JOB_TOKEN` matches Run env.  
3. Run curl from §3 manually.  
4. EOD: Admin **Run EOD** then **Mark paid** for cooks.  
5. Alert on next miss (5xx / Scheduler failure).  
6. Worker-scheduled EOD (21:00) and retention (03:00) now catch up: if the worker was down at that minute, it runs the job on its next poll the same IST day. Last run day is in `platform_settings` keys `job_last_day:eod` / `job_last_day:retention` (YYYYMMDD); a failed job releases the day so it retries.

### E. Cook cannot go LIVE / accept paid orders

Domain gates: `onboardingStatus=LIVE`, `isActive`, FSSAI non-blank, payout UPI **or** bank note **or** Route `acc_…`.  
New bank details must be structured (`Name · A/c 123456789 · IFSC ABCD0123456`; the forms build this). Older free-text notes keep working until changed.  
Whitespace-only UPI counts as missing. Admin → Cooks → payout details.

### F. Photos missing / 404 on `/uploads/…`

Multi-instance without GCS loses local disk files. Set `GCS_UPLOADS_BUCKET` (Terraform uploads bucket) and redeploy API.

### G. Settlements / Route blocked (RBI)

1. Run EOD anyway (creates settlement rows).  
2. Admin → Payouts → **Mark paid** + store UTR.  
3. Export turnover CSV (Analytics) for compliance asks.  
4. Route webhooks (`transfer.*`, `payout.*`) update status when unblocked.  
5. If EOD reports `transfer_reconciliation_required` or a settlement is `PENDING_TRANSFER`, do **not** rerun the payout or Mark paid yet. Check Razorpay transfers for the settlement's `attemptRef`; the transfer webhook notes reconcile it automatically. Escalate unresolved/mismatched amounts before paying manually.
6. Full payout options (Mark paid vs Route vs planned RazorpayX → cook UPI): [PAYOUTS.md](./PAYOUTS.md).

### H. Abuse / bad kitchen / refund

- Admin tickets + refunds/holds (`/internal/ops/refunds`, holds, pause cook).  
- Pause cook: `POST /internal/ops/cooks/:id/pause` with internal token or Admin tools.  
- Feature-flag reviews/WA if spam wave.  
- **Take a dish off sale** (wrong photo, unsafe, mislabelled): Admin → Cooks → kitchen → **Plates** → reason → **Take off sale**. Orders already placed are untouched; the cook gets a WhatsApp. **Put back** restores it.  
- **Fix an order's delivery text / note** (typo, missing flat number): Admin → Orders search or attention queue → **Fix delivery details** + reason. Same area only; fees don't change; the cook is alerted. A different area needs cancel + reorder.  
- **Cook lost / changed phone:** Admin → Cooks → **Correct details** → WhatsApp mobile + reason. The old number is signed out of the desk; both numbers get a WhatsApp. Kitchen name is corrected the same way.  
- **Partner rider failed (LOGISTICS_EXCEPTION):** the cook taps **Rider failed — I'll deliver** on the desk (or `POST /orders/:publicId/cook-delivers` as admin). The partner booking is cancelled and the order continues as self-delivery. The customer's delivery fee is unchanged and, because the order is now self-delivery, EOD pays it to the cook. Check the partner dashboard for any cancellation charge. If the cook can't deliver either, refund from Admin.  
- **Missing area name in search** (e.g. a neighbourhood India Post doesn't list): Admin → Cooks → **Add an area name** with its PIN.
- **Already settled then refunded:** food amount → `cook_ledger` `CLAWBACK_PENDING` → next EOD nets `settlements.clawback_paise` (Admin Payouts shows recovery; cook desk shows pending). Customer refund is still platform Razorpay.

### I. High 5xx / rate-limit / DB

- Cloud Logging on API: Postgres / drizzle / ECONNREFUSED → 500.  
- Route rate limits (OTP, login, orders) use Postgres (`rate_limit_buckets`), fail-closed in prod; the global per-IP limit is in memory per instance.  
- Scale Cloud Run / fix SQL connectivity (Cloud SQL connector: service account needs `roles/cloudsql.client`; no VPC connector is used).  
- Worker `CONNECT_TIMEOUT` /cloudsql: keep `DB_POOL_MAX` small (default 2 on worker); recycle via `idle_timeout`.  
- WA `#131030` (not in allowlist): outbox marks processed (non-retryable) — add test numbers in Meta or keep `MOCK_WHATSAPP=true` for non-pilot.  
- Razorpay financial references not yet in the database: receipt stays retryable (503 on immediate failure); investigate orphan payments if the receipt reaches dead letter. Never mark an unmatched capture as paid manually.

---

## 7. Webhooks (must stay green)

| Provider | URL | Auth |
|----------|-----|------|
| Razorpay | `https://$API/webhooks/payments` | HMAC `RAZORPAY_WEBHOOK_SECRET` |
| Meta WhatsApp | `https://$API/webhooks/whatsapp` | Verify token + app secret signature |

After URL or secret change: update dashboard **and** Secret Manager **and** Cloud Run revision.

### Durable processing and recovery

Deploy migration `0041_webhook_recovery.sql` **before** the API, then deploy the worker.
The worker's `API_INTERNAL_URL` and `INTERNAL_JOB_TOKEN` must reach/authenticate the new API.
In push mode keep the existing **one-minute `/drain` Scheduler fallback**: a Pub/Sub wake can
be lost if the API crashes immediately after storing an inbound receipt. Poll mode must
continue running with CPU available.

1. Verify the provider HMAC over the exact request bytes.
2. Commit the verified payload to `webhook_inbox` before processing or successful acknowledgment.
3. In one database transaction, apply business changes, enqueue notifications and mark the
   receipt `PROCESSED`. A mid-handler failure rolls all three back.
4. The worker recovers due receipts before draining notifications, independently of provider
   redelivery. A process crash releases its claim after five minutes. Failures back off; after
   ten failed attempts the receipt becomes `DEAD_LETTER` and queues a `PaymentOpsAlert`.

**Customer paid, then processing failed:** if receipt storage failed, the webhook returns
non-2xx so Razorpay retries. If storage succeeded but the process died (even after a 200
response), worker recovery replays the receipt. If processing committed but the HTTP response
was lost, duplicate delivery returns the saved result without reapplying local money effects.
Do not charge the customer again or manually mark orders paid to work around this.

Inspect metadata, not raw payloads containing customer data:

```sql
SELECT id, provider, status, attempts, next_attempt_at, locked_until, last_error
FROM webhook_inbox
WHERE status <> 'PROCESSED'
ORDER BY id;
```

After correcting the root cause, replay a selected incomplete/dead-letter receipt:

```bash
curl --fail-with-body -sS -X POST "$API_URL/internal/ops/webhooks/retry" \
  -H "Content-Type: application/json" \
  -H "X-Internal-Token: $INTERNAL_JOB_TOKEN" \
  -H "X-Job-Caller: owner" \
  -d '{"webhookId":123}'
```

An ADMIN session may call the same endpoint. Explicit replay is audited as `WEBHOOK_RETRY`;
it resets the retry budget, but refuses active claims and already completed receipts (409).
Body `{}` processes up to ten due receipts without resetting their retry budgets. Response
`{ ok, scanned, processed, failed }` reports individual processing failures; `ok` alone
does not mean all receipts succeeded. Alert on dead letters, growing/old pending receipts,
and recovery job failures.

WhatsApp processes every message/status in a Meta batch. Inbound dedupe claims are leased,
not permanent crash markers. Real bot replies enter `WhatsAppReply` outbox rows in the same
transaction as inbound actions; a Meta outage retries the reply, not the action. Outbound
attempts are durably keyed per outbox message: confirmed sends and ambiguous outcomes are
never blindly sent again.
`whatsapp.send_accepted` logs the provider message ID and outbox ID: acceptance is **not**
delivery. Status callbacks are retained in `whatsapp_delivery_events`; a new `failed` status
logs `whatsapp.send_failed` and queues an ops alert (no WhatsApp-to-WhatsApp alert loop).
An ambiguous send (`whatsapp.send_outcome_unknown`) is quarantined and alerted to prevent
duplicates; verify delivery/provider logs before manually creating a replacement message.
Check recipient consent, templates and the 24-hour window before resending.

The guarantee is atomic local state plus at-least-once recovery for webhooks and
**at-most-once attempts** for ambiguous WhatsApp sends; exactly-once external delivery is
not available. An unknown send may have been delivered or may need a manually verified
replacement. Gateway refund idempotency keys remain required.

---

## 8. Feature-flag kill switches

| Symptom | Flag to disable |
|---------|-----------------|
| Cascade order failures | `ordering_enabled` |
| Late-order spam / cook overload | `late_orders_enabled` |
| Family pay bugs | `child_pays_enabled` |
| Discount misprice | `week_discount_enabled` |
| Review abuse | `reviews_enabled` |
| WA send storm / Meta down | `whatsapp_outbound_enabled` |
| Bad EOD transfers | `eod_settlement_enabled` (then Mark paid manually) |
| Pickup confusion | `pickup_enabled` (default off) |
| A Dec 2026 upgrade misbehaves | Its own toggle — list, release order and test steps in [RELEASE_TOGGLES.md](./RELEASE_TOGGLES.md) |

---

## 9. First LIVE cook checklist

- [ ] FSSAI number set  
- [ ] Payout UPI or bank note (Route optional)  
- [ ] `onboardingStatus=LIVE`, `isActive=true`  
- [ ] Menu + cut-off for lunch  
- [ ] Test order → pay → Status → deliver → EOD / Mark paid  
- [ ] Pickup only if pin ready + flag on  

---

## 10. Observability & smoke

| Check | Command / place |
|-------|-----------------|
| API up | `curl $API_URL/health` |
| Staging smoke | `SMOKE_API_URL=$API_URL node scripts/smoke-staging.mjs` |
| WA smoke | `node scripts/smoke-whatsapp.mjs` |
| Trace one order | Cloud Logging: `jsonPayload.traceId="trc_…"` (preferred) or `publicId` — [OBSERVABILITY.md](./OBSERVABILITY.md) |
| OTel (optional) | `OTEL_ENABLED=true` + OTLP endpoint on API + worker |
| Alerts | 5xx, p95 latency, uptime, Scheduler, webhook.signature_failed, outbox.failed / oldest-pending, whatsapp.send_failed, payment.confirming_stuck, settlement.batch_failed, cutoff/settlement absence — see [OBSERVABILITY.md](./OBSERVABILITY.md#alerts-terraform) |

---

## 11. Security ops

- Never set `MOCK_*=true` or default `AUTH_SECRET` in production (boot will refuse).  
- `AUTH_ENFORCE` must not be `false` in prod.  
- Rotate `INTERNAL_JOB_TOKEN`, WA token, Razorpay webhook secret via SM.  
- PCI: no card fields on LocalMeals — [SECURITY.md](./SECURITY.md).  
- DAST notes: [DAST.md](./DAST.md).  
- Payment **defensive** checks (not a hack kit): with API up, `python3 scripts/payment_security_probe.py`  
  For HMAC-hard assert set `MOCK_PAYMENTS=false`. In-process: `apps/api/src/security.test.ts`.  
  Broader scan: `npm run security:zap` (local/CI only — never aim at prod).

### Secret rotation

Treat every Secret Manager value as compromised after the public `tfplan-solo-cost` leak (see [OPS_READINESS.md](./OPS_READINESS.md) P0-1). Use `scripts/rotate-secrets.sh` (project `home-food-513806`, region `asia-south1`). The script never prints secret values.

Order:

1. **Rotate** — run the script (all secrets, or one at a time).  
   - `DATABASE_URL`: `gcloud sql users set-password` on `localmeals-pg` / `localmeals`, then a new SM version with the rebuilt Unix-socket URL.  
   - `INTERNAL_JOB_TOKEN`: new SM version **and** update `X-Internal-Token` on Scheduler jobs (`localmeals-lunch-cutoff`, `breakfast-cutoff`, `dinner-cutoff`, `eod`, `expire-unpaid`).  
   - Generated: `AUTH_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `LOGISTICS_WEBHOOK_SECRET` (give the logistics value to Shadowfax as `X-Logistics-Secret`).  
   - Vendor-issued (stdin/TTY): `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, plus Shadowfax email values `SHADOWFAX_CLIENT_CODE` / `SHADOWFAX_API_TOKEN` (or `SHADOWFAX_CLIENT_ID` + `SHADOWFAX_CLIENT_SECRET`).
2. **Vendor dashboards** — Razorpay (API key + webhook secret) and Meta (access token, app secret, webhook verify token) must match SM before traffic resumes. Shadowfax: webhook custom header = `LOGISTICS_WEBHOOK_SECRET`; outbound API token comes from their email into `SHADOWFAX_*`.
3. **Redeploy** api + worker so Cloud Run mounts Secret Manager `:latest`.
4. **Verify** — `/health` (and `/ready` when live), one Razorpay webhook delivery, WhatsApp verify challenge, Scheduler dry-run (`gcloud scheduler jobs run …`).
5. **Disable old versions** — after soak, disable prior SM versions (`gcloud secrets versions disable …`). Do not destroy until you are sure no revision still pins an old number.

```bash
./scripts/rotate-secrets.sh                  # all (prompts for vendor secrets)
./scripts/rotate-secrets.sh AUTH_SECRET      # one generated secret
printf '%s' "$NEW" | ./scripts/rotate-secrets.sh RAZORPAY_WEBHOOK_SECRET --stdin
```

Leave the OPS_READINESS **P0-1** checklist box unchecked until a human has actually rotated and verified.

### History purge (tfplan artifact)

`infra/terraform/tfplan-solo-cost` was removed from `HEAD` but remains in git history (embeds Terraform state / secrets). **Documented only — do not force-push from an agent or casual laptop session.** Owner runs this deliberately after rotation:

1. Install [git-filter-repo](https://github.com/newren/git-filter-repo) if needed.
2. From a fresh clone (backup first):
   ```bash
   git filter-repo --path infra/terraform/tfplan-solo-cost --invert-paths
   ```
3. Force-push rewritten history to GitHub (`main` / all affected branches and tags). Coordinate downtime — this rewrites SHAs.
4. Ask every collaborator to **re-clone** (or hard-reset to the new history). Old clones still hold the blob.
5. Request a **GitHub Support** cache / view purge for the sensitive paths (cached blame/views can linger after rewrite).
6. Confirm: `git log --all -- infra/terraform/tfplan-solo-cost` is empty on a new clone; secret scanning / push protection remain on.

CI already fails if any tracked `tfplan*` / `*.tfplan` file reappears (`scripts/security-check.mjs` + Security workflow path check).

---

## 12. Escalation order

**People, severities, vendor contacts, WA templates, postmortems:** [INCIDENTS.md](./INCIDENTS.md).  
**Branch protection for `main`:** [INCIDENTS.md — Branch protection](./INCIDENTS.md#branch-protection-main--manual).

### Declare an incident (first steps)

1. Severity (SEV1 if ordering/payments down in a service window) — [matrix](./INCIDENTS.md#severity-matrix).
2. Open a GitHub issue with the [Incident template](../.github/ISSUE_TEMPLATE/incident.yml); label `incident` + `sev1`/`sev2`/`sev3`.
3. Ack who owns it; page backup if primary misses the ack target ([roster](./INCIDENTS.md#on-call-roster)).
4. Stabilize with the technical order below, then vendor escalation / WA templates in INCIDENTS.md.
5. After SEV1 (or recurring SEV2): postmortem in the [incident log](./INCIDENTS.md#incident-log) within 3 business days.

### Technical escalation

1. Feature flag / Admin Mark paid / pause cook  
2. Manual Scheduler curl  
3. Cloud Run previous revision  
4. Razorpay / Meta dashboard status  
5. Code fix + forward migration  

Open product/eng backlog: [PENDING.md](./PENDING.md).

---

## 13. Database restore (PITR)

Cloud SQL keeps 14 daily backups and 7 days of transaction logs (`infra/terraform/sql.tf`). **Always restore into a new instance** — never overwrite production in place — then switch over.

1. Pause ordering: Admin → Features → `ordering_enabled` off.
2. Pick the timestamp just **before** the bad event (UTC, from logs/audit):
   ```bash
   gcloud sql instances clone localmeals-pg localmeals-pg-restore \
     --point-in-time='2026-11-23T05:59:00Z'
   # or from a daily backup:
   gcloud sql backups list --instance=localmeals-pg
   gcloud sql backups restore <BACKUP_ID> --restore-instance=localmeals-pg-restore --backup-instance=localmeals-pg
   ```
3. Verify via `cloud-sql-proxy` on the restore instance: row counts in `orders`, `payments`, `refunds`, latest `created_at`.
4. Switch over: update the `DATABASE_URL` secret's host to `/cloudsql/<project>:asia-south1:localmeals-pg-restore`, add that instance to API/worker/migrate (`--add-cloudsql-instances`), redeploy, smoke, re-enable ordering.
5. Reconcile payments captured **after** the restore point from the Razorpay dashboard (webhook redelivery or Admin → Mark paid) — they are not in the restored DB.
6. Import the new instance into Terraform (`terraform import`) or rename back during a maintenance window.

**Drill (automated):** `npm run ops:restore` (`./scripts/restore-drill.sh`) clones via PITR, waits for `RUNNABLE`, optional `psql` row counts through `cloud-sql-proxy`, prints elapsed time. Pass `--confirm` to delete the clone when finished. Target RTO &lt; 1 h, RPO &lt; 5 min with PITR. Off-project weekly export destination: Terraform `backup_export_bucket` (stub until the bucket exists). Related drills: [OPS_TESTING.md](./OPS_TESTING.md) (`ops:test`, `ops:load`).

### Restore drill log

| Date | Who | RTO measured | Issues |
|------|-----|--------------|--------|
| 2026-12-03 | ops drill | ~34m to RUNNABLE (PITR clone) | gcloud CLI timed out before DONE — script now waits on operation; clone verified RUNNABLE then deleted. psql row counts skipped (proxy not ready). Under 1h RTO target. |
| _yyyy-mm-dd_ | _name_ | _e.g. 18m_ | _none / notes_ |
